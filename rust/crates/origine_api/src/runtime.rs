//! The `runtime` extension: loops, timers and the promises of async natives.

use std::cell::RefCell;
use std::future::Future;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::pin::Pin;
use std::rc::Rc;
use std::task::{Context, Poll};

use origine_api_core::{NativeError, errno};

pub use origine_api_macros::promise;

use crate::decode::ArrayBufferArg;
use crate::encode::IntoJs;
use crate::host::{HostState, Pending};
use crate::native::{copy_into, host_mut};

/// Runs just before a promise is resolved with its value (not before a rejection); an error
/// rejects instead.
pub type Hook = Box<dyn for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i>) -> Result<(), NativeError>>;

/// Runs after a successful result was encoded and before the promise resolves; its return value
/// replaces the encoded one. Used where the resolution needs the guest's own objects (for
/// example the `ArrayBuffer` a copy-out read filled), which the future cannot hold: tasks never
/// own V8 handles.
pub type Wrap =
    Box<dyn for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i>, v8::Local<'s, v8::Value>) -> Result<v8::Local<'s, v8::Value>, NativeError>>;

/// An async native's work: `future` runs on runtime `runtime`; its result settles the promise.
pub struct Op<'s, F> {
    pub runtime: u32,
    pub future: F,
    /// A buffer the result bytes are copied into before the promise resolves.
    read_into: Option<(ArrayBufferArg<'s>, Rc<RefCell<Vec<u8>>>)>,
    /// Extra step before resolving.
    hook: Option<Hook>,
    /// Replaces the encoded result just before resolving.
    wrap: Option<Wrap>,
}

impl<'s, F> Op<'s, F> {
    pub fn new(runtime: u32, future: F) -> Op<'s, F> {
        Op { runtime, future, read_into: None, hook: None, wrap: None }
    }

    /// Runs `hook` before the promise resolves (see [`Hook`]).
    #[must_use]
    pub fn with_hook(mut self, hook: Hook) -> Op<'s, F> {
        self.hook = Some(hook);
        self
    }

    /// Maps the encoded result before the promise resolves (see [`Wrap`]).
    #[must_use]
    pub fn with_wrap(mut self, wrap: Wrap) -> Op<'s, F> {
        self.wrap = Some(wrap);
        self
    }
}

impl<'s> Op<'s, ()> {
    /// A read: `future` yields the bytes; when it succeeds they are copied into `buffer` (if it
    /// is still attached, else the promise rejects with `StaleHandle`) and the promise resolves
    /// with the count.
    pub fn reading<R: Future<Output = Result<Vec<u8>, NativeError>> + 'static>(
        runtime: u32,
        future: R,
        buffer: ArrayBufferArg<'s>,
    ) -> Op<'s, impl Future<Output = Result<usize, NativeError>> + 'static + use<R>> {
        let cell = Rc::new(RefCell::new(Vec::new()));
        let shared = Rc::clone(&cell);
        let future = async move {
            let data = future.await?;
            let count = data.len();
            *shared.borrow_mut() = data;
            Ok(count)
        };
        Op { runtime, future, read_into: Some((buffer, cell)), hook: None, wrap: None }
    }
}

/// What a `promise` native may return.
pub trait IntoOp<'s> {
    type Fut: Future + 'static;
    fn into_op(self) -> Result<Op<'s, Self::Fut>, NativeError>;
}

impl<'s, F: Future + 'static> IntoOp<'s> for Op<'s, F> {
    type Fut = F;
    fn into_op(self) -> Result<Op<'s, F>, NativeError> {
        Ok(self)
    }
}

impl<'s, F: Future + 'static, E: Into<NativeError>> IntoOp<'s> for Result<Op<'s, F>, E> {
    type Fut = F;
    fn into_op(self) -> Result<Op<'s, F>, NativeError> {
        self.map_err(Into::into)
    }
}

/// The body of a promise native whose arguments are decoded inside it (`rejects_decode`): what `body` returns, or
/// for its error an already-rejected promise. A decode failure is therefore a rejection, never a throw.
pub fn rejecting<'s, 'i>(
    scope: &mut v8::PinScope<'s, 'i>,
    body: impl FnOnce(&mut v8::PinScope<'s, 'i>) -> Result<v8::Local<'s, v8::Value>, NativeError>,
) -> Result<v8::Local<'s, v8::Value>, NativeError> {
    match body(scope) {
        Ok(value) => Ok(value),
        Err(error) => {
            let resolver = v8::PromiseResolver::new(scope).ok_or_else(|| NativeError::error("cannot create a promise"))?;
            let promise = resolver.get_promise(scope);
            let value = crate::class::guest_error(scope, error);
            resolver.reject(scope, value);
            Ok(promise.into())
        }
    }
}

/// How a task ended.
pub enum Outcome<T> {
    Done(T),
    Panicked,
}

/// Polls a future, containing its panics.
struct Guarded<F>(Pin<Box<F>>);

impl<F: Future> Future for Guarded<F> {
    type Output = Outcome<F::Output>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        match catch_unwind(AssertUnwindSafe(|| self.0.as_mut().poll(cx))) {
            Ok(Poll::Ready(value)) => Poll::Ready(Outcome::Done(value)),
            Ok(Poll::Pending) => Poll::Pending,
            Err(_) => Poll::Ready(Outcome::Panicked),
        }
    }
}

/// The promise form of a native: `make` decodes the arguments and calls the Rust fn, giving the
/// [`Op`]. The future is spawned on the op's runtime; when it completes, its result is queued
/// and settled on the isolate thread by [`crate::host::poll`]. An argument error (or any `make`
/// failure, or an unknown/closed runtime) returns an already-rejected promise; no errno cell is
/// involved.
pub fn promise<'s, 'i, F, T, E>(
    scope: &mut v8::PinScope<'s, 'i>,
    make: impl FnOnce(&mut v8::PinScope<'s, 'i>) -> Result<Op<'s, F>, NativeError>,
) -> Result<v8::Local<'s, v8::Value>, NativeError>
where
    F: Future<Output = Result<T, E>> + 'static,
    T: for<'a> IntoJs<'a> + 'static,
    E: Into<NativeError> + 'static,
{
    let resolver = v8::PromiseResolver::new(scope).ok_or_else(|| NativeError::error("cannot create a promise"))?;
    let promise = resolver.get_promise(scope);
    let started = make(scope).and_then(|op| {
        let resolver = v8::Global::new(scope, resolver);
        let current = scope.get_current_context();
        let context = v8::Global::new(scope, current);
        let mut hook = op.hook;
        if let Some((buffer, cell)) = op.read_into {
            let target = v8::Global::new(scope, buffer.buffer());
            let (offset, len) = (buffer.offset(), buffer.len());
            hook = Some(Box::new(move |scope| {
                let buffer = v8::Local::new(scope, &target);
                copy_into(buffer, offset, len, &cell.borrow())
            }));
        }
        let pending = Pending::new(resolver, context, op.runtime, hook).with_wrap(op.wrap);
        let host = host_mut(scope)?;
        let completions = host.completions();
        host.start(pending, move |id| {
            Box::pin(async move {
                let outcome = Guarded(Box::pin(op.future)).await;
                let completion: crate::host::Completion = Box::new(move |scope| settle(scope, id, outcome));
                completions.borrow_mut().push(completion);
            })
        })
    });
    if let Err(error) = started {
        let value = crate::class::guest_error(scope, error);
        resolver.reject(scope, value);
    }
    Ok(promise.into())
}

/// Settles the promise of op `id` (if it is still pending) with a finished task's result.
fn settle<T, E>(scope: &mut v8::PinScope<'_, '_, ()>, id: u64, outcome: Outcome<Result<T, E>>)
where
    T: for<'a> IntoJs<'a>,
    E: Into<NativeError>,
{
    let Some(pending) = scope.get_slot_mut::<HostState>().and_then(|host| host.take_pending(id)) else {
        return; // the runtime was closed meanwhile; its promises were rejected then
    };
    let result = match outcome {
        Outcome::Done(result) => result.map_err(Into::into),
        Outcome::Panicked => Err(NativeError::Errno(errno::UNEXPECTED)),
    };
    finish(scope, pending, result);
}

/// Resolves (or, for an error, rejects) `pending` inside its context.
pub fn finish<T: for<'a> IntoJs<'a>>(scope: &mut v8::PinScope<'_, '_, ()>, pending: Pending, result: Result<T, NativeError>) {
    let (resolver, context, hook, wrap) = pending.into_parts();
    let context = v8::Local::new(scope, &context);
    let scope = &mut v8::ContextScope::new(scope, context);
    let resolver = v8::Local::new(scope, &resolver);
    let value = result.and_then(|value| {
        if let Some(hook) = hook {
            hook(scope)?;
        }
        let value = value.into_js(scope)?;
        match wrap {
            Some(wrap) => wrap(scope, value),
            None => Ok(value),
        }
    });
    match value {
        Ok(value) => resolver.resolve(scope, value),
        Err(error) => {
            let value = crate::class::guest_error(scope, error);
            resolver.reject(scope, value)
        }
    };
}

crate::extension! {
    name: "runtime",
    natives: [],
    hooks: {},
}

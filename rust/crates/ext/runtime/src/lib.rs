//! The `runtime` extension: loops, timers and the promises of async natives.

extern crate self as origine_ext_runtime;

use std::any::Any;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::os::unix::net::UnixStream;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::pin::Pin;
use std::rc::Rc;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use origine_api_core::slab::Slab;
use origine_api_core::{Backend, BackendChoice, Ceiling, NativeError, errno};
use origine_io::rt::Runtime;
use origine_io::{Loop, Mode, Options};

pub use origine_api_macros::promise;

pub mod pinned;

use origine_ext::decode::ArrayBufferArg;
use origine_ext::encode::IntoJs;
use origine_ext::host::HostState;
use origine_ext::native::{ScopeKey, copy_into, host_mut};
use origine_ext::sys;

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
            let value = origine_ext::class::guest_error(scope, error);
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
/// and settled on the isolate thread by [`origine_ext::host::poll`]. An argument error (or any `make`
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
                let completion: Completion = Box::new(move |scope| settle(scope, id, outcome));
                completions.borrow_mut().push(completion);
            })
        })
    });
    if let Err(error) = started {
        let value = origine_ext::class::guest_error(scope, error);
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
            let value = origine_ext::class::guest_error(scope, error);
            resolver.reject(scope, value)
        }
    };
}

/// Settles a promise on the isolate thread: finished async natives queue one of these.
pub type Completion = Box<dyn for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i, ()>)>;

/// Completions shared between the runtime state and the tasks it spawned.
pub type CompletionQueue = Rc<RefCell<Vec<Completion>>>;

/// A task as the runtime runs it.
pub type Task = Pin<Box<dyn Future<Output = ()>>>;

/// The promise of one operation in flight (or of a runtime's `close`).
pub struct Pending {
    resolver: v8::Global<v8::PromiseResolver>,
    context: v8::Global<v8::Context>,
    runtime: u32,
    hook: Option<Hook>,
    /// Maps the encoded result into the final resolution value (see [`Wrap`]).
    wrap: Option<Wrap>,
}

impl Pending {
    pub fn new(
        resolver: v8::Global<v8::PromiseResolver>,
        context: v8::Global<v8::Context>,
        runtime: u32,
        hook: Option<Hook>,
    ) -> Pending {
        Pending { resolver, context, runtime, hook, wrap: None }
    }

    /// Adds the result mapping of an [`Op`].
    pub fn with_wrap(mut self, wrap: Option<Wrap>) -> Pending {
        self.wrap = wrap;
        self
    }

    pub fn into_parts(self) -> (v8::Global<v8::PromiseResolver>, v8::Global<v8::Context>, Option<Hook>, Option<Wrap>) {
        (self.resolver, self.context, self.hook, self.wrap)
    }
}

enum RtState {
    Open,
    /// Closing: tasks are gone; waiting for the loop to go quiet, then what the guests handed over is released
    /// (their descriptors close through detached ops) and it goes quiet again.
    Draining {
        close_op: Option<u64>,
        grants_released: bool,
    },
}

pub struct RuntimeEntry {
    pub lp: Rc<Loop>,
    rt: Option<Runtime>,
    owner: ScopeKey,
    state: RtState,
    /// What the guests handed over at cancel, dropped once the loop is quiet.
    held: Vec<Box<dyn Any>>,
}

impl RuntimeEntry {
    fn is_open(&self) -> bool {
        matches!(self.state, RtState::Open)
    }
}

/// What a guest reports as only listening: tasks and in-flight ops of a runtime that must not keep the host alive.
#[derive(Default, Clone, Copy)]
pub struct Listening {
    pub tasks: usize,
    pub ops: usize,
}

/// Implemented by an extension that makes things on a runtime (io, fs, http).
pub trait RuntimeGuest: Sync {
    /// Runtime `id` is being cancelled: close what was made on it; return what must live until its loop is quiet.
    fn canceled(&self, _host: &mut HostState, _id: u32) -> Vec<Box<dyn Any>> {
        Vec::new()
    }
    /// Runtime `id` is gone (its loop was destroyed).
    fn removed(&self, _host: &mut HostState, _id: u32) {}
    /// Tasks and in-flight ops of runtime `id` that only listen and must not keep the host alive.
    fn listening(&self, _host: &HostState, _id: u32) -> Listening {
        Listening::default()
    }
}

/// What an extension names in `guest:` (core keeps it as `dyn Any`).
pub struct Guest(pub &'static dyn RuntimeGuest);

/// The receiving end of the wake channel, owned by the runtime state.
pub use origine_ext::sys::WakeRx;

/// The runtime extension's state of one Host.
pub struct RuntimeState {
    ceiling: Ceiling,
    entries: BTreeMap<u32, RuntimeEntry>,
    next: u32,
    pending: Slab<Pending>,
    timers: BTreeMap<(u32, u32), (u64, origine_io::rt::AbortHandle)>,
    clock_start: Instant,
    completions: CompletionQueue,
    wake: WakeRx,
    wake_tx: Arc<UnixStream>,
    guests: Vec<&'static dyn RuntimeGuest>,
}

impl RuntimeState {
    fn new() -> RuntimeState {
        let (wake, wake_tx) = WakeRx::pair().expect("the wake channel of the runtime");
        let guests = origine_ext::registry::extensions()
            .iter()
            .filter_map(|extension| extension.guest?.downcast_ref::<Guest>())
            .map(|guest| guest.0)
            .collect();
        RuntimeState {
            ceiling: Ceiling::NONE,
            entries: BTreeMap::new(),
            next: 1,
            pending: Slab::default(),
            timers: BTreeMap::new(),
            clock_start: Instant::now(),
            completions: Rc::default(),
            wake,
            wake_tx,
            guests,
        }
    }

    pub fn completions(&self) -> CompletionQueue {
        Rc::clone(&self.completions)
    }

    pub fn take_pending(&mut self, id: u64) -> Option<Pending> {
        self.pending.take(id)
    }

    /// The open runtime `id` of `owner`; `BadHandle` for an unknown, foreign or closing one.
    pub fn open_runtime(&self, owner: ScopeKey, id: u32) -> Result<&RuntimeEntry, NativeError> {
        match self.entries.get(&id) {
            Some(entry) if entry.owner == owner && entry.is_open() => Ok(entry),
            _ => Err(NativeError::Errno(errno::BAD_HANDLE)),
        }
    }

    /// Creates a runtime owned by `owner`, enforcing the embedder's ceiling. Answers its id and the backend
    /// that is running, which is what `BackendChoice::Auto` resolved to.
    fn create(&mut self, owner: ScopeKey, choice: BackendChoice, entries: Option<u32>) -> Result<(u32, Backend), NativeError> {
        self.ceiling.check_create(self.entries.len(), choice).map_err(NativeError::Errno)?;
        let id = self.next;
        let next = id.checked_add(1).ok_or(NativeError::Errno(errno::PERMISSION_DENIED))?;
        let kind = match choice {
            BackendChoice::Auto => origine_io::BackendChoice::Auto,
            BackendChoice::Named(Backend::Uring) => origine_io::BackendChoice::Named(origine_io::Backend::Uring),
            BackendChoice::Named(Backend::Kqueue) => origine_io::BackendChoice::Named(origine_io::Backend::KqueueGcd),
            BackendChoice::Named(Backend::Threaded) => origine_io::BackendChoice::Named(origine_io::Backend::Threaded),
        };
        let entries = entries.unwrap_or(self.ceiling.default_entries).min(1 << 16);
        let lp = Loop::new(Options { backend: kind, entries }).map_err(|_| NativeError::Errno(errno::UNSUPPORTED))?;
        // The loop refuses `Iocp`, so a running one is never that.
        let running = match lp.backend() {
            origine_io::Backend::Uring => Backend::Uring,
            origine_io::Backend::KqueueGcd => Backend::Kqueue,
            origine_io::Backend::Threaded => Backend::Threaded,
            origine_io::Backend::Iocp => return Err(NativeError::Errno(errno::UNSUPPORTED)),
        };
        let lp = Rc::new(lp);
        let rt = Runtime::new(Rc::clone(&lp));
        self.next = next;
        self.entries.insert(id, RuntimeEntry { lp, rt: Some(rt), owner, state: RtState::Open, held: Vec::new() });
        Ok((id, running))
    }

    /// Spawns the task `make(op id)` builds on the runtime of `pending` and registers `pending`.
    fn start(&mut self, pending: Pending, make: impl FnOnce(u64) -> Task) -> Result<(), NativeError> {
        let runtime = pending.runtime;
        let entry = match self.entries.get(&runtime) {
            Some(entry) if entry.is_open() => entry,
            _ => return Err(NativeError::Errno(errno::BAD_HANDLE)),
        };
        let handle = entry.rt.as_ref().ok_or(NativeError::Errno(errno::BAD_HANDLE))?.handle();
        let id = self.pending.insert(pending);
        drop(handle.spawn_eager(make(id))); // detached: it reports through the completion queue; first poll now, so the op is submitted in the native call
        Ok(())
    }

    /// Starts a monotonic timer belonging to the caller's runtime. Its token is never reused
    /// by the JS handle, so cancelling an expired timer cannot reach a later timer.
    fn start_timer(&mut self, owner: ScopeKey, token: u32, duration: Duration, pending: Pending) -> Result<(), NativeError> {
        let runtime = pending.runtime;
        let entry = self.open_runtime(owner, runtime)?;
        let lp = Rc::clone(&entry.lp);
        let handle = entry.rt.as_ref().ok_or(NativeError::Errno(errno::BAD_HANDLE))?.handle();
        if self.timers.contains_key(&(runtime, token)) {
            return Err(NativeError::Errno(errno::BAD_HANDLE));
        }
        let id = self.pending.insert(pending);
        let completions = self.completions();
        let task = handle.spawn_eager(async move {
            let result = lp.timeout(duration).await.map_err(NativeError::from);
            completions.borrow_mut().push(Box::new(move |scope| {
                let Some(host) = scope.get_slot_mut::<HostState>() else { return };
                let state = host.runtime_mut();
                state.timers.remove(&(runtime, token));
                if let Some(pending) = state.take_pending(id) {
                    finish(scope, pending, result);
                }
            }));
        });
        self.timers.insert((runtime, token), (id, task.abort_handle()));
        Ok(())
    }

    /// Runs every open runtime's ready tasks and its loop without waiting.
    fn tick_all(&mut self) {
        for entry in self.entries.values() {
            if let Some(rt) = &entry.rt {
                rt.tick(Mode::NoWait);
            }
        }
    }

    fn take_completions(&mut self) -> Vec<Completion> {
        std::mem::take(&mut *self.completions.borrow_mut())
    }
}

pub trait RuntimeHost {
    /// The runtime extension's state.
    fn runtime(&self) -> &RuntimeState;
    /// The runtime extension's state, mutably.
    fn runtime_mut(&mut self) -> &mut RuntimeState;
    fn completions(&self) -> CompletionQueue;
    fn take_pending(&mut self, id: u64) -> Option<Pending>;
    /// See [`RuntimeState::create`].
    fn create_runtime(&mut self, owner: ScopeKey, choice: BackendChoice, entries: Option<u32>) -> Result<(u32, Backend), NativeError>;
    /// Spawns the task `make(op id)` builds on the runtime of `pending` and registers `pending`.
    fn start(&mut self, pending: Pending, make: impl FnOnce(u64) -> Task) -> Result<(), NativeError>;
    fn start_timer(&mut self, owner: ScopeKey, token: u32, duration: Duration, pending: Pending) -> Result<(), NativeError>;
    /// Cancels just one timer, leaving all other operations of the runtime running.
    fn cancel_timer(&mut self, owner: ScopeKey, runtime: u32, token: u32) -> Result<Option<Pending>, NativeError>;
    fn timer_now(&self, owner: ScopeKey, runtime: u32) -> Result<f64, NativeError>;
    /// Starts closing runtime `id`: its tasks are dropped (cancelling their ops), its pending
    /// promises are returned to be rejected with `Canceled`, and `close` becomes the promise that
    /// resolves once the loop is quiet and the guests' held values are released.
    fn begin_close(&mut self, owner: ScopeKey, id: u32, close: Pending) -> Result<Vec<Pending>, NativeError>;
    /// The loop of the open runtime `io` of `owner`; `BadHandle` for an unknown, foreign or closing one.
    fn loop_of(&self, owner: ScopeKey, io: u32) -> Result<Rc<Loop>, NativeError>;
    /// Spawns `task` on the open runtime `runtime`, detached; the handle aborts it.
    fn spawn_detached(&self, runtime: u32, task: Task) -> Result<origine_io::rt::AbortHandle, NativeError>;
}

impl RuntimeHost for HostState {
    fn runtime(&self) -> &RuntimeState {
        self.ext(&SLOT).expect("the runtime extension is in the registry")
    }

    fn runtime_mut(&mut self) -> &mut RuntimeState {
        self.ext_mut(&SLOT).expect("the runtime extension is in the registry")
    }

    fn completions(&self) -> CompletionQueue {
        self.runtime().completions()
    }

    fn take_pending(&mut self, id: u64) -> Option<Pending> {
        self.runtime_mut().take_pending(id)
    }

    fn create_runtime(&mut self, owner: ScopeKey, choice: BackendChoice, entries: Option<u32>) -> Result<(u32, Backend), NativeError> {
        self.runtime_mut().create(owner, choice, entries)
    }

    fn start(&mut self, pending: Pending, make: impl FnOnce(u64) -> Task) -> Result<(), NativeError> {
        self.runtime_mut().start(pending, make)
    }

    fn start_timer(&mut self, owner: ScopeKey, token: u32, duration: Duration, pending: Pending) -> Result<(), NativeError> {
        self.runtime_mut().start_timer(owner, token, duration, pending)
    }

    fn cancel_timer(&mut self, owner: ScopeKey, runtime: u32, token: u32) -> Result<Option<Pending>, NativeError> {
        let state = self.runtime_mut();
        state.open_runtime(owner, runtime)?;
        let Some((id, abort)) = state.timers.remove(&(runtime, token)) else { return Ok(None) };
        abort.abort();
        Ok(state.take_pending(id))
    }

    fn timer_now(&self, owner: ScopeKey, runtime: u32) -> Result<f64, NativeError> {
        let state = self.runtime();
        state.open_runtime(owner, runtime)?;
        Ok(state.clock_start.elapsed().as_secs_f64() * 1000.0)
    }

    fn begin_close(&mut self, owner: ScopeKey, id: u32, close: Pending) -> Result<Vec<Pending>, NativeError> {
        self.runtime().open_runtime(owner, id)?;
        let canceled = cancel_runtime(self, id);
        let state = self.runtime_mut();
        let op = state.pending.insert(close);
        if let Some(entry) = state.entries.get_mut(&id) {
            entry.state = RtState::Draining { close_op: Some(op), grants_released: false };
        }
        Ok(canceled)
    }

    fn loop_of(&self, owner: ScopeKey, io: u32) -> Result<Rc<Loop>, NativeError> {
        Ok(Rc::clone(&self.runtime().open_runtime(owner, io)?.lp))
    }

    fn spawn_detached(&self, runtime: u32, task: Task) -> Result<origine_io::rt::AbortHandle, NativeError> {
        let entry = match self.runtime().entries.get(&runtime) {
            Some(entry) if entry.is_open() => entry,
            _ => return Err(NativeError::Errno(errno::BAD_HANDLE)),
        };
        let handle = entry.rt.as_ref().ok_or(NativeError::Errno(errno::BAD_HANDLE))?.handle();
        Ok(handle.spawn_eager(task).abort_handle())
    }
}

/// Drops the runtime's tasks, lets each guest close what it made on it and returns its pending promises.
fn cancel_runtime(host: &mut HostState, id: u32) -> Vec<Pending> {
    let state = host.runtime_mut();
    let rt = state.entries.get_mut(&id).and_then(|entry| entry.rt.take());
    drop(rt); // cancels every task; the loop runs once to deliver the cancellations
    state.timers.retain(|(runtime, _), _| *runtime != id);
    let canceled = state.pending.take_where(|pending| pending.runtime == id);
    let guests = state.guests.clone();
    let mut held = Vec::new();
    for guest in guests {
        held.extend(guest.canceled(host, id));
    }
    if let Some(entry) = host.runtime_mut().entries.get_mut(&id) {
        entry.state = RtState::Draining { close_op: None, grants_released: false };
        entry.held.extend(held);
    }
    canceled
}

/// Advances every draining runtime; returns the close promises that are done.
fn step_draining(host: &mut HostState) -> Vec<Pending> {
    let state = host.runtime_mut();
    let mut done = Vec::new();
    for (id, entry) in &mut state.entries {
        let RtState::Draining { close_op, grants_released } = &mut entry.state else { continue };
        let _ = entry.lp.run(Mode::NoWait);
        if entry.lp.active() == 0 && !*grants_released {
            entry.held.clear(); // detached closes of the descriptors
            *grants_released = true;
            let _ = entry.lp.run(Mode::NoWait);
        }
        if entry.lp.active() == 0 && *grants_released {
            done.push((*id, *close_op));
        }
    }
    let guests = state.guests.clone();
    let mut finished = Vec::new();
    for (id, close_op) in done {
        let state = host.runtime_mut();
        state.entries.remove(&id); // destroys the loop
        for guest in &guests {
            guest.removed(host, id);
        }
        if let Some(pending) = close_op.and_then(|op| host.runtime_mut().pending.take(op)) {
            finished.push(pending);
        }
    }
    finished
}

fn state_new() -> Box<dyn Any> {
    Box::new(RuntimeState::new())
}

fn configure(host: &mut HostState, cfg: &origine_ext::OriginCfg) {
    host.runtime_mut().ceiling =
        Ceiling { max_runtimes: cfg.max_runtimes, backends_mask: cfg.backends_mask, default_entries: cfg.default_entries };
}

/// Makes `wake(isolate)` interrupt this host's `wait`.
pub fn register_waker(host: &HostState, isolate: usize) {
    sys::register_waker(isolate, Arc::clone(&host.runtime().wake_tx));
}

/// Runs every runtime's ready tasks, advances closing runtimes and settles what finished; returns how many
/// promises settled.
fn tick(scope: &mut v8::PinScope<'_, '_, ()>) -> usize {
    let Some(host) = scope.get_slot_mut::<HostState>() else { return 0 };
    host.runtime_mut().tick_all();
    let closed = step_draining(host);
    let completions = host.runtime_mut().take_completions();
    let mut settled = closed.len() + completions.len();
    for pending in closed {
        finish(scope, pending, Ok(()));
    }
    for completion in completions {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| completion(scope)));
    }
    // Settling may have queued nothing new, but a hook can register grants whose runtime closed.
    if let Some(host) = scope.get_slot::<HostState>() {
        settled += usize::from(!host.runtime().completions.borrow().is_empty());
    }
    settled
}

/// Blocks until a runtime's loop, the wake channel, a runtime's next timer or the timeout
/// (`None` = forever) fires.
fn wait(host: &mut HostState, timeout: Option<Duration>) {
    if host.any_ready() {
        return;
    }
    let state = host.runtime();
    let mut fds = vec![state.wake.fd()];
    let mut unpollable = false;
    let mut timeout = timeout;
    for entry in state.entries.values() {
        match entry.lp.pollable() {
            Some(fd) => fds.push(fd as i32),
            None => unpollable = true,
        }
        if let Some(next) = entry.lp.next_timer() {
            timeout = Some(timeout.map_or(next, |t| t.min(next)));
        }
    }
    if unpollable {
        timeout = Some(timeout.map_or(Duration::from_millis(1), |t| t.min(Duration::from_millis(1))));
    }
    let ms = match timeout {
        None => -1,
        Some(t) => t.as_nanos().div_ceil(1_000_000).min(i32::MAX as u128) as i32,
    };
    if let Ok(ready) = sys::wait_readable(&fds, ms)
        && ready.first().copied().unwrap_or(false)
    {
        host.runtime().wake.drain();
    }
}

/// Tasks and active ops across runtimes (less what the guests say only listens), the close promises being waited for
/// and the completions queued.
fn work(host: &HostState) -> usize {
    let state = host.runtime();
    let mut live = 0usize;
    for (id, entry) in &state.entries {
        let mut listening = Listening::default();
        for guest in &state.guests {
            let one = guest.listening(host, *id);
            listening.tasks += one.tasks;
            listening.ops += one.ops;
        }
        live += (entry.lp.active() as usize).saturating_sub(listening.ops);
        if let Some(rt) = &entry.rt {
            live += rt.task_count().saturating_sub(listening.tasks);
        }
        if matches!(entry.state, RtState::Draining { .. }) {
            live += 1;
        }
    }
    live + state.completions.borrow().len()
}

fn ready(host: &HostState) -> bool {
    let state = host.runtime();
    !state.completions.borrow().is_empty() || state.entries.values().any(|entry| entry.rt.as_ref().is_some_and(Runtime::has_ready))
}

/// Drops the pending promises and queued completions (they own V8 `Global`s).
fn state_drop(host: &mut HostState) {
    let state = host.runtime_mut();
    state.pending.clear();
    state.completions.borrow_mut().clear();
}

/// Cancels every runtime and runs the loops until quiet (bounded); whatever is still not quiet is destroyed with
/// its loop (which fires the callbacks).
fn shutdown(host: &mut HostState) {
    let ids: Vec<u32> = host.runtime().entries.keys().copied().collect();
    for id in ids {
        drop(cancel_runtime(host, id));
    }
    for _ in 0..2000 {
        drop(step_draining(host));
        if host.runtime().entries.is_empty() {
            break;
        }
        wait(host, Some(Duration::from_millis(5)));
    }
    let state = host.runtime_mut();
    state.entries.clear();
    state.pending.clear();
}


origine_ext::extension! {
    name: "runtime",
    natives: [],
    hooks: {
        state_new: state_new,
        configure: configure,
        tick: tick,
        wait: wait,
        work: work,
        ready: ready,
        state_drop: state_drop,
        shutdown: shutdown,
    },
}

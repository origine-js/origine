//! Runtime support for `#[native]`: the callback wrapper, the promise form and error conversion.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::pin::pin;

use origine_api_core::{NativeError, errno};

use crate::decode::ArrayBufferArg;
use crate::host::HostState;

/// Mirrors `binding.SideEffect` and `enum origine_api_side_effect` (origine_api.h): what V8 may
/// assume about a call (`Receiver` = only changes `this`).
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SideEffect {
    None,
    Receiver,
    Any,
}

/// A native for the registry (`registry.rs`): the V8 callback, what V8 may assume about it, and
/// where the guest finds it. Produced by `#[native(path = ..)]`.
#[derive(Clone, Copy)]
pub struct RawNative {
    /// The V8 function callback.
    pub callback: unsafe extern "C" fn(*const v8::FunctionCallbackInfo),
    /// Declared per native; there is no default.
    pub side_effect: SideEffect,
    /// `namespace.name`: the native is `native.<namespace>.<name>` in the guest glue.
    pub path: &'static str,
}

/// The JS value for `error`: a `TypeError`/`RangeError`/`Error`, or for an errno failure a plain
/// `Error` with `errno`, `name` and the `ErrorDetail` fields (`errno::DETAIL_FIELDS`), which
/// `glue/util.js` `settled` turns into the shared Error subclass instance.
pub fn error_value<'s>(scope: &mut v8::PinScope<'s, '_>, error: NativeError) -> v8::Local<'s, v8::Value> {
    let message = |scope: &mut v8::PinScope<'s, '_>, text: &str| v8::String::new(scope, text).unwrap_or_else(|| v8::String::empty(scope));
    match error {
        NativeError::Arg(err) => {
            let text = message(scope, &err.to_string());
            v8::Exception::type_error(scope, text)
        }
        NativeError::Type(text) => {
            let text = message(scope, &text);
            v8::Exception::type_error(scope, text)
        }
        NativeError::Range(text) => {
            let text = message(scope, &text);
            v8::Exception::range_error(scope, text)
        }
        NativeError::Error(text) => {
            let text = message(scope, &text);
            v8::Exception::error(scope, text)
        }
        NativeError::Errno(code) => errno_value(scope, code, None, None).unwrap_or_else(|_| v8::undefined(scope).into()),
        NativeError::Detailed(detail) => {
            errno_value(scope, detail.code, detail.os, detail.subject.as_deref()).unwrap_or_else(|_| v8::undefined(scope).into())
        }
    }
}

/// An errno failure as a JS value. Every `ErrorDetail` field is set, in the generated order
/// (`undefined` when unset), so all of them share one map.
fn errno_value<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    code: u32,
    os: Option<i32>,
    subject: Option<&str>,
) -> Result<v8::Local<'s, v8::Value>, NativeError> {
    let text = v8::String::new(scope, errno::name_of(code)).unwrap_or_else(|| v8::String::empty(scope));
    let error = v8::Exception::error(scope, text);
    let object = v8::Local::<v8::Object>::try_from(error).map_err(|_| NativeError::error("error object"))?;
    crate::encode::set(scope, object, "errno", code)?;
    crate::encode::set(scope, object, "name", errno::name_of(code))?;
    for field in errno::DETAIL_FIELDS {
        match *field {
            "subject" => crate::encode::set(scope, object, "subject", subject)?,
            "os" => crate::encode::set(scope, object, "os", os)?,
            other => return Err(NativeError::error(format!("unknown ErrorDetail field {other}"))),
        }
    }
    Ok(error)
}

/// The Host state of the isolate, mutably. Natives that take `&mut HostState` get it from here;
/// they cannot also take a scope, because running JS could re-enter another native.
pub fn host_mut<'a>(scope: &'a mut v8::PinScope<'_, '_>) -> Result<&'a mut HostState, NativeError> {
    scope.get_slot_mut::<HostState>().ok_or_else(|| NativeError::error("the Rust API is not attached to this isolate"))
}

/// The Host state of the isolate, shared.
pub fn host_ref<'a>(scope: &'a mut v8::PinScope<'_, '_>) -> Result<&'a HostState, NativeError> {
    scope.get_slot::<HostState>().ok_or_else(|| NativeError::error("the Rust API is not attached to this isolate"))
}

/// Runs `body` as the native for `info`: sets its result as the return value or throws its error,
/// and turns a panic into a thrown JS `Error` (never an unwind into C++).
///
/// # Safety
///
/// `info` must be the pointer V8 passed to a function callback and stay valid for the call.
pub unsafe fn run_sync<F>(info: *const v8::FunctionCallbackInfo, body: F)
where
    F: for<'s, 'i> FnOnce(&mut v8::PinScope<'s, 'i>, &v8::FunctionCallbackArguments<'s>) -> Result<v8::Local<'s, v8::Value>, NativeError>,
{
    // SAFETY: V8 passes a valid callback info for the duration of the callback.
    let info = unsafe { &*info };
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: `info` is a function callback info as `CallbackScope::new` requires.
        let storage = unsafe { v8::CallbackScope::new(info) };
        let scope = pin!(storage);
        let mut scope = scope.init();
        let args = v8::FunctionCallbackArguments::from_function_callback_info(info);
        let mut rv = v8::ReturnValue::from_function_callback_info(info);
        match body(&mut scope, &args) {
            Ok(value) => rv.set(value),
            Err(error) => {
                let value = crate::class::guest_error(&mut scope, error);
                scope.throw_exception(value);
            }
        }
    }));
    if outcome.is_err() {
        // SAFETY: as above.
        let storage = unsafe { v8::CallbackScope::new(info) };
        let scope = pin!(storage);
        let scope = scope.init();
        if let Some(message) = v8::String::new(&scope, "internal error in a native function") {
            let error = v8::Exception::error(&scope, message);
            scope.throw_exception(error);
        }
    }
}

/// Which guest scope called a native: the address of the Zig `ScopeState` that is the callback's
/// External data (0 when there is none). Runtimes and grants belong to the scope that made them;
/// another scope presenting the same ids gets `BadHandle`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct ScopeKey(pub usize);

/// The [`ScopeKey`] of the call (for `#[native]`).
pub fn scope_key(args: &v8::FunctionCallbackArguments<'_>) -> ScopeKey {
    match v8::Local::<v8::External>::try_from(args.data()) {
        Ok(external) => ScopeKey(external.value() as usize),
        Err(_) => ScopeKey(0),
    }
}

/// Borrows data through return and copies it into the live guest window, using atomic
/// stores for shared memory. Retains no Rust storage; rejects detached or undersized buffers.
pub(crate) fn copy_into(buffer: v8::Local<'_, v8::ArrayBufferBase>, offset: usize, len: usize, data: &[u8]) -> Result<(), NativeError> {
    let stale = || NativeError::Errno(errno::STALE_HANDLE);
    if v8::Local::<v8::ArrayBuffer>::try_from(buffer).is_ok_and(|buffer| buffer.was_detached())
        || offset.checked_add(len).is_none_or(|end| end > buffer.byte_length())
    {
        return Err(stale());
    }
    if data.len() > len {
        return Err(stale());
    }
    ArrayBufferArg::from_parts(buffer, offset, len).copy_from_slice(data);
    Ok(())
}

//! Guest API natives written in Rust against the `v8` crate, running on the isolate Zig created.
//!
//! Zig owns the isolate, the Host and the module/scope plumbing; this crate adds natives to the
//! same `native` table the glue consumes (`src/api/binding.zig` `raw` entries). The `v8` crate
//! keeps per-isolate state in an "annex" in embedder data slot 0 that only `Isolate::new`
//! creates, so Zig attaches one to its isolate with [`origine_api_attach_isolate`] before any
//! native runs and detaches it with [`origine_api_detach_isolate`] before the isolate dies. The
//! Rust-side Host state lives in an annex slot and is dropped by the detach.
//!
//! Natives are written as ordinary Rust fns under `#[native]` (see `origine_api_macros`): the macro
//! generates the `extern "C" fn(*const FunctionCallbackInfo)` that decodes the arguments
//! ([`FromJs`]), runs the fn under `catch_unwind` (a panic becomes a JS `Error`, never an unwind
//! into C++) and encodes the result ([`IntoJs`]). Async natives (`promise`) return a `Promise`
//! settled by [`host::tick`]; V8 `Global`s they hold must be released by [`HostState::drop_all`]
//! (done by the detach function) before `Runtime.destroy`.

extern crate self as origine_api;

mod conn;
#[cfg(feature = "dns")]
pub mod dns;
#[cfg(feature = "http")]
mod fields;
pub mod fs;
#[cfg(feature = "http")]
mod h2;
#[cfg(feature = "http")]
pub mod http;
pub mod io;
mod net;
#[cfg(any(feature = "tls", feature = "http", feature = "dns"))]
mod sockstream;
mod stream;
mod sub;
#[cfg(feature = "tls")]
pub mod tls;
#[cfg(feature = "tls")]
mod tls_stream;
mod udp;

// The support crate: `#[native]`'s runtime, the Host state, the extension table and the conversions. Re-exported
// whole so that the modules here (and the macros' `::origine_api::..` paths) keep working until each extension
// is peeled into its own crate.
pub use origine_ext::*;
/// The `runtime` extension, peeled into its own crate (docs/redesign/impl/01-extensions.md step 13).
pub use origine_ext_runtime as runtime;
pub use origine_ext_runtime::pinned;
pub use origine_ext_channel as channel;
pub use origine_ext_channel::message;

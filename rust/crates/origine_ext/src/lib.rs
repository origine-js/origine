//! The support crate of the Rust extensions (docs/redesign/impl/01-extensions.md section 6): what `#[native]`,
//! `#[class]` and `extension!` expand to, the Host state with one slot per extension, the extension table and
//! the conversions between JS values and Rust. It holds no extension; each extension is a crate (or, until
//! they are peeled, a module of `origine_api`) that lists itself with `extension!`.
//!
//! Zig owns the isolate, the Host and the module/scope plumbing; the natives are added to the same `native`
//! table the glue consumes (`src/api/binding.zig` `raw` entries). The `v8` crate keeps per-isolate state in an
//! "annex" in embedder data slot 0 that only `Isolate::new` creates, so Zig attaches one to its isolate before
//! any native runs and detaches it before the isolate dies (`origine_api_attach_isolate` and
//! `origine_api_detach_isolate`).
//!
//! Natives are written as ordinary Rust fns under `#[native]` (see `origine_api_macros`): the macro generates
//! the `extern "C" fn(*const FunctionCallbackInfo)` that decodes the arguments ([`FromJs`]), runs the fn under
//! `catch_unwind` (a panic becomes a JS `Error`, never an unwind into C++) and encodes the result ([`IntoJs`]).

extern crate self as origine_ext;

pub mod class;
pub mod decode;
pub mod encode;
pub mod ext;
pub mod gc;
pub mod host;
pub mod native;
pub mod pinned;
pub mod registry;
pub mod sys;

// CONTRACT (docs/contracts.md, surfaces B and C): `include/origine_api.h` is the source of truth;
// `abi_gen.rs` is generated from it (`just gen-contracts`). The structs are used as they are, and
// the `extern "C"` functions of the entry points must have exactly the declared signatures
// (`abi_signatures` in `origine_api`).
#[rustfmt::skip]
#[allow(non_camel_case_types, dead_code, clashing_extern_declarations, unsafe_op_in_unsafe_fn, clippy::all, clippy::undocumented_unsafe_blocks, clippy::multiple_unsafe_ops_per_block)]
pub mod abi_gen;

pub use decode::{ArrayBufferArg, FromJs};
pub use encode::IntoJs;
pub use host::HostState;
pub use origine_api_core::{ArgError, NativeError};
pub use origine_api_macros::{FromJs, IntoJs, class, extension, native};
/// The `v8` crate, re-exported for `#[native]`'s generated code.
pub use v8;

/// What the embedder allows, passed to `origine_api_configure` (`origine_api_cfg` in the header).
pub use abi_gen::origine_api_cfg as OriginCfg;

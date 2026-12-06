//! `#[native]` and the `FromJs`/`IntoJs` derives for `origine_api`.
//!
//! The proc-macro entry points here only forward to [`native::expand`] and [`derive`], which work
//! on `proc_macro2` token streams so they can be unit-tested.
//!
//! ```ignore
//! #[native(side_effect = "any", path = "io.create")]
//! fn io_create(host: &mut HostState, opts: Option<IoCreateOpts>) -> Result<IoHandle, NativeError> { .. }
//!
//! #[runtime::promise]
//! #[native(side_effect = "none", path = "fsAsync.stat")]
//! fn file_stat(file: FileRef) -> impl Future<Output = io::Result<Stat>> + use<> { .. }
//! ```
//!
//! Attribute arguments: `side_effect = "none" | "receiver" | "any"` (required, like
//! `binding.func` on the Zig side), `path = "namespace.name"` (required: where the guest finds the native, `native.<namespace>.<name>`;
//! it also lists the native in the registry Zig iterates, see docs/contracts.md surface B),.

//!
//! `#[class(path = "namespace.ClassName", side_effect = "..")]` on an inherent impl block makes the
//! type a JS class (`origine_ext_io::class`): `#[static_method]` fns go on the constructor, `&self` fns on the
//! prototype (`#[method(..)]` for options), `#[getter]` fns are read-only accessors.
//!
//! ```ignore
//! #[class(path = "tls.RootPki", side_effect = "any")]
//! impl RootPki {
//!     #[static_method]
//!     fn bundled() -> RootPki { .. }
//!     #[static_method(name = "fromPem")]
//!     fn from_pem(pem: ArrayBufferArg<'_>) -> Result<RootPki, TlsFailure> { .. }
//!     fn release(&self) { .. }
//! }
//! ```

mod class;
mod derive;
mod extension;
mod native;
mod promise;

use proc_macro::TokenStream;

/// Turns a Rust fn into a V8 function callback; see the crate docs.
#[proc_macro_attribute]
pub fn native(attr: TokenStream, item: TokenStream) -> TokenStream {
    native::expand(attr.into(), item.into()).unwrap_or_else(syn::Error::into_compile_error).into()
}

/// Turns a fn that returns an `Op` into a native that returns its promise; placed above `#[native]`, or on a
/// `#[class]` member. See `origine_ext_runtime`.
#[proc_macro_attribute]
pub fn promise(attr: TokenStream, item: TokenStream) -> TokenStream {
    if !attr.is_empty() {
        return syn::Error::new(proc_macro2::Span::call_site(), "#[runtime::promise] takes no arguments").into_compile_error().into();
    }
    promise::expand_fn(item.into()).unwrap_or_else(syn::Error::into_compile_error).into()
}

/// Turns an inherent impl block into a JS class; see the crate docs.
#[proc_macro_attribute]
pub fn class(attr: TokenStream, item: TokenStream) -> TokenStream {
    class::expand(attr.into(), item.into()).unwrap_or_else(syn::Error::into_compile_error).into()
}

/// Declares one extension: `extension! { name: "io", natives: [io_create, Io], hooks: {}, guest: GUEST }`.
/// A fn is listed by its name and a class by its type; the constant `#[native]` / `#[class]` made is what
/// the extension holds.
#[proc_macro]
pub fn extension(item: TokenStream) -> TokenStream {
    extension::expand(item.into()).unwrap_or_else(syn::Error::into_compile_error).into()
}

/// Reads a struct from a JS option bag: own data properties only, camelCase names, unknown keys ignored.
#[proc_macro_derive(FromJs, attributes(js))]
pub fn derive_from_js(input: TokenStream) -> TokenStream {
    derive::from_js(input.into()).unwrap_or_else(syn::Error::into_compile_error).into()
}

/// Writes a struct as a frozen plain JS object with camelCase property names.
#[proc_macro_derive(IntoJs, attributes(js))]
pub fn derive_into_js(input: TokenStream) -> TokenStream {
    derive::into_js(input.into()).unwrap_or_else(syn::Error::into_compile_error).into()
}

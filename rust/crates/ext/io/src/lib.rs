//! The `io` extension: the io loops (`api.io`), sockets and streams over them (`api.net`: TCP and UDP, and the
//! TLS stream classes under the `tls` feature), the bridge from guest streams to the protocol engines
//! (`sockstream`), and the shared state of the other network extensions (`tls`, `http`, `dns`), which depend on
//! this crate for those items. Natives are `#[native]` fns and `#[class]` types (see `origine_api_macros`),
//! listed in the `extension!` of `io.rs`.

extern crate self as origine_ext_io;

pub mod conn;
pub mod io;
pub mod net;
pub mod sockstream;
pub mod stream;
pub mod sub;
#[cfg(feature = "tls")]
pub mod tls_stream;
pub mod udp;

// What the modules here share from the support crate and the peeled extensions; crate-private, so the other
// extensions name their own dependencies.
pub(crate) use origine_ext::*;
pub(crate) use origine_ext_runtime as runtime;
pub(crate) use origine_ext_runtime::pinned;

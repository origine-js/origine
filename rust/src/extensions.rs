//! Every extension of the build, in the canonical order (= init order), handed to
//! `origine_ext::registry::install` at attach (docs/redesign/impl/01-extensions.md section 6).
//!
//! CONTRACT (docs/contracts.md, surface B): a new native is `#[native(path = "ns.name", ..)]` plus its
//! name in its extension's `extension!` list (a `#[class]` by its type). `rust/scripts/check-natives.py`
//! fails when one is missing; the test below fails when a path is duplicated or is not `namespace.name`.

use origine_ext_io::io;
use origine_ext_fs as fs;
use origine_ext_channel as channel;
use origine_ext_runtime as runtime;
#[cfg(feature = "dns")]
use origine_ext_dns as dns;
#[cfg(feature = "http")]
use origine_ext_http as http;
#[cfg(feature = "tls")]
use origine_ext_tls as tls;
use origine_ext::ext::Extension;

/// Every extension, in the canonical order (= init order).
pub(crate) static EXTENSIONS: &[&Extension] = &[
    &runtime::EXTENSION,
    &channel::EXTENSION,
    &io::EXTENSION,
    &fs::EXTENSION,
    #[cfg(feature = "tls")]
    &tls::EXTENSION,
    #[cfg(feature = "http")]
    &http::EXTENSION,
    #[cfg(feature = "dns")]
    &dns::EXTENSION,
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{origine_api_natives_count, origine_api_natives_get};
    use origine_ext::abi_gen::origine_api_native;
    use origine_ext::registry::{install, natives};
    use std::collections::HashSet;
    use std::ffi::CStr;

    #[test]
    fn paths_are_unique_and_namespaced() {
        install(EXTENSIONS);
        let mut seen = HashSet::new();
        for native in natives() {
            let (namespace, name) = native.path.split_once('.').expect("namespace.name");
            assert!(!namespace.is_empty() && !name.is_empty() && !name.contains('.'), "{}", native.path);
            assert!(seen.insert(native.path), "duplicate path {}", native.path);
        }
    }

    #[test]
    fn the_c_table_reports_the_registry() {
        install(EXTENSIONS);
        assert_eq!(origine_api_natives_count(), natives().len());
        let mut out = origine_api_native::default();
        // SAFETY: `out` is a valid destination.
        assert_eq!(unsafe { origine_api_natives_get(0, &mut out) }, 0);
        // SAFETY: `path` was just produced by `origine_api_natives_get` as a NUL-terminated string.
        assert_eq!(unsafe { CStr::from_ptr(out.path) }.to_str().unwrap(), natives()[0].path);
        // SAFETY: as above.
        assert_eq!(unsafe { origine_api_natives_get(natives().len(), &mut out) }, -1);
    }
}

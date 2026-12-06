//! Every extension of the build, in the canonical order (= init order), handed to
//! `origine_ext::registry::install` at attach (docs/redesign/impl/01-extensions.md section 6).
//!
//! CONTRACT (docs/contracts.md, surface B): a new native is `#[native(path = "ns.name", ..)]` plus its
//! name in its extension's `extension!` list (a `#[class]` by its type). `rust/scripts/check-natives.py`
//! fails when one is missing; the test below fails when a path is duplicated or is not `namespace.name`.

use std::ffi::c_int;

#[cfg(feature = "dns")]
use crate::dns;
use origine_ext::abi_gen::{origine_api_ext, origine_api_native};
use origine_ext::registry;
use crate::ext::Extension;
#[cfg(feature = "tls")]
use crate::tls;
use crate::{channel, fs, io, runtime};
#[cfg(feature = "http")]
use crate::http;

/// Hands the list to the registry, once. Zig reads the tables below before it attaches an isolate.
fn ensure() {
    origine_ext::registry::install(EXTENSIONS);
}

/// Number of natives in the registry.
#[unsafe(no_mangle)]
pub extern "C" fn origine_api_natives_count() -> usize {
    ensure();
    registry::natives_count()
}

/// Fills `out` with native `index`; returns 0, or -1 when `index` is out of range.
///
/// # Safety
///
/// `out` must be valid for writing one `origine_api_native`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn origine_api_natives_get(index: usize, out: *mut origine_api_native) -> c_int {
    ensure();
    // SAFETY: the caller guarantees `out` is valid for one write.
    unsafe { registry::natives_get(index, out) }
}

/// Number of extensions in the registry.
#[unsafe(no_mangle)]
pub extern "C" fn origine_api_ext_count() -> usize {
    ensure();
    registry::ext_count()
}

/// Fills `out` with extension `index`; returns 0, or -1 when `index` is out of range.
///
/// # Safety
///
/// `out` must be valid for writing one `origine_api_ext`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn origine_api_ext_get(index: usize, out: *mut origine_api_ext) -> c_int {
    ensure();
    // SAFETY: the caller guarantees `out` is valid for one write.
    unsafe { registry::ext_get(index, out) }
}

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

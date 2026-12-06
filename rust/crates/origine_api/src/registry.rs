//! The natives registry: the extensions, and one table of their natives that Zig iterates
//! (`origine_api_natives_count` / `origine_api_natives_get`, `include/origine_api.h`) to build the
//! `native` object the glue consumes. Zig has no list of its own.
//!
//! CONTRACT (docs/contracts.md, surface B): a new native is `#[native(path = "ns.name", ..)]` plus its
//! name in its extension's `extension!` list (a `#[class]` by its type). `rust/scripts/check-natives.py`
//! fails when one is missing; the test below fails when a path is duplicated or is not `namespace.name`.
//! The JS side (`src/js/glue/*.js`) must use exactly these names; `src/tests/managed/api.zig`
//! checks that every registered native is reachable from the glue's `native.<ns>.<name>` uses.

use std::ffi::{CString, c_int};
use std::sync::OnceLock;

use crate::abi_gen::{self, origine_api_native};
#[cfg(feature = "dns")]
use crate::dns;
use crate::ext::Extension;
use crate::native::{RawNative, SideEffect};
#[cfg(feature = "tls")]
use crate::tls;
use crate::{channel, fs, io, runtime};
#[cfg(feature = "http")]
use crate::http;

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

/// Gives every extension its slot index and runs the process hooks, once.
pub(crate) fn install() {
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        for (index, extension) in EXTENSIONS.iter().enumerate() {
            extension.slot.set(index);
        }
        for init in EXTENSIONS.iter().filter_map(|extension| extension.hooks.process_init) {
            init();
        }
    });
}

/// The natives of every extension, in registration order.
fn natives() -> &'static [RawNative] {
    static NATIVES: OnceLock<Vec<RawNative>> = OnceLock::new();
    NATIVES.get_or_init(|| EXTENSIONS.iter().flat_map(|extension| extension.natives.iter().copied()).collect())
}

// The Rust enums are written out in the header's numbers.
const _: () = {
    assert!(SideEffect::None as u32 == abi_gen::ORIGINE_API_SIDE_NONE);
    assert!(SideEffect::Receiver as u32 == abi_gen::ORIGINE_API_SIDE_RECEIVER);
    assert!(SideEffect::Any as u32 == abi_gen::ORIGINE_API_SIDE_ANY);
};

/// NUL-terminated copies of the paths, built once; C gets pointers into them.
fn c_paths() -> &'static [CString] {
    static PATHS: OnceLock<Vec<CString>> = OnceLock::new();
    PATHS.get_or_init(|| natives().iter().map(|native| CString::new(native.path).expect("paths have no NUL")).collect())
}

/// Number of natives in the registry.
#[unsafe(no_mangle)]
pub extern "C" fn origine_api_natives_count() -> usize {
    natives().len()
}

/// One extension of the registry for C: its name and the range of its natives in the flattened table.
fn ext_table() -> &'static [(CString, usize, usize)] {
    static TABLE: OnceLock<Vec<(CString, usize, usize)>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut first = 0;
        EXTENSIONS
            .iter()
            .map(|extension| {
                let entry = (CString::new(extension.name).expect("names have no NUL"), first, extension.natives.len());
                first += extension.natives.len();
                entry
            })
            .collect()
    })
}

/// Number of extensions in the registry.
#[unsafe(no_mangle)]
pub extern "C" fn origine_api_ext_count() -> usize {
    ext_table().len()
}

/// Fills `out` with extension `index`; returns 0, or -1 when `index` is out of range.
///
/// # Safety
///
/// `out` must be valid for writing one `origine_api_ext`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn origine_api_ext_get(index: usize, out: *mut abi_gen::origine_api_ext) -> c_int {
    let Some((name, first_native, native_count)) = ext_table().get(index) else { return -1 };
    // SAFETY: the caller guarantees `out` is valid for one write.
    unsafe { out.write(abi_gen::origine_api_ext { name: name.as_ptr(), first_native: *first_native, native_count: *native_count }) };
    0
}

/// Fills `out` with native `index`; returns 0, or -1 when `index` is out of range.
///
/// # Safety
///
/// `out` must be valid for writing one `origine_api_native`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn origine_api_natives_get(index: usize, out: *mut origine_api_native) -> c_int {
    let Some(native) = natives().get(index) else { return -1 };
    let path = c_paths()[index].as_ptr();
    // SAFETY: `unsafe extern "C" fn(*const FunctionCallbackInfo)` and `extern "C" fn(*const c_void)`
    // take one pointer and return nothing, the same ABI; V8 passes the callback info pointer.
    let callback = unsafe {
        std::mem::transmute::<unsafe extern "C" fn(*const v8::FunctionCallbackInfo), unsafe extern "C" fn(*const std::ffi::c_void)>(
            native.callback,
        )
    };
    // SAFETY: the caller guarantees `out` is valid for one write.
    unsafe {
        out.write(origine_api_native {
            path,
            callback: Some(callback),
            side_effect: native.side_effect as u32,
        });
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::ffi::CStr;

    #[test]
    fn paths_are_unique_and_namespaced() {
        let mut seen = HashSet::new();
        for native in natives() {
            let (namespace, name) = native.path.split_once('.').expect("namespace.name");
            assert!(!namespace.is_empty() && !name.is_empty() && !name.contains('.'), "{}", native.path);
            assert!(seen.insert(native.path), "duplicate path {}", native.path);
        }
    }

    #[test]
    fn the_c_table_reports_the_registry() {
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

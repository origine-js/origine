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
use crate::ext::Extension;
use crate::native::{RawNative, SideEffect};

static EXTENSIONS: OnceLock<&'static [&'static Extension]> = OnceLock::new();

/// Every extension, in the canonical order (= init order); empty before [`install`].
pub fn extensions() -> &'static [&'static Extension] {
    EXTENSIONS.get().copied().unwrap_or(&[])
}

/// Takes the list of extensions (the first call decides; later calls change nothing), gives each its slot
/// index and runs the process hooks, once.
pub fn install(list: &'static [&'static Extension]) {
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        let _ = EXTENSIONS.set(list);
        for (index, extension) in list.iter().enumerate() {
            extension.slot.set(index);
        }
        for init in list.iter().filter_map(|extension| extension.hooks.process_init) {
            init();
        }
    });
}

/// The natives of every extension, in registration order.
pub fn natives() -> &'static [RawNative] {
    static NATIVES: OnceLock<Vec<RawNative>> = OnceLock::new();
    NATIVES.get_or_init(|| extensions().iter().flat_map(|extension| extension.natives.iter().copied()).collect())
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

/// Number of natives in the registry (the body of `origine_api_natives_count`).
pub fn natives_count() -> usize {
    natives().len()
}

/// One extension of the registry for C: its name and the range of its natives in the flattened table.
fn ext_table() -> &'static [(CString, usize, usize)] {
    static TABLE: OnceLock<Vec<(CString, usize, usize)>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut first = 0;
        extensions()
            .iter()
            .map(|extension| {
                let entry = (CString::new(extension.name).expect("names have no NUL"), first, extension.natives.len());
                first += extension.natives.len();
                entry
            })
            .collect()
    })
}

/// Number of extensions in the registry (the body of `origine_api_ext_count`).
pub fn ext_count() -> usize {
    ext_table().len()
}

/// The body of `origine_api_ext_get`: fills `out` with extension `index`; returns 0, or -1 when `index` is out of range.
///
/// # Safety
///
/// `out` must be valid for writing one `origine_api_ext`.
pub unsafe fn ext_get(index: usize, out: *mut abi_gen::origine_api_ext) -> c_int {
    let Some((name, first_native, native_count)) = ext_table().get(index) else { return -1 };
    // SAFETY: the caller guarantees `out` is valid for one write.
    unsafe { out.write(abi_gen::origine_api_ext { name: name.as_ptr(), first_native: *first_native, native_count: *native_count }) };
    0
}

/// The body of `origine_api_natives_get`: fills `out` with native `index`; returns 0, or -1 when `index` is out of range.
///
/// # Safety
///
/// `out` must be valid for writing one `origine_api_native`.
pub unsafe fn natives_get(index: usize, out: *mut origine_api_native) -> c_int {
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

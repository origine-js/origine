"""CONTRACT (docs/contracts.md, surface F): symbol prefixes of the Rust code the program's link keeps visible.

Zig, the V8 bindings and the C++ glue call into the Rust objects through these. Every `#[no_mangle]`
item of the Rust crates must start with one of them, which `rust/scripts/check-exports.py`
(`//build/bazel/contracts:check_exports`) checks; the first prefix is origine's own C ABI
(`origine_oxc_*`, `origine_api_*`, `origine_api_native_*`). Keep this a plain literal: the script
reads it with `ast.literal_eval`.
"""

KEPT_SYMBOL_PREFIXES = [
    "origine_",
    "crdtp__",
    "v8_inspector__",
    "rusty_v8_RustObj_",
    "v8__ValueSerializer__Delegate__",
    "v8__ValueDeserializer__Delegate__",
]

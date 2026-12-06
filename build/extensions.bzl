"""The optional extensions compiled into origine. `EXTENSIONS` is the default build, `KNOWN` every optional
extension: build/bazel/settings declares a flag per entry (`--//build/bazel/settings:<name>=false` turns one off),
src/BUILD.bazel checks `requires`, and `just build -F` (build/bazel/build.py) reads this file. Keep both plain
literals. The order is the tree's (src/ext/index.zig, rust/crates/origine_api/src/extensions.rs).
"""

EXTENSIONS = ["typescript", "tls", "http", "dns"]

# `requires` lists only optional extensions (the mandatory ones are always on). `cargo` is the Cargo features of
# rust/Cargo.toml it turns on; `native_deps` the native libraries it links.
KNOWN = {
    "typescript": {
        "doc": "oxc TypeScript/JSX transformer (api.transform, REPL type erasure)",
        "requires": [],
        "cargo": ["typescript"],
        "native_deps": [],
    },
    "tls": {
        "doc": "TLS (api.tls; rustls on AWS-LC)",
        "requires": [],
        "cargo": ["tls"],
        "native_deps": ["//lib/aws-lc:aws_lc_crypto"],
    },
    "http": {
        "doc": "HTTP/2 client and server (api.http; links nghttp2)",
        "requires": [],
        "cargo": ["http"],
        "native_deps": ["@origine_nghttp2//:nghttp2"],
    },
    "dns": {
        "doc": "DNS resolver (api.dns)",
        "requires": [],
        "cargo": ["dns"],
        "native_deps": [],
    },
}

def if_ext(name, value):
    """Returns `value` when `--//build/bazel/settings:<name>` is true, else `[]` (a select)."""
    if name not in KNOWN:
        fail("unknown extension: " + name)
    return select({
        "//build/bazel/settings:{}_on".format(name): value,
        "//conditions:default": [],
    })

def _all(key):
    result = []
    for name in KNOWN:
        result = result + if_ext(name, KNOWN[name][key])
    return result

def cargo_features():
    """The Cargo features of the enabled extensions (a select)."""
    return _all("cargo")

def native_deps():
    """The native libraries of the enabled extensions (a select)."""
    return _all("native_deps")

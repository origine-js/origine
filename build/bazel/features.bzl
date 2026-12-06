"""The storage options (`COMPRESSION`) and `if_feature`. The optional extensions are in build/extensions.bzl.

Keep `COMPRESSION` a plain literal: build/bazel/build.py reads this file.
"""

# How blobs are stored; all off by default; `release-small` turns the first two on (build.py). Each is a
# flag in //build/bazel/settings and an option of `just build -C` (build.py names them `engine-snapshot`, ...).
COMPRESSION = {
    "engine_snapshot_compression": {
        "doc": "engine snapshot embedded LZ4-compressed, expanded at startup (~0.1 ms)",
    },
    "icu_compression": {
        "doc": "ICU data embedded zstd-compressed, expanded on first Intl use (~7 MB smaller)",
    },
    "user_snapshot_compression": {
        "doc": "init snapshots in the global cache LZ4-compressed",
    },
    "user_codecache_compression": {
        "doc": "code caches in the global cache LZ4-compressed",
    },
}

def if_feature(feature, value):
    """Returns `value` when `--//build/bazel/settings:<feature>` is true, else `[]` (a select).

    For a compression option or `networking`; an extension uses `if_ext`."""
    if feature not in COMPRESSION and feature != "networking":
        fail("unknown feature: " + feature)
    return select({
        "//build/bazel/settings:{}_on".format(feature): value,
        "//conditions:default": [],
    })

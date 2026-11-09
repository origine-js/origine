"""`zig_native_test`: a Zig test that links the program's native libraries.

The Zig modules carry no C dependencies (a `cc_library` dep would run rules_zig's translate-c over
V8's and mimalloc's headers; see lib/v8_zig/BUILD.bazel). A test needs those libraries to link,
as the program does (`_NATIVE_DEPS` in src/BUILD.bazel). So the test is rules_zig's `zig_test`
linked by the C++ toolchain (`use_cc_common_link`: `zig test-obj`, then V8's Clang and ld64.lld),
with the native libraries as a dependency that has a linking context and nothing else.
"""

load("@rules_cc//cc/common:cc_info.bzl", "CcInfo")
load("@rules_cc//cc/common:cc_common.bzl", "cc_common")
load("@rules_zig//zig:defs.bzl", "zig_configure_test", "zig_test")

def _link_only_impl(ctx):
    return [CcInfo(linking_context = cc_common.merge_cc_infos(
        cc_infos = [dep[CcInfo] for dep in ctx.attr.deps],
    ).linking_context)]

_link_only = rule(
    implementation = _link_only_impl,
    attrs = {"deps": attr.label_list(providers = [CcInfo])},
    doc = "The libraries of `deps` to link, without their headers or defines.",
)

def zig_native_test(name, native_deps, unconfigured_visibility = None, **kwargs):
    """A `zig_test` (`kwargs`) linked with `native_deps` (cc libraries) by the C++ toolchain.

    The test runs in the default mode (debug) unless `--@rules_zig//zig/settings:mode` says otherwise.
    """
    _link_only(name = name + "_native", deps = native_deps, testonly = True)
    zig_test(
        name = name + "_unconfigured",
        deps = kwargs.pop("deps", []) + [":" + name + "_native"],
        tags = ["manual"],
        testonly = True,
        visibility = unconfigured_visibility,
        **{k: v for k, v in kwargs.items() if k not in ["size", "timeout", "env", "tags", "visibility", "flaky", "local"]}
    )
    zig_configure_test(
        name = name,
        actual = ":" + name + "_unconfigured",
        use_cc_common_link = 1,
        **{k: v for k, v in kwargs.items() if k in ["size", "timeout", "env", "tags", "visibility", "flaky", "local"]}
    )

"""The Bazel Rust toolchain's rustfmt for bindgen's output (origine_gen) and the Zig-generated Rust files.

`rustfmt_tool` is a script that runs it with rust/rustfmt.toml (Cargo's runs found that file from their
working directory, which an action's is not); `rustfmt_files` lists everything the script needs, to be a
`tools` entry beside it, because a genrule's tool runfiles are not in the action's execution root.
"""

def _toolchain(ctx):
    return ctx.toolchains["@rules_rust//rust/rustfmt:toolchain_type"]

def _tool_impl(ctx):
    script = ctx.actions.declare_file(ctx.label.name + ".sh")
    ctx.actions.write(
        script,
        "#!/bin/sh\nexec '{}' --config-path '{}' \"$@\"\n".format(_toolchain(ctx).rustfmt.path, ctx.file.config.path),
        is_executable = True,
    )
    return [DefaultInfo(executable = script)]

def _files_impl(ctx):
    return [DefaultInfo(files = depset([ctx.file.config], transitive = [_toolchain(ctx).all_files]))]

_ATTRS = {"config": attr.label(allow_single_file = True, mandatory = True)}
_TOOLCHAINS = ["@rules_rust//rust/rustfmt:toolchain_type"]

rustfmt_tool = rule(implementation = _tool_impl, executable = True, attrs = _ATTRS, toolchains = _TOOLCHAINS)
rustfmt_files = rule(implementation = _files_impl, attrs = _ATTRS, toolchains = _TOOLCHAINS)

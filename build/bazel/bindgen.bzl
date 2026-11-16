"""`v8_bindgen`: runs rusty_v8's bindgen on a header with the C++ flags of a `cc_library`.

The clang arguments are the toolchain's own `c++-compile` command line for `cc_dep`'s compilation
context (includes, defines, libc++ and SDK flags), so the bindings see exactly the ABI the shim
and V8 are compiled with. Replaces the Cargo build script's lookup in GN's compile_commands.json.
"""

load("@bazel_tools//tools/build_defs/cc:action_names.bzl", "ACTION_NAMES")
load("@origine_macos_sdk//:sdk_root.bzl", "LIBCLANG_DIR")
load("@rules_cc//cc:find_cc_toolchain.bzl", "find_cc_toolchain", "use_cc_toolchain")
load("@rules_cc//cc/common:cc_common.bzl", "cc_common")
load("@rules_cc//cc/common:cc_info.bzl", "CcInfo")

# V8 builds its own code with these off for Clang (its bazel/defs.bzl `is_clang` copts): the headers
# use `offsetof` on non-standard-layout classes, and Abseil spells an attribute the pinned Clang has
# renamed. A CcInfo does not carry a target's copts, so the parses repeat them.
V8_CLANG_WARNING_FLAGS = ["-Wno-invalid-offsetof", "-Wno-deprecated-attributes"]

def _clang_args(ctx, keep_resource_dir = False):
    cc_toolchain = find_cc_toolchain(ctx)
    features = cc_common.configure_features(
        ctx = ctx,
        cc_toolchain = cc_toolchain,
        requested_features = ctx.features,
        unsupported_features = ctx.disabled_features,
    )
    context = ctx.attr.cc_dep[CcInfo].compilation_context
    variables = cc_common.create_compile_variables(
        feature_configuration = features,
        cc_toolchain = cc_toolchain,
        include_directories = context.includes,
        quote_include_directories = context.quote_includes,
        system_include_directories = depset(transitive = [context.system_includes, context.external_includes]),
        framework_include_directories = context.framework_includes,
        preprocessor_defines = context.defines,
    )
    line = cc_common.get_memory_inefficient_command_line(
        feature_configuration = features,
        action_name = ACTION_NAMES.cpp_compile,
        variables = variables,
    )

    # libclang (the selected Xcode's) brings its own builtin headers: drop the toolchain's
    # `-resource-dir` (unless the toolchain's own clang runs, `keep_resource_dir`), and code-generation
    # flags that mean nothing to a parse.
    args = []
    skip = False
    for flag in line:
        if skip:
            skip = False
        elif flag == "-resource-dir" and not keep_resource_dir:
            skip = True
        elif not flag.startswith("-flto"):
            args.append(flag)
    return args + V8_CLANG_WARNING_FLAGS, cc_toolchain

def _v8_bindgen_impl(ctx):
    out = ctx.actions.declare_file(ctx.label.name + ".rs")
    clang_args, cc_toolchain = _clang_args(ctx)
    args = ctx.actions.args()
    args.add(ctx.file.header)
    args.add(out)
    args.add_all(["-x", "c++"] + clang_args)

    # Only source headers: the public V8 API needs none of V8's generated (torque) headers, and
    # listing them would run those generators for a parse.
    headers = [f for f in ctx.attr.cc_dep[CcInfo].compilation_context.headers.to_list() if f.is_source]
    ctx.actions.run(
        executable = ctx.executable._bindgen,
        arguments = [args],
        inputs = depset([ctx.file.header] + ctx.files.srcs + headers + [ctx.file._libclang], transitive = [cc_toolchain.all_files]),
        outputs = [out],
        env = {"LIBCLANG_PATH": LIBCLANG_DIR},
        mnemonic = "RustBindgen",
        progress_message = "Generating Rust bindings for %{label}",
    )
    return [DefaultInfo(files = depset([out]))]

v8_bindgen = rule(
    implementation = _v8_bindgen_impl,
    attrs = {
        "header": attr.label(allow_single_file = True, mandatory = True),
        "srcs": attr.label_list(allow_files = True, doc = "Headers the header includes beside it."),
        "cc_dep": attr.label(providers = [CcInfo], mandatory = True, doc = "Whose compilation context the header is parsed in."),
        "_bindgen": attr.label(default = "//lib/v8_zig/rusty_v8:bindgen", executable = True, cfg = "exec"),
        "_libclang": attr.label(default = "@origine_macos_sdk//:libclang.dylib", allow_single_file = True),
    },
    fragments = ["cpp"],
    toolchains = use_cc_toolchain(),
)

def _v8_bindgen_gen_impl(ctx):
    clang_args, cc_toolchain = _clang_args(ctx, keep_resource_dir = True)
    features = cc_common.configure_features(
        ctx = ctx,
        cc_toolchain = cc_toolchain,
        requested_features = ctx.features,
        unsupported_features = ctx.disabled_features,
    )
    compiler = cc_common.get_tool_for_action(feature_configuration = features, action_name = ACTION_NAMES.cpp_compile)

    # The command line of lib/v8_zig/tools/bindgen's `Clang.loadArgv`: scratch directory, binding.cc, the
    # compiler, its flags. The toolchain's flags come first, then what the shim's `v8_library` adds (its
    # copts, patches/v8/0004-origine-binding.patch), which a CcInfo does not carry.
    source = [f for f in ctx.files.srcs if f.basename == "binding.cc"][0]
    scratch = ctx.actions.declare_directory(ctx.label.name + ".scratch")
    argv_file = ctx.actions.declare_file(ctx.label.name + ".argv")
    ctx.actions.write(argv_file, "\n".join([scratch.path, source.path, compiler] + clang_args + ctx.attr.extra_flags) + "\n")

    context = ctx.attr.cc_dep[CcInfo].compilation_context
    out_zig = ctx.outputs.binding_zig
    out_h = ctx.outputs.layout_gen_h
    out_externs = ctx.outputs.externs_gen_zig
    ctx.actions.run(
        executable = ctx.executable._bindgen,
        arguments = ["gen", "argv:" + argv_file.path, ctx.file.layout.path, ctx.file.typemap.path, out_zig.path, out_h.path, out_externs.path],
        inputs = depset(
            [argv_file, ctx.file.layout, ctx.file.typemap] + ctx.files.srcs,
            transitive = [context.headers, cc_toolchain.all_files],
        ),
        outputs = [out_zig, out_h, out_externs, scratch],
        mnemonic = "V8Bindgen",
        progress_message = "Generating the Zig binding of V8 (%{label})",
    )
    return [DefaultInfo(files = depset([out_zig, out_h, out_externs]))]

v8_bindgen_gen = rule(
    implementation = _v8_bindgen_gen_impl,
    doc = "lib/v8_zig/tools/bindgen `gen` on the Bazel V8: binding.zig, layout.gen.h and externs.gen.zig, measured with the toolchain's own clang on `cc_dep`'s compile line.",
    attrs = {
        "srcs": attr.label_list(allow_files = True, mandatory = True, doc = "The shim's files: binding.cc, which is parsed, and what it includes."),
        "layout": attr.label(allow_single_file = True, mandatory = True),
        "typemap": attr.label(allow_single_file = True, mandatory = True),
        "cc_dep": attr.label(providers = [CcInfo], mandatory = True, doc = "Whose compilation context the shim is parsed in."),
        "extra_flags": attr.string_list(doc = "Compile flags the shim's own target adds."),
        "binding_zig": attr.output(mandatory = True),
        "layout_gen_h": attr.output(mandatory = True),
        "externs_gen_zig": attr.output(mandatory = True),
        "_bindgen": attr.label(default = "//lib/v8_zig/tools/bindgen", executable = True, cfg = "exec"),
    },
    fragments = ["cpp"],
    toolchains = use_cc_toolchain(),
)

def _v8_shim_objects_impl(ctx):
    clang_args, cc_toolchain = _clang_args(ctx, keep_resource_dir = True)
    features = cc_common.configure_features(
        ctx = ctx,
        cc_toolchain = cc_toolchain,
        requested_features = ctx.features,
        unsupported_features = ctx.disabled_features,
    )
    compiler = cc_common.get_tool_for_action(feature_configuration = features, action_name = ACTION_NAMES.cpp_compile)
    context = ctx.attr.cc_dep[CcInfo].compilation_context
    objects = []
    for source in ctx.files.srcs:
        if source.extension != "cc":
            continue
        object = ctx.actions.declare_file("{}/{}.o".format(ctx.label.name, source.basename))
        objects.append(object)
        ctx.actions.run(
            executable = compiler,
            arguments = clang_args + ctx.attr.extra_flags + ["-fno-lto", "-c", source.path, "-o", object.path],
            inputs = depset(ctx.files.srcs, transitive = [context.headers, cc_toolchain.all_files]),
            outputs = [object],
            mnemonic = "V8ShimObject",
            progress_message = "Compiling %{input} as a native object for symbol checks",
        )
    return [DefaultInfo(files = depset(objects))]

v8_shim_objects = rule(
    implementation = _v8_shim_objects_impl,
    doc = "The shim's sources compiled as native (non-LTO) objects with `cc_dep`'s compile line, so `nm` can read their symbols: V8's own objects are LLVM bitcode in release configurations, which the system nm cannot read.",
    attrs = {
        "srcs": attr.label_list(allow_files = True, mandatory = True),
        "cc_dep": attr.label(providers = [CcInfo], mandatory = True),
        "extra_flags": attr.string_list(),
    },
    fragments = ["cpp"],
    toolchains = use_cc_toolchain(),
)

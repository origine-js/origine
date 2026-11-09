//! The only build.zig a Bazel-built workspace needs. ZLS looks for a build.zig above each source file before it
//! starts its build runner; the runner (build_runner.zig, set by zls.json) answers from `.zls/build_config.json`
//! and never loads this file, so it declares no steps. At the cutover this replaces the root build.zig.
const std = @import("std");

pub fn build(b: *std.Build) void {
    _ = b;
}

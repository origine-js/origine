//! A ZLS build runner for a workspace built by Bazel (build/bazel/zls/BUILD.bazel, `just zls`).
//!
//! ZLS runs it through `zig build --build-runner` in the workspace root and reads the module graph (a
//! BuildConfig JSON) from its standard output. `just zls` wrote that JSON to `.zls/build_config.json`;
//! reading a file, not asking Bazel, keeps the editor from waiting on Bazel's lock. The workspace needs a
//! `build.zig` for `zig build` to start, but its content is never run.
const std = @import("std");

pub fn main(init: std.process.Init) !void {
    var child = try std.process.spawn(init.io, .{ .argv = &.{ "cat", ".zls/build_config.json" } });
    _ = try child.wait(init.io);
}

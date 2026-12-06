//! Embedded std wrappers with private JS class factories; validation stays in JS.
const Module = @import("../../../api/module.zig").Module;

pub const id = "origine:@std/io";
pub const source = @embedFile("io.js");

pub fn modules() [1]Module {
    return .{.{ .id = id, .source = source }};
}

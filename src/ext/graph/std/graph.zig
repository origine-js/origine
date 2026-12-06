//! Embedded std wrappers with private JS class factories; validation stays in JS.
const Module = @import("../../../api/module.zig").Module;

pub fn modules() [6]Module {
    return .{
        .{ .id = "origine:@std/graph/module", .source = @embedFile("module.js") },
        .{ .id = "origine:@std/graph/import", .source = @embedFile("import.js") },
        .{ .id = "origine:@std/graph/resolve", .source = @embedFile("resolve.js") },
        .{ .id = "origine:@std/graph/resolve/layers", .source = @embedFile("resolve/layers.js") },
        .{ .id = "origine:@std/graph/providers", .source = @embedFile("providers.js") },
        .{ .id = "origine:@std/graph/cache", .source = @embedFile("cache.js") },
    };
}

//! Every extension, in the canonical order (= init order). An optional one that is off is not imported,
//! so it is not compiled.
const std = @import("std");
const on = @import("origine_config");
const ext = @import("ext.zig");

pub const all = [_]ext.Extension{ @import("host/ext.zig").extension, @import("graph/ext.zig").extension } ++
    (if (on.typescript) [_]ext.Extension{@import("typescript/ext.zig").extension} else [_]ext.Extension{}) ++
    [_]ext.Extension{ @import("runtime/ext.zig").extension, @import("channel/ext.zig").extension, @import("io/ext.zig").extension, @import("fs/ext.zig").extension } ++
    (if (on.tls) [_]ext.Extension{@import("tls/ext.zig").extension} else [_]ext.Extension{}) ++
    (if (on.http) [_]ext.Extension{@import("http/ext.zig").extension} else [_]ext.Extension{}) ++
    (if (on.dns) [_]ext.Extension{@import("dns/ext.zig").extension} else [_]ext.Extension{}) ++
    [_]ext.Extension{@import("isolate/ext.zig").extension};

/// Every glue key in the tree with its owner, compiled or not: a key of a compiled-out extension is
/// refused with `PermissionDenied`, an unknown one with `InvalidInput`.
pub const known = [_]ext.Known{
    .{ .name = "host", .extension = "host" },     .{ .name = "graph", .extension = "graph" },
    .{ .name = "context", .extension = "graph" }, .{ .name = "io", .extension = "io" },
    .{ .name = "net", .extension = "io" },        .{ .name = "fs", .extension = "fs" },
    .{ .name = "tls", .extension = "tls" },       .{ .name = "http", .extension = "http" },
    .{ .name = "dns", .extension = "dns" },       .{ .name = "isolate", .extension = "isolate" },
};

/// Whether extension `name` is compiled in.
pub fn has(comptime name: []const u8) bool {
    inline for (all) |extension| {
        if (comptime std.mem.eql(u8, extension.name, name)) return true;
    }
    return false;
}

comptime {
    ext.checkOrder(&all);
}

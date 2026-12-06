//! `api.http`.
const ext = @import("../ext.zig");
const host_api = @import("../../api/host.zig");
const Host = host_api.Host;

fn hasRuntime(host: *const Host) bool {
    return host.runtime != null;
}

pub const extension: ext.Extension = .{
    .name = "http",
    .rust = true,
    .requires = &.{"io"},
    .available = hasRuntime,
    .namespaces = &.{.{ .name = "http", .rust = "http" }},
};

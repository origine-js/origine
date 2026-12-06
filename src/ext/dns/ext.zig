//! `api.dns` and the resolver presets.
const ext = @import("../ext.zig");
const std_dns = @import("../../api/std/dns.zig");
const host_api = @import("../../api/host.zig");
const Host = host_api.Host;

fn hasRuntime(host: *const Host) bool {
    return host.runtime != null;
}

const std_modules = std_dns.modules();

pub const extension: ext.Extension = .{
    .name = "dns",
    .rust = true,
    .requires = &.{"io"},
    .std = &std_modules,
    .available = hasRuntime,
    .namespaces = &.{.{ .name = "dns", .rust = "dns" }},
};

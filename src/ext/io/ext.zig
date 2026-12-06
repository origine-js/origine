//! `api.io` and `api.net`.
const std = @import("std");
const ext = @import("../ext.zig");
const std_net = @import("../../api/std/net.zig");
const host_api = @import("../../api/host.zig");
const Host = host_api.Host;

fn hasRuntime(host: *const Host) bool {
    return host.runtime != null;
}

const std_modules = std_net.modules();

pub const extension: ext.Extension = .{
    .name = "io",
    .rust = true,
    .requires = &.{"runtime"},
    .std = &std_modules,
    .available = hasRuntime,
    .namespaces = &.{ .{ .name = "io", .rust = "io" }, .{ .name = "net", .rust = "net" } },
    .flags = &.{ .{ .prefix = "--net-connect=", .apply = connectFlag }, .{ .prefix = "--net-listen=", .apply = listenFlag } },
};

/// `--net-connect=<cidr>[@ports]` and `--net-listen=<cidr>[@ports]` add a rule to the loopback default (the
/// grammar is `docs/net-grant.md`); `<cidr>` may be `any` (both families, everywhere).
fn netRule(alloc: std.mem.Allocator, rules: *std.ArrayList(u8), kind: []const u8, spec: []const u8) anyerror!void {
    const at = std.mem.indexOfScalar(u8, spec, '@');
    const cidr = if (at) |i| spec[0..i] else spec;
    const ports = if (at) |i| spec[i + 1 ..] else "*";
    if (std.mem.eql(u8, cidr, "any")) {
        try rules.print(alloc, "{s} 0.0.0.0/0 {s}\n{s} ::/0 {s}\n", .{ kind, ports, kind, ports });
    } else {
        try rules.print(alloc, "{s} {s} {s}\n", .{ kind, cidr, ports });
    }
}

fn connectFlag(alloc: std.mem.Allocator, rules: *std.ArrayList(u8), value: []const u8) anyerror!void {
    return netRule(alloc, rules, "connect", value);
}

fn listenFlag(alloc: std.mem.Allocator, rules: *std.ArrayList(u8), value: []const u8) anyerror!void {
    return netRule(alloc, rules, "listen", value);
}

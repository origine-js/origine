//! `api.fs`: grants (Zig) and the async fs natives (Rust).
const v8 = @import("@v8");
const ext = @import("../ext.zig");
const binding = @import("../../api/binding.zig");
const func = binding.func;
const host_api = @import("../../api/host.zig");
const ScopeState = host_api.ScopeState;
const Host = host_api.Host;
const fs_api = @import("../../api/fs.zig");
const std_fs = @import("../../api/std/fs.zig");
const std_io = @import("../../api/std/io.zig");

const std_modules = std_fs.modules() ++ std_io.modules();

pub const extension: ext.Extension = .{
    .name = "fs",
    .rust = true,
    .requires = &.{"runtime"},
    .std = &std_modules,
    .namespaces = &.{.{ .name = "fs", .build = buildFs, .rust = "fsAsync", .rust_available = hasAsyncFs }},
    .hooks = .{ .host_deinit = deinitFs },
};

fn hasAsyncFs(host: *const Host) bool {
    return host.runtime != null and host.fs != null and host.fs.?.async;
}

fn buildFs(env: binding.Env, call: *binding.Call, state: *ScopeState) anyerror!v8.Object {
    _ = env;
    return call.object(ScopeState, state, .{
        .fsRequest = func(fs_api.request, .{ .side_effect = .any }),
        .fsRequestAsync = func(fs_api.requestAsync, .{ .side_effect = .any }),
        .fsAsyncClosed = func(fs_api.asyncClosed, .{ .side_effect = .any }),
    });
}

/// Grants, async grants and async grant requests.
fn deinitFs(host: *Host) void {
    const alloc = host.allocator;
    for (host.grants.items) |grant| {
        grant.deinit();
        alloc.destroy(grant);
    }
    host.grants.deinit(alloc);
    host.async_grants.deinit(alloc);
    for (host.async_requests.items) |pending| {
        pending.resolver.deinit();
        alloc.destroy(pending);
    }
    host.async_requests.deinit(alloc);
}

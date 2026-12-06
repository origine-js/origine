//! `api.isolate`: child isolates.
//!
//! The snapshots belong to `host` until stage 7 but are released by this extension's `host_deinit`,
//! so the order of `Host.destroy` stays as it was.
const v8 = @import("@v8");
const ext = @import("../ext.zig");
const binding = @import("../../api/binding.zig");
const func = binding.func;
const host_api = @import("../../api/host.zig");
const ScopeState = host_api.ScopeState;
const Host = host_api.Host;
const isolate_api = @import("../../api/isolate.zig");

pub const extension: ext.Extension = .{
    .name = "isolate",
    .requires = &.{ "channel", "host" },
    .available = hasIsolates,
    .namespaces = &.{.{ .name = "isolate", .build = buildIsolate }},
    .hooks = .{ .host_deinit = deinitIsolate },
};

fn hasIsolates(host: *const Host) bool {
    return host.isolates != null;
}

fn buildIsolate(env: binding.Env, call: *binding.Call, state: *ScopeState) anyerror!v8.Object {
    _ = env;
    return call.object(ScopeState, state, .{
        .isolate = .{
            .spawn = func(isolate_api.spawn, .{ .side_effect = .any }),
            .terminate = func(isolate_api.terminate, .{ .side_effect = .any }),
            .outcome = func(isolate_api.outcome, .{ .side_effect = .any }),
            .failure = func(isolate_api.failure, .{ .side_effect = .any }),
            .link = func(isolate_api.link, .{ .side_effect = .none }),
        },
    });
}

/// Children are terminated, joined and destroyed, then the snapshots released.
fn deinitIsolate(host: *Host) void {
    const alloc = host.allocator;
    for (host.children.items) |child| {
        child.terminate();
        _ = child.join();
        child.destroy();
    }
    host.children.deinit(alloc);
    for (host.snapshots.items) |item| if (item) |rec| rec.release();
    host.snapshots.deinit(alloc);
}

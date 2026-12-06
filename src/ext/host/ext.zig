//! `api.host`: the process environment, threading and snapshots.
const v8 = @import("@v8");
const ext = @import("../ext.zig");
const binding = @import("../../api/binding.zig");
const func = binding.func;
const host_api = @import("../../api/host.zig");
const ScopeState = host_api.ScopeState;
const Host = host_api.Host;
const env_api = @import("../../api/env.zig");
const threading_api = @import("../../api/threading.zig");
const snapshot_api = @import("../../api/snapshot.zig");

pub const extension: ext.Extension = .{
    .name = "host",
    .namespaces = &.{.{ .name = "host", .build = buildHost }},
};

fn buildHost(env: binding.Env, call: *binding.Call, state: *ScopeState) anyerror!v8.Object {
    _ = env;
    return call.object(ScopeState, state, .{
        .env = .{
            .args = func(env_api.args, .{ .side_effect = .none }),
            .get = func(env_api.get, .{ .side_effect = .none }),
            .list = func(env_api.list, .{ .side_effect = .none }),
        },
        .threading = .{
            .parallelism = func(threading_api.parallelism, .{ .side_effect = .none }),
            .attach = func(Host.attachChannels, .{ .side_effect = .any }),
            .identity = func(threading_api.identity, .{ .side_effect = .none }),
        },
        .snapshot = .{
            .create = func(snapshot_api.create, .{ .side_effect = .any }),
            .fromRaw = func(snapshot_api.fromRaw, .{ .side_effect = .any }),
            .fromFile = func(snapshot_api.fromFile, .{ .side_effect = .any }),
            .blob = func(snapshot_api.blob, .{ .side_effect = .any }),
            .file = func(snapshot_api.file, .{ .side_effect = .any }),
            .init = func(snapshot_api.initOf, .{ .side_effect = .any }),
            .close = func(snapshot_api.close, .{ .side_effect = .any }),
        },
    });
}

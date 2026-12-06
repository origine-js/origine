//! `api.graph` and `api.context`: the module graph. One set of natives serves both glue keys.
const v8 = @import("@v8");
const ext = @import("../ext.zig");
const binding = @import("../../api/binding.zig");
const func = binding.func;
const host_api = @import("../../api/host.zig");
const ScopeState = host_api.ScopeState;
const Host = host_api.Host;
const graph_api = @import("../../api/graph.zig");
const context_api = @import("../../api/context.zig");
const std_graph = @import("../../api/std/graph.zig");

const std_modules = std_graph.modules();

pub const extension: ext.Extension = .{
    .name = "graph",
    .std = &std_modules,
    .namespaces = &.{ .{ .name = "graph", .build = buildGraph }, .{ .name = "context", .build = buildGraph } },
    .hooks = .{ .host_deinit = deinitGraph },
};

fn buildGraph(env: binding.Env, call: *binding.Call, state: *ScopeState) anyerror!v8.Object {
    _ = env;
    return call.object(ScopeState, state, .{
        .graph = .{
            .create = func(graph_api.graphCreate, .{ .side_effect = .any }),
            .close = func(graph_api.graphClose, .{ .side_effect = .any }),
            .handler = func(graph_api.handler, .{ .side_effect = .any }),
            .layer = func(graph_api.layer, .{ .side_effect = .any }),
            .hook = func(graph_api.hook, .{ .side_effect = .any }),
            .transform = func(graph_api.transform, .{ .side_effect = .any }),
            .readSource = func(graph_api.readSource, .{ .side_effect = .any }),
            .compileRequests = func(graph_api.compileRequests, .{ .side_effect = .any }),
            .bind = func(graph_api.bind, .{ .side_effect = .any }),
            .asyncOps = func(graph_api.asyncOps, .{ .side_effect = .any }),
            .grantRef = func(graph_api.grantRef, .{ .side_effect = .any }),
            .codeCacheCreate = func(graph_api.codeCacheCreate, .{ .side_effect = .any }),
            .codeCacheClose = func(graph_api.codeCacheClose, .{ .side_effect = .any }),
            .codeCacheAlive = func(graph_api.codeCacheAlive, .{ .side_effect = .any }),
            .utf8 = func(graph_api.utf8, .{ .side_effect = .any }),
            .sourceHash = func(graph_api.sourceHash, .{ .side_effect = .any }),
            .jsonModule = func(graph_api.jsonModule, .{ .side_effect = .any }),
            .handlerPin = func(graph_api.handlerPin, .{ .side_effect = .any }),
            .handlerUnpin = func(graph_api.handlerUnpin, .{ .side_effect = .any }),
            .handlersFreed = func(graph_api.handlersFreed, .{ .side_effect = .any }),
            .cacheCreate = func(graph_api.cacheCreate, .{ .side_effect = .any }),
            .cacheAlive = func(graph_api.cacheAlive, .{ .side_effect = .any }),
        },
        .context = .{
            .create = func(context_api.create, .{ .side_effect = .any }),
            .importSpecifier = func(context_api.importSpecifier, .{ .side_effect = .any }),
            .evaluateSource = func(context_api.evaluateSource, .{ .side_effect = .any }),
            .close = func(context_api.close, .{ .side_effect = .any }),
            .cacheSize = func(context_api.cacheSize, .{ .side_effect = .any }),
            .cacheDelete = func(context_api.cacheDelete, .{ .side_effect = .any }),
            .cacheClear = func(context_api.cacheClear, .{ .side_effect = .any }),
            .flush = func(context_api.flush, .{ .side_effect = .any }),
            .cachePut = func(context_api.cachePut, .{ .side_effect = .any }),
            .pin = func(context_api.pin, .{ .side_effect = .any }),
            .unpin = func(context_api.unpin, .{ .side_effect = .any }),
            .namespaceOf = func(context_api.namespaceOf, .{ .side_effect = .any }),
            .preload = func(context_api.preloadScript, .{ .side_effect = .any }),
            .preloadModule = func(context_api.preloadModule, .{ .side_effect = .any }),
        },
    });
}

/// Contexts, orphans, handlers, caches, graphs and code caches, in that order.
fn deinitGraph(host: *Host) void {
    const alloc = host.allocator;
    for (host.contexts.values()) |context| {
        context.deinit();
        alloc.destroy(context);
    }
    host.contexts.deinit(alloc);
    for (host.orphans.items) |pending| context_api.freePending(alloc, pending);
    host.orphans.deinit(alloc);
    for (host.handlers.values()) |item| {
        item.deinit();
        alloc.destroy(item);
    }
    host.handlers.deinit(alloc);
    for (host.caches.values()) |table| alloc.destroy(table);
    host.caches.deinit(alloc);
    host.freed_handlers.deinit(alloc);
    for (host.graphs.values()) |item| {
        item.deinit();
        alloc.destroy(item);
    }
    host.graphs.deinit(alloc);
    for (host.code_caches.values()) |item| {
        item.deinit();
        alloc.destroy(item);
    }
    host.code_caches.deinit(alloc);
}

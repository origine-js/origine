//! The shape of an extension's Zig half (docs/redesign/impl/01-extensions.md section 4) and what is
//! computed over a list of them. Each extension is `src/ext/<name>/ext.zig`; `index.zig` lists them.
const std = @import("std");
const v8 = @import("@v8");
const binding = @import("../api/binding.zig");
const module_api = @import("../api/module.zig");
const host_api = @import("../api/host.zig");
const Host = host_api.Host;
const ScopeState = host_api.ScopeState;
const std_errors = @import("../api/std/errors.zig");
const std_errno = @import("../api/std/errno.zig");
const std_text = @import("../api/std/text.zig");
const std_data = @import("../api/std/data.zig");
const std_quansync = @import("../api/std/quansync.zig");
const std_debug = @import("../api/std/debug.zig");

pub const Extension = struct {
    name: []const u8,
    requires: []const []const u8 = &.{},
    optional: []const []const u8 = &.{},
    namespaces: []const Namespace = &.{},
    std: []const module_api.Module = &.{},
    /// Null: every host has it. Else whether this host has it (refused with `PermissionDenied`).
    available: ?*const fn (*const Host) bool = null,
    hooks: Hooks = .{},
    flags: []const Flag = &.{},
    /// True when `rust/src/extensions.rs` has an `Extension` of the same name.
    rust: bool = false,
};

pub const Namespace = struct {
    /// The key the glue asks for (`native.bind(name)`).
    name: []const u8,
    /// False: never served by `native.bind` (`channel`, installed by `native.threading.attach`).
    bindable: bool = true,
    /// Zig natives for one realm: an object whose own keys are set on the glue's `native` object.
    build: ?*const fn (env: binding.Env, call: *binding.Call, state: *ScopeState) anyerror!v8.Object = null,
    /// The namespace of the Rust natives installed with it (the first segment of their `path`). Null: none.
    rust: ?[]const u8 = null,
    /// Null: whenever the namespace is served. Else a condition for the Rust half only; false skips it silently.
    rust_available: ?*const fn (*const Host) bool = null,
};

pub const Hooks = struct {
    /// Zig-side teardown, run by `Host.destroy`.
    host_deinit: ?*const fn (*Host) void = null,
};

pub const Flag = struct {
    /// With its `=`: "--net-connect=".
    prefix: []const u8,
    /// Appends what the flag means to the rule text.
    apply: *const fn (alloc: std.mem.Allocator, rules: *std.ArrayList(u8), value: []const u8) anyerror!void,
};

pub const Known = struct { name: []const u8, extension: []const u8 };

/// The std modules every host has, before any extension's.
pub const core_std = std_errors.modules() ++ std_errno.modules() ++ std_text.modules() ++
    std_data.modules() ++ std_quansync.modules() ++ std_debug.modules();

/// Compile error unless: names unique; every `requires` name is in `all` and earlier; the entries with
/// `rust = true` are contiguous; namespace names unique across `all`; every module with `bindings != null`
/// sits below index `binding.max_rebind` in `stdModules(all)` (a module above it silently loses its natives
/// in a snapshot).
pub fn checkOrder(comptime all: []const Extension) void {
    @setEvalBranchQuota(100_000);
    var rust_state: enum { before, within, after } = .before;
    for (all, 0..) |extension, index| {
        for (all[0..index]) |earlier| {
            if (std.mem.eql(u8, earlier.name, extension.name)) @compileError("duplicate extension " ++ extension.name);
        }
        for (extension.requires) |required| {
            for (all[0..index]) |earlier| {
                if (std.mem.eql(u8, earlier.name, required)) break;
            } else @compileError(extension.name ++ " requires " ++ required ++ ", which is not listed before it");
        }
        if (extension.rust) {
            if (rust_state == .after) @compileError("the Rust-backed extensions must be contiguous: " ++ extension.name);
            rust_state = .within;
        } else if (rust_state == .within) rust_state = .after;
        for (extension.namespaces, 0..) |namespace, n| {
            for (extension.namespaces[0..n]) |other| {
                if (std.mem.eql(u8, other.name, namespace.name)) @compileError("duplicate namespace " ++ namespace.name);
            }
            for (all[0..index]) |earlier| for (earlier.namespaces) |other| {
                if (std.mem.eql(u8, other.name, namespace.name)) @compileError("duplicate namespace " ++ namespace.name);
            };
        }
    }
    for (stdModules(all), 0..) |module, index| {
        if (module.bindings != null and index >= binding.max_rebind) @compileError("std module with natives above binding.max_rebind: " ++ module.id);
    }
}

fn count(comptime all: []const Extension) usize {
    var total: usize = core_std.len;
    for (all) |extension| total += extension.std.len;
    return total;
}

/// Core's std modules, then each extension's `std`, in order: one array.
pub fn stdModules(comptime all: []const Extension) [count(all)]module_api.Module {
    var out: [count(all)]module_api.Module = undefined;
    out[0..core_std.len].* = core_std;
    var at: usize = core_std.len;
    for (all) |extension| for (extension.std) |module| {
        out[at] = module;
        at += 1;
    };
    return out;
}

pub const Found = struct { extension: *const Extension, namespace: *const Namespace };

/// The extension that serves glue key `name`, or null when no compiled one does.
pub fn find(extensions: []const Extension, name: []const u8) ?Found {
    for (extensions) |*extension| for (extension.namespaces) |*namespace| {
        if (std.mem.eql(u8, namespace.name, name)) return .{ .extension = extension, .namespace = namespace };
    };
    return null;
}

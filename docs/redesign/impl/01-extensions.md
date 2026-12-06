# Stage 0: the extension system

Design: [../extensions.md](../extensions.md). Research and decisions: [../research/extension-system.md](../research/extension-system.md)
(cited as R; its section 4 holds the decisions, which this file does not reopen).

This stage changes **no public behaviour**: today's surface is moved into extensions so every later stage lands
inside one. It keeps the JS glue, the errno errors, `PermissionDenied` for a feature that is compiled out, and
the lazy attach of the Rust side.

Line numbers were re-read at commit `f717885` (branch `docs/api-redesign`). Re-check a line before editing it;
if the code there is not what the row says, stop and report.

## 0. How to use this file

- Do the steps of section 10 in order, one commit each, unless section 11 lets two run at the same time.
- Every step ends with the **gate**: `bazel build //src:origine`, `just test` (`bazel test //:tests`), and for
  steps that touch Rust `just check-rust`; for steps that touch an ABI, header or contract `just check-contracts`.
  Each step also names a narrower check: run it first, the gate once at the end of the step.
- A step moves or reshapes code. It never changes what a native does, a JS-visible name, or an error.
- [AGENTS.md](../../../AGENTS.md) applies: no `std.Io` in shipped Zig, Rust errors are enums.
- Something this file does not decide is a question for the owner (section 13), not a choice for the implementer.

## 1. Corrections to the research (read first)

Reading the code at `f717885` changed four things in R's plan. They are corrections of fact, not new decisions.

| # | R said | The code says | So this file does |
| --- | --- | --- | --- |
| K1 | The runtime table (`RuntimeEntry`, `create_runtime`, `start`, timers, `tick_all`, `wait`, `step_draining`) moves into `origine_ext_io`, with `tick` / `wait` hooks | Every async native spawns through it: `native::promise` calls `host.start(pending, …)` (`native.rs:304`), so fs, dns, channel and http need it as much as io does | The runtime table, timers, `Pending`, completions and the async natives' attribute `#[runtime::promise]` form their own extension, **`runtime`** (crate `origine_ext_runtime`, section 5), which every async extension requires. Core knows nothing of async. `runtime` implements the `tick` / `wait` hooks (owner decision, 2026-12-06). |
| K2 | `fs` depends on `io` and registers its grants through a `RuntimeGuest` trait in `io` (E2) | Grants only need a runtime id and its loop (`host.rs:444-490`), which belong to `runtime` after K1 | `origine_ext_fs` depends on `runtime`, not `io`. `RuntimeGuest` exists, owned by `runtime`: io, fs and http implement it to close what they made on a runtime (section 6). |
| K3 | Canonical order `io, fs, tls, http, dns, channel` | `turn()` runs `channel::service` **before** the io deliveries (`host.rs:589-591`) | `channel` comes before `io` in the canonical order, so `deliver` hooks in registry order keep today's sequence (owner: yes, 2026-12-06). |
| K4 | `fs` is available when `Config.fs != null` | `bindCapability` never refuses `fs` (`host.zig:765-769`): the natives fail inside when no root is granted. Only the Rust half `fsAsync` is conditional (`host.zig:844`) | The `fs` namespace is always available; its Rust half has its own condition (`Namespace.rust_available`). |

Two R items marked "unverified" (R 4.1) are settled by reading, see section 12.

## 2. What stage 0 produces

| Thing | Where |
| --- | --- |
| Zig descriptor type, index of extensions | `src/ext/ext.zig`, `src/ext/index.zig` |
| One Zig descriptor per extension | `src/ext/<name>/ext.zig` |
| Support crate | `rust/crates/origine_ext/` (package `origine_ext`) |
| One crate per Rust-backed extension | `rust/crates/ext/<name>/` (package `origine_ext_<name>`) |
| Rust registry and the host C entry points | `rust/src/extensions.rs`, `rust/src/api.rs` (root crate `origine_native`) |
| The manifest | `build/extensions.bzl` |

## 3. The extensions of stage 0

Canonical order = init order. Written in `src/ext/index.zig` and, for the Rust-backed ones, in
`rust/src/extensions.rs`.

| # | Extension | Zig dir | Crate | Glue keys it serves (`native.bind(name)`) | Std modules | Requires | Mandatory |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | core | `src/api/` | `origine_ext` | `bind`, `addr`, `errno`, `detail` (set in `Host.install`, not bindable) | `errors`, `errno`, `text`, `data`, `quansync`, `debug` | | |
| 1 | `host` | `src/ext/host/` | | `host` (keys `env`, `threading`, `snapshot`) | | | yes |
| 2 | `graph` | `src/ext/graph/` | | `graph`, `context` (one object, keys `graph`, `context`) | `graph/*` (6 modules) | | yes |
| 3 | `typescript` | `src/ext/typescript/` | none (`origine_oxc` behind the root feature) | | `transformer/oxc` | `graph` | no |
| 4 | `runtime` | `src/ext/runtime/` | `origine_ext_runtime` | none: no namespace of its own (the loops are created through `io.create`) | | | yes |
| 5 | `channel` | `src/ext/channel/` | `origine_ext_channel` | none: installed by `native.threading.attach` | | `runtime` | yes |
| 6 | `io` | `src/ext/io/` | `origine_ext_io` | `io`, `net` | `net` | `runtime` | yes |
| 7 | `fs` | `src/ext/fs/` | `origine_ext_fs` | `fs` (keys `fsRequest`, `fsRequestAsync`, `fsAsyncClosed`; Rust `fsAsync`) | `fs`, `io` | `runtime` | yes |
| 8 | `tls` | `src/ext/tls/` | `origine_ext_tls` | `tls` | | `io` | no |
| 9 | `http` | `src/ext/http/` | `origine_ext_http` | `http` | | `io` | no |
| 10 | `dns` | `src/ext/dns/` | `origine_ext_dns` | `dns` | `dns/presets` | `io` | no |
| 11 | `isolate` | `src/ext/isolate/` | | `isolate` | | `channel`, `host` | yes |

Availability, read from `bindCapability` (`host.zig:734-856`):

| Extension / namespace | `available` | Refusal |
| --- | --- | --- |
| `io`, `net`, `tls`, `http`, `dns` | `host.runtime != null` | `error.PermissionDenied` (`host.zig:845-848`) |
| `fs` (Zig keys) | always | none |
| `fs` Rust half `fsAsync` | `host.runtime != null and host.fs != null and host.fs.?.async` | skipped silently (`host.zig:844`) |
| `isolate` | `host.isolates != null` | `error.PermissionDenied` (`host.zig:820`) |
| `host`, `graph`, `channel`, `typescript` | always | |
| a name in `known` whose extension is not compiled | | `error.PermissionDenied` (today's `tls_enabled` / `http_enabled` / `dns_enabled` branches) |
| a name not in `known` (the glue's private modules `common`, `util`, …) | | `error.InvalidInput` (`host.zig:735,739`) |

`quic`, `h3`, `http1`, `stdio`, `time`, `random`, `loop`, `stream`, `net` (as a crate) do not exist yet.

## 4. The Zig descriptor

### `src/ext/ext.zig`

```zig
const std = @import("std");
const v8 = @import("@v8");
const binding = @import("../api/binding.zig");
const module_api = @import("../api/module.zig");
const host_api = @import("../api/host.zig");
const Host = host_api.Host;
const ScopeState = host_api.ScopeState;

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
    /// The key the glue asks for (`native.bind(name)`); from stage 1 this is `path` (section 4, "Paths").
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
    /// Zig-side teardown, run by `Host.destroy` in the order of section 8.
    host_deinit: ?*const fn (*Host) void = null,
};

pub const Flag = struct {
    /// With its `=`: "--net-connect=".
    prefix: []const u8,
    /// Appends what the flag means to the rule text; the body of today's `netFlag` (`main.zig:86-107`).
    apply: *const fn (alloc: std.mem.Allocator, rules: *std.ArrayList(u8), value: []const u8) anyerror!void,
};

pub const Known = struct { name: []const u8, extension: []const u8 };

/// Compile error unless: names unique; every `requires` name is in `all` and earlier; the entries with
/// `rust = true` are contiguous; namespace names unique across `all`; every module with `bindings != null`
/// sits below index `binding.max_rebind` (32) in `stdModules(all)` (a module above it silently loses its
/// natives in a snapshot, `init_loader.zig:101`).
pub fn checkOrder(comptime all: []const Extension) void { ... }

/// Core's std modules, then each extension's `std`, in order: one array.
pub fn stdModules(comptime all: []const Extension) [count(all)]module_api.Module { ... }

/// The extension that serves glue key `name`, or null when no compiled one does.
pub fn find(extensions: []const Extension, name: []const u8) ?struct { extension: *const Extension, namespace: *const Namespace } { ... }
```

`hooks` has only `host_deinit` in stage 0. `host_init` and `realm_release` on the Zig side are **not** added:
no Zig extension needs them yet (R listed them; nothing would call them).

### `src/ext/index.zig`

```zig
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
    .{ .name = "host", .extension = "host" },   .{ .name = "graph", .extension = "graph" },
    .{ .name = "context", .extension = "graph" }, .{ .name = "io", .extension = "io" },
    .{ .name = "net", .extension = "io" },      .{ .name = "fs", .extension = "fs" },
    .{ .name = "tls", .extension = "tls" },     .{ .name = "http", .extension = "http" },
    .{ .name = "dns", .extension = "dns" },     .{ .name = "isolate", .extension = "isolate" },
};
comptime {
    ext.checkOrder(&all);
}
```

A disabled extension's file is not imported, so it is not compiled.

### Each `src/ext/<name>/ext.zig`

| Extension | Descriptor (field values) |
| --- | --- |
| `host` | `namespaces = &.{.{ .name = "host", .build = buildHost }}`. `buildHost` is the `.host => …` arm of `bindCapability` (`host.zig:740-760`) moved verbatim; it returns the object with keys `env`, `threading`, `snapshot`. |
| `graph` | `std = graph std modules` (`src/api/std/graph.zig` `modules()`), `namespaces = &.{ .{ .name = "graph", .build = buildGraph }, .{ .name = "context", .build = buildGraph } }`, `hooks.host_deinit = deinitGraph`. `buildGraph` is the `.graph, .context` arm (`host.zig:766-812`) without the "install once" check, which becomes the generic rule of `bindNamespace` (a key already present on `native` is not set again). |
| `typescript` | `requires = &.{"graph"}`, `std = transformer/oxc` (`src/api/std/transformer/oxc.zig`). No namespace. |
| `runtime` | `rust = true`. No namespace, no std module: it exists so the Zig and Rust halves match by name and so `requires = runtime` can be written. |
| `channel` | `rust = true`, `requires = &.{"runtime"}`, `namespaces = &.{.{ .name = "channel", .bindable = false, .rust = "channel" }}`. |
| `io` | `rust = true`, `requires = &.{"runtime"}`, `std = net` (`src/api/std/net.zig`), `available = hasRuntime`, `namespaces = &.{ .{ .name = "io", .rust = "io" }, .{ .name = "net", .rust = "net" } }`, `flags = &.{ connectFlag, listenFlag }` (section 9). |
| `fs` | `rust = true`, `requires = &.{"runtime"}`, `std = fs, io` (`src/api/std/{fs,io}.zig`), `namespaces = &.{.{ .name = "fs", .build = buildFs, .rust = "fsAsync", .rust_available = hasAsyncFs }}`, `hooks.host_deinit = deinitFs`. `buildFs` is the `.fs` arm (`host.zig:761-765`). |
| `tls`, `http`, `dns` | `rust = true`, `requires = &.{"io"}`, `available = hasRuntime`, one namespace each with `.rust` = its name; `dns` has `std = dns/presets` (`src/api/std/dns.zig`). |
| `isolate` | `requires = &.{ "channel", "host" }`, `available = hasIsolates`, `namespaces = &.{.{ .name = "isolate", .build = buildIsolate }}`, `hooks.host_deinit = deinitIsolate`. `buildIsolate` is the `.isolate` arm (`host.zig:819-830`) without its `PermissionDenied` line (now `available`). |

`hasRuntime(h) = h.runtime != null`; `hasAsyncFs(h) = h.runtime != null and h.fs != null and h.fs.?.async`;
`hasIsolates(h) = h.isolates != null`. They live in the `ext.zig` of the extension that uses them.

Core's std modules are listed in `ext.zig` as `core_std = errors ++ errno ++ text ++ data ++ quansync ++ debug`
(the `modules()` of `src/api/std/{errors,errno,text,data,quansync,debug}.zig`), so `stdModules` is:
`core_std`, `graph` ×6, `transformer/oxc`, `net`, `fs`, `io`, `dns/presets` (17 in the default build; the four
with natives are core's and sit at indices 0 to 3, far below 32).

### Paths (stage 1 on; stage 0 only reserves the shape)

Unchanged from the previous version of this file and agreed with the API-shape work: from stage 1
`Namespace.name` becomes `path` (`"net.quic"`), groups `sys`, `io`, `net` live in `src/ext/groups.zig`, leaves
are unique and are the `Op` prefix (`quic.connect`), `known` becomes `{ extension, path, functions[] }` (task
E1b of [README.md](README.md)) and the native `api` builder (task L2) assembles groups, sub-tables and stubs from
it. Nothing of this is written in stage 0: do not add `path`, `groups.zig` or `functions`.

## 5. Rust: the split of `HostState`

Today `HostState` (`host.rs:113-157`) holds core, async and feature fields side by side, with `#[cfg(feature)]`
on the feature ones. Stage 0 splits it into a small core and one slot per extension. Core knows natives,
classes, slots and hooks; it knows nothing of loops or promises.

```rust
// origine_ext::host (step 5 writes it inside origine_api; step 10 moves it)
pub struct HostState {
    pub core: Core,
    slots: Vec<Option<Box<dyn Any>>>,   // one per EXTENSIONS entry, filled by `state_new`
}

pub struct Core {
    pub isolate: usize,
    pub classes: HashMap<TypeId, v8::Global<v8::FunctionTemplate>>,
}

impl HostState {
    pub fn ext<T: 'static>(&self, slot: &Slot) -> Result<&T, NativeError>;
    pub fn ext_mut<T: 'static>(&mut self, slot: &Slot) -> Result<&mut T, NativeError>;
    /// Two slots at once (`runtime` and the caller's): the borrow checker cannot see they are disjoint.
    pub fn ext2_mut<A: 'static, B: 'static>(&mut self, a: &Slot, b: &Slot) -> Result<(&mut A, &mut B), NativeError>;
}
/// An extension's slot index, set once when the registry is first walked.
pub struct Slot(OnceLock<usize>);
```

A missing slot or a wrong type is `NativeError::Errno(errno::UNEXPECTED)`: it only happens when the registry is
wrong. `Slot` indices are equal in every isolate of the process (the registry is a `static`).

### The `runtime` extension

```rust
// origine_ext_runtime (rust/crates/ext/runtime/); step 5 writes it as origine_api/src/runtime.rs
pub struct RuntimeState {
    ceiling: Ceiling,                                        // host.rs:114
    entries: BTreeMap<u32, RuntimeEntry>,                    // host.rs:118
    next: u32,
    pending: Slab<Pending>,
    timers: BTreeMap<(u32, u32), (u64, AbortHandle)>,
    clock_start: Instant,
    completions: CompletionQueue,
    wake: WakeRx,
    guests: Vec<&'static dyn RuntimeGuest>,                  // from the registry, in order
}

struct RuntimeEntry {
    lp: Rc<Loop>,
    rt: Option<Runtime>,
    owner: ScopeKey,
    state: RtState,
    /// What guests handed over at cancel, dropped once the loop is quiet (was `Vec<Rc<GrantRecord>>`).
    held: Vec<Box<dyn Any>>,
}

/// Implemented by an extension that makes things on a runtime (io, fs, http).
pub trait RuntimeGuest: Sync {
    /// Runtime `id` is being cancelled: close what was made on it; return what must live until its loop is quiet.
    fn canceled(&self, host: &mut HostState, id: u32) -> Vec<Box<dyn Any>> { Vec::new() }
    /// Runtime `id` is gone (its loop was destroyed).
    fn removed(&self, host: &mut HostState, id: u32) {}
    /// Tasks and in-flight ops of runtime `id` that only listen and must not keep the host alive.
    fn listening(&self, host: &HostState, id: u32) -> Listening { Listening::default() }
}
#[derive(Default)]
pub struct Listening { pub tasks: usize, pub ops: usize }
```

A guest crate declares `pub static GUEST: origine_ext_runtime::Guest = Guest(&IoGuest);` (`pub struct
Guest(pub &'static dyn RuntimeGuest);`) and names it in its `extension!` (`guest: GUEST`). The macro stores it
as `Extension::guest: Option<&'static (dyn Any + Sync)>`: core carries the field without knowing its type, and
`runtime`'s `state_new` collects `ext.guest?.downcast_ref::<Guest>()` of every registry entry into `guests`, in
registry order. Core stays free of async types.

What moves into `runtime`: `Pending`, `Completion`, `CompletionQueue`, `Task` (`host.rs:31-69`); from
`native.rs` the promise half: `Op`, `promise`, `finish`, `settle`, `Hook`, `Wrap` (`native.rs:169-374`); from
`host.rs` `create_runtime`, `open_runtime`, `start`, `start_timer`, `cancel_timer`, `timer_now`, `begin_close`,
`cancel_runtime`, `step_draining`, `tick_all`, `take_completions`, `live_items`, `any_ready`, `wait`,
`loop_of`, `spawn_detached`, `take_pending`, and `poll` / `turn` (`host.rs:571-603`).

### Async natives: `#[runtime::promise]` (owner decision, 2026-12-06)

`#[native]` stays the name of the attribute and becomes **sync only**: its `promise` option is deleted, and
the `#[method(promise)]` / `#[static_method(promise)]` options of `#[class]` too. An async native is written
with a second attribute, owned by `runtime`, placed **above** `#[native]` (Rust expands the outermost first):

```rust
use origine_ext_runtime as runtime;

#[runtime::promise]
#[native(path = "fsAsync.stat", side_effect = "none")]
fn fs_async_stat(scope: &mut v8::PinScope<'_, '_>, key: ScopeKey, fs: u32, path: String)
    -> Result<impl Future<Output = Result<Stat, NativeError>> + use<>, NativeError> { … }
```

| Item | Decided |
| --- | --- |
| Crate | No crate of its own (decided at step 13): `#[class]` expands `#[runtime::promise]` members itself and both attributes share `classify`/`Param`, so `promise` stays in `origine_api_macros`, re-exported as `origine_ext_runtime::promise`. Its expansion names `::origine_ext_runtime::{promise, rejecting, IntoOp}`. `origine_ext` does not depend on `origine_ext_runtime`. |
| Name | `promise`: what JS gets back. Not `async`, which is a keyword (`#[runtime::async]` does not parse). |
| Accepted functions | Exactly the shapes `#[native(promise)]` accepts today (`origine_api_macros/src/native.rs:270-275`): an `async fn`; a fn returning `impl Future<Output = Result<T, E>>`; a fn returning `Result<Op<…>, NativeError>` (an `Op` carries the runtime id, a hook or a wrap, `native.rs:179-215`). `T: IntoJs`, `E: Into<NativeError>`. |
| Expansion | 1 rename the user's fn to `<name>__future` (private, same signature). 2 emit a fn named `<name>` with the same parameters returning `Result<v8::Local<'s, v8::Promise>, NativeError>`, whose body calls `::origine_ext_runtime::promise(scope, <name>__future(args…))` (the body of today's `native::promise`, `native.rs:277-319`, which moves to `runtime`). 3 keep every other attribute (`#[native(...)]` included) on the emitted fn. |
| What `#[native]` sees | A sync fn whose result is a JS value (`v8::Local<Promise>` is `IntoJs`). It needs no async knowledge. Argument decoding (and a member's receiver check) still **rejects** the promise, as today: `#[runtime::promise]` adds the documented marker `rejects_decode` to the `#[native(...)]` below it (for a class member, `#[class]` sets it), and the macro then decodes inside `runtime::rejecting`, which returns an already-rejected promise for a decode error (impl/00 §1). |
| Class methods | `#[runtime::promise]` on the method inside the `#[class]` impl block, above `#[method]` / `#[static_method]`; same expansion. |
| Misuse | `#[runtime::promise]` below `#[native]`, or on a fn with no future: a `compile_error!` naming the rule. An `async fn` under `#[native]` alone: `#[native]`'s existing error, reworded to "add `#[runtime::promise]` above `#[native]`". |
| Dependency | A crate with async natives depends on `origine_ext_runtime` (it names the attribute); the compiler enforces it. |


Where every other field of today's `HostState` goes:

| Field (`host.rs`) | Goes to |
| --- | --- |
| `isolate`, `classes` | `Core` |
| `ceiling`, `runtimes`, `next_runtime`, `pending`, `timers`, `clock_start`, `completions`, `wake` | `RuntimeState` (slot of `runtime`) |
| `fs` (`FsConfig`), `grants`, `next_grant` | `FsState` (slot of `fs`) |
| `net`, `hubs`, `next_hub`, `closings`, `events`, `refill`, `idle`, `js_streams`, and per runtime the `conns` and `closers` of `RuntimeEntry` (as `BTreeMap<u32, (Conns, Closers)>`) | `IoState` (slot of `io`) |
| `http`, `h2_hubs`, `next_h2_hub` | `HttpState` (slot of `http`; rename today's `http::HttpState` to `http::Sessions` to free the name) |
| `chan_waits`, `identity`, `port_factory` | `ChannelState` (slot of `channel`) |

| Today (`impl HostState`) | Becomes |
| --- | --- |
| the runtime and promise functions listed above | methods of `RuntimeState`, or free functions of `origine_ext_runtime` taking `&mut HostState` where they call guests (`cancel_runtime`, `step_draining`, `live_items`, `drop_all` phase c) |
| `configure` | gone; `origine_api_configure` calls every `configure` hook (`runtime` reads the ceiling, `fs` the fs root, `io` the net rules) |
| `grant`, `prepare_grant`, `register_grant` | functions of `origine_ext_fs` over `ext2_mut::<RuntimeState, FsState>` |
| `conns_of`, `closers_of`, `idle_of` | functions of `origine_ext_io` over `ext_mut::<IoState>` |
| `drop_all` | section 8 |

## 6. The Rust descriptor

`origine_ext::ext` (step 1 writes it as `origine_api::ext`; step 10 moves it).

```rust
pub struct Extension {
    pub name: &'static str,
    /// `#[native]` functions and `#[class]` installers. The namespace is the first segment of `path`.
    pub natives: &'static [RawNative],
    pub hooks: Hooks,
    pub slot: &'static Slot,
    /// A `runtime` guest (`origine_ext_runtime::RuntimeGuest`), opaque to core. Read only by `runtime`.
    pub guest: Option<&'static (dyn Any + Sync)>,
}

#[derive(Clone, Copy)]
pub struct Hooks {
    /// Once per process, at the first attach, in registry order. No extension uses it in stage 0.
    pub process_init: Option<fn()>,
    /// The extension's per-host state, stored in its slot at attach.
    pub state_new: Option<fn() -> Box<dyn Any>>,
    /// Reads its part of the embedder's ceiling (`origine_api_cfg`), right after attach.
    pub configure: Option<fn(&mut HostState, &OriginCfg)>,
    /// `runtime` only: run ready work without blocking; returns how many promises or callbacks ran.
    pub tick: Option<fn(&mut v8::PinScope<'_, '_, ()>) -> usize>,
    /// `runtime` only: block until there is work, the wake fd fires, or `timeout` (None = forever).
    pub wait: Option<fn(&mut HostState, Option<Duration>)>,
    /// Delivers queued events to JS; returns how many promises or handlers ran.
    pub deliver: Option<fn(&mut v8::PinScope<'_, '_, ()>) -> usize>,
    /// Items that keep the host alive.
    pub work: Option<fn(&HostState) -> usize>,
    /// Whether something can be run or delivered now without waiting.
    pub ready: Option<fn(&HostState) -> bool>,
    /// A realm is gone. Wired in stage 0, implemented by no extension until stage 2.
    pub realm_release: Option<fn(&mut HostState, ScopeKey)>,
    /// Teardown phase 1: release every V8 `Global` and queued value it holds.
    pub state_drop: Option<fn(&mut HostState)>,
    /// Teardown phase 2: `runtime` cancels and drains every loop; the others clear what was kept for the drain.
    pub shutdown: Option<fn(&mut HostState)>,
}
impl Hooks { pub const NONE: Hooks = Hooks { process_init: None, /* … every field None */ }; }
```

Core's C entry points only walk hooks: `origine_api_poll` = `tick` hooks, then `deliver` hooks; if `block`
and nothing ran, the `wait` hook, then `tick` and `deliver` again; it returns the sum of `work`.
`origine_api_has_work` = sum of `work` > 0.

The hooks and guests each extension implements, and the code they are made from:

| Extension | Hook / guest | Body (today's code) |
| --- | --- | --- |
| `runtime` | `state_new`, `configure` | `RuntimeState` with the wake fd; `ceiling` from `cfg` (`lib.rs:149-153`) |
| | `tick` | `tick_all`; `closed = step_draining`; `completions = take_completions`; `finish` the closed; run the completions; the trailing "completions not empty" count (`host.rs:583-603` minus the deliveries) |
| | `wait`, `work`, `ready` | `wait` (`host.rs:410-440`); the runtime part of `live_items` (`host.rs:386-398`, subtracting each guest's `listening`) plus `completions.len()`; `any_ready` minus `events` |
| | `state_drop` | `pending.clear()`, `completions.clear()` |
| | `shutdown` | cancel every runtime (calling each guest's `canceled`), drain at most 2000 turns (`step_draining` + `wait` 5 ms, calling `removed`), `entries.clear()`, `pending.clear()` (`host.rs:541-558`) |
| `channel` | `state_new`, `deliver`, `work` | `ChannelState::default()`; `channel::service` (`host.rs:589`); `chan_waits.len()` (`host.rs:399`) |
| | `state_drop` | clear `chan_waits`, `port_factory`; `channel::release_owned(core.isolate)` (`host.rs:536-540`) |
| `io` | `state_new`, `configure` | `IoState::default()`; `net` from `cfg.net_rules` (the parse at `lib.rs:164-170`) |
| | `deliver`, `work`, `ready` | `sub::refill` then `sub::deliver_all` (`host.rs:590-591`); `events.len()` (`host.rs:399`); `!events.is_empty()` (`host.rs:404`) |
| | guest `listening` | `(idle.pumps, idle.recving)` of runtime `id` (`host.rs:390`) |
| | guest `canceled` | `sub::drop_hubs`, `js_streams.drop_runtime`, close its `conns`, `close_now` its `closers` (`host.rs:321-331`); returns nothing |
| | guest `removed` | `idle.remove(&id)`, drop its `conns`/`closers` entry (`host.rs:364`) |
| | `state_drop`, `shutdown` | clear `hubs`, `js_streams`, `closings`, `events` (`host.rs:527-535`); clear `hubs`, `idle` (`host.rs:556-557`) |
| `fs` | `state_new`, `configure` | `FsState::default()`; the `FsConfig` from `cfg.fs_root_fd`, `fs_write`, `fs_async` (`lib.rs:154-161`) |
| | guest `canceled` | remove the grants of runtime `id` from `grants` and return them boxed (`host.rs:334-341`) |
| | `shutdown` | clear `grants` (`host.rs:555`) |
| `http` | `state_new`, guest `canceled` | `HttpState::default()`; `h2_hubs.retain(|_, hub| hub.runtime() != id)` (`host.rs:333`) |
| | `state_drop` | clear `h2_hubs`, `http` (`host.rs:528,533`) |
| `tls`, `dns` | none | |

### `extension!`

A proc macro in `origine_api_macros` (new file `extension.rs`, exported from `lib.rs`):

```rust
origine_api::extension! {
    name: "io",
    natives: [io_create, io_runtime, Io, IoTimer, /* … */ #[cfg(feature = "tls")] TlsStreamUnshaped],
    hooks: { state_new: state_new, configure: configure, deliver: deliver, work: work, ready: ready,
             state_drop: state_drop, shutdown: shutdown },
    guest: GUEST,
}
```

- Each `natives` entry is an identifier or a path; attributes on it (`#[cfg]`) are kept on the array element.
  The last segment is mangled: starts lower case → `NATIVE_<UPPER>` (`name.to_string().to_uppercase()`, as
  `native.rs:284`); starts upper case → `CLASS_<UPPER_SNAKE>` (`upper_snake`, as `class.rs:249`).
- Output: `pub static SLOT: Slot = Slot::new();` and
  `pub static EXTENSION: <krate>::ext::Extension = Extension { name, natives: &[…], hooks: Hooks { …, ..Hooks::NONE }, slot: &SLOT, guest: Some(&GUEST) /* or None */ };`
  where `<krate>` is `::origine_api` until step 10 and `::origine_ext` after it.
- `hooks` keys are the field names of `Hooks`; an unknown key is a compile error.

### Unlisted natives are a compile error

`#[native]` and `#[class]` emit their constant as `pub(crate) const`, today with a `call_site` span
(`format_ident!`, `native.rs:285`, `class.rs:249`). Change both to:

```rust
let table = syn::Ident::new(&format!("NATIVE_{}", name.to_string().to_uppercase()), name.span());   // native.rs
let table = syn::Ident::new(&format!("CLASS_{}", upper_snake(&type_ident.to_string())), type_ident.span()); // class.rs
// and in the emitted item:
#[deny(dead_code)]
pub(crate) const #table: …
```

The ident then carries the span of the user's own `fn` / `impl`, so rustc does not treat the constant as
macro-generated and reports it when nothing references it. A constant that no `extension!` lists is unused
and the crate does not compile. Whether rustc reports it can only be settled by a build: step 1 checks it
first (section 10). If it does not fire, the fallback is fixed: `rust/scripts/check-natives.py` gains the
rule "every `#[native]` fn and `#[class]` impl in `rust/crates/{origine_ext,ext/*}/src` is named in its crate's
`extension!`", which `just check-contracts` runs; say so in the step's commit message.

### The registry and the C entry points

```rust
// rust/src/extensions.rs (step 12; until then the same list is in origine_api/src/registry.rs)
pub static EXTENSIONS: &[&Extension] = &[
    &origine_ext_runtime::EXTENSION,
    &origine_ext_channel::EXTENSION,
    &origine_ext_io::EXTENSION,
    &origine_ext_fs::EXTENSION,
    #[cfg(feature = "tls")] &origine_ext_tls::EXTENSION,
    #[cfg(feature = "http")] &origine_ext_http::EXTENSION,
    #[cfg(feature = "dns")] &origine_ext_dns::EXTENSION,
];
```

`origine_ext` cannot name the extension crates, so it receives the list once: the root's
`origine_api_attach_isolate` calls `origine_ext::registry::install(EXTENSIONS)` (a `OnceLock<&'static
[&'static Extension]>`; the first call sets each `Slot` to its index and runs `process_init` in order).

`rust/src/api.rs` holds every host-level C entry point, unchanged in name and signature (`origine_api.h`):
`origine_api_attach_isolate`, `_detach_isolate`, `_configure`, `_net_rules_check`, `_poll`, `_has_work`,
`_pollable`, `_wake`, `_natives_count`, `_natives_get`, and adds:

| New C function | Does |
| --- | --- |
| `size_t origine_api_ext_count(void)`; `int origine_api_ext_get(size_t index, origine_api_ext *out)`, `typedef struct { const char *name; size_t first_native; size_t native_count; } origine_api_ext;` | lets Zig match each Zig descriptor with `rust = true` to a Rust one by name; checked in `Host.create` under `std.debug.runtime_safety` and by one managed test |
| `void origine_api_realm_release(void *isolate, size_t scope_key)` | runs every `realm_release` hook in reverse registry order; no-op when nothing is attached. Called from `Host.release` (`host.zig:556`) with `@intFromPtr(state)` (the `ScopeKey` value of `native.rs:153-163`) |

`origine_api_natives_count/get` index the flattened natives of `EXTENSIONS`, built once into a
`OnceLock<Vec<RawNative>>` (`RawNative` is `Copy`) next to today's `c_paths` (`registry.rs:183-187`).

## 7. Crates and what each is made from

Source paths are under `rust/crates/origine_api/src/`.

| Crate | Path | Made from | Depends on |
| --- | --- | --- | --- |
| `origine_ext` | `rust/crates/origine_ext/` | `native.rs` without its promise half, `class.rs`, `gc.rs`, `decode.rs`, `encode.rs`, `sys.rs` (minus the wait), `abi_gen.rs`, `ext.rs` (new), `registry.rs` (the flattening and `install`, not the list); `host.rs`: `HostState`, `Core`, `Slot`; `include/origine_api.h` | `origine_api_core`, `origine_api_macros`, `v8` |
| `origine_ext_runtime` | `rust/crates/ext/runtime/` | `runtime.rs` (step 5): `RuntimeState`, `RuntimeGuest`, the promise half of `native.rs`, the runtime part of `host.rs`, `sys::wait_readable` and the wake channel; `pinned.rs` with `ReadInto`, `AllocRead` from `fs.rs:367-420` (it builds on `origine_io`'s buffer types, which `origine_ext` must not know); re-exports `promise` | `origine_ext`, `origine_io`, `origine_api_core` |
| `origine_ext_channel` | `rust/crates/ext/channel/` | `channel.rs`, `message.rs` (with `origine_api_channel_close`, `origine_api_stash_discard`) | `origine_ext`, `origine_ext_runtime` |
| `origine_ext_io` | `rust/crates/ext/io/` | `io.rs`, `conn.rs`, `sub.rs`, `net.rs`, `stream.rs`, `udp.rs`, `sockstream.rs`; `IoState` and its hooks; the three TLS stream classes from `tls.rs:364-551` under `#[cfg(feature = "tls")]` (E4) | `origine_ext`, `origine_ext_runtime`, `origine_io`; feature `tls`: `origine_tls`, `origine_transport` |
| `origine_ext_fs` | `rust/crates/ext/fs/` | `fs.rs`, `FsConfig`, `GrantRecord`, `grant`, `prepare_grant`, `register_grant` (`host.rs:71-81,444-490`), `FsState` and its hooks | `origine_ext`, `origine_ext_runtime`, `origine_api_fs`, `origine_io` |
| `origine_ext_tls` | `rust/crates/ext/tls/` | `tls.rs` without the three stream classes | `origine_ext`, `origine_ext_io` (feature `tls`), `origine_tls`, `origine_transport` |
| `origine_ext_http` | `rust/crates/ext/http/` | `http.rs`, `h2.rs`, `fields.rs`, `HttpState` and its hooks | `origine_ext`, `origine_ext_io`, `origine_h2`, `origine_transport` |
| `origine_ext_dns` | `rust/crates/ext/dns/` | `dns.rs` | `origine_ext`, `origine_ext_io`, `origine_dns`, `origine_transport`; feature `tls`: `origine_ext_tls` (E5) |
| `origine_native` (root) | `rust/` | `src/lib.rs`, `src/extensions.rs`, `src/api.rs` (`lib.rs` of `origine_api` minus the re-exports) | all of the above, `origine_alloc`, `origine_repl`, optional `origine_oxc` |

Dependency graph: `origine_ext` → `runtime` → { `channel`, `io`, `fs` }; `io` → { `tls`, `http`, `dns` }. Once `io`
builds, `tls`, `http` and `dns` compile in parallel; `channel` and `fs` compile in parallel with `io`. A sync-only
extension (none among the Rust ones today) would depend on `origine_ext` alone.

Per crate:

```toml
# rust/crates/ext/<name>/Cargo.toml
[package]
name = "origine_ext_<name>"
version = "0.1.0"
edition.workspace = true
publish = false
[dependencies]       # as the table above, each `.workspace = true`
[features]           # io: tls = ["dep:origine_tls", "dep:origine_transport"]; dns: tls = ["dep:origine_ext_tls"]
[lints]
workspace = true
```

```python
# rust/crates/ext/<name>/BUILD.bazel, modelled on rust/crates/origine_api/BUILD.bazel
rust_library(
    name = "<name>",                       # label //rust/crates/ext/<name>, crate name set below
    crate_name = "origine_ext_<name>",
    lint_config = "//rust:lints",
    srcs = glob(["src/**/*.rs"]),
    crate_root = "src/lib.rs",
    rustc_flags = rust_opt("origine_ext_<name>"),
    deps = [...] + registry_deps("origine_ext_<name>"),   # as the table above
    proc_macro_deps = ["//rust/crates/origine_api_macros"],
    visibility = ["//visibility:public"],
)
filegroup(name = "rust_sources", srcs = glob(["src/**/*.rs"]), visibility = ["//build/bazel/contracts:__pkg__"])
rust_test(name = "<name>_test", lint_config = "//rust:lints", crate = ":<name>", tags = ["manual"])  # lint-only, never run (links V8)
```

`origine_ext_io` and `origine_ext_dns` pass `crate_features = if_ext("tls", ["tls"])` and add the optional deps
with `if_ext("tls", [...])`.

Workspace and build files (the step that changes each is in section 10):

| File | Change |
| --- | --- |
| `rust/Cargo.toml:5` | `members = ["crates/*", "crates/ext/*"]`, `exclude = ["crates/ext"]` (the glob takes `crates/ext` itself otherwise) |
| `rust/Cargo.toml:17-39` | a `[workspace.dependencies]` line per new crate; `origine_api` removed in step 15 |
| `rust/Cargo.toml:65-80` | `[dependencies]`: the extension crates (`origine_ext_tls`, `_http`, `_dns` optional); `[features]`: `tls = ["dep:origine_ext_tls", "origine_ext_io/tls", "origine_ext_dns?/tls"]`, `http = ["dep:origine_ext_http"]`, `dns = ["dep:origine_ext_dns"]`, `typescript` unchanged, `quic` deleted, `default = ["typescript", "http", "tls", "dns"]` |
| `rust/Cargo.toml:99-100` | `[profile.release.package.<crate>] opt-level = 3` for `origine_ext` and every `origine_ext_*` (they replace `origine_api`) |
| `rust/src/lib.rs` | `pub use` of `origine_ext` and each extension crate (their `#[no_mangle]` items must reach the archive), `mod extensions; mod api;` |
| `build/bazel/opt.bzl:29-45` `RUST_CRATES` | an entry `"0"` per new crate where `origine_api` has one; `origine_api` removed in step 15 |
| `build/bazel/rust_dependencies.bzl` | regenerated by `just bazel-sync-rust-deps` after any `Cargo.toml` change |
| `justfile:67` (`check-rust`) | `//rust/crates/origine_api:api_test` becomes the lint-only targets of the new crates |
| `build/bazel/contracts/BUILD.bazel:27,42,108,125,145`, `rust/scripts/check-natives.py:22`, `docs/contracts.md` B and C | the new source paths; the header moves to `rust/crates/origine_ext/include/origine_api.h` (name unchanged) |

## 8. Lifecycle in stage 0

```
process   process_init      at the first attach, registry order (no extension has one yet)
snapshot  std collection    Host.modules = stdModules of Config.extensions (allocated in Host.create)
host      Host.create       ext-name check (safe builds); the Rust side is not attached yet
realm     Host.install      unchanged, except that `native.bind` is bindNamespace
run       origine_api_poll  `tick` hooks (runtime), `deliver` hooks, `wait` hook when idle; live: sum of `work`
realm     Host.release      origine_api_realm_release (no Rust hook implemented yet)
host      Host.destroy      below
```

`turn` (`host.rs:583-603`) becomes `runtime`'s `tick` hook followed by the `deliver` hooks in registry order
(`channel::service`, then `sub::refill` + `sub::deliver_all`). One difference from today, harmless: the closed
promises and completions are settled before the deliveries instead of after them; both only queue microtasks,
which the caller pumps after `origine_api_poll` returns.

`drop_all` (`host.rs:526-559`), the body of `origine_api_detach_isolate`:

```
a  `state_drop` hooks in reverse registry order: dns, http, tls, fs, io, channel, runtime
   (runtime last: its pending promises and completions are cleared after the others dropped their values)
b  core: classes.clear()
c  `runtime`'s `shutdown`: cancel every loop (each guest's `canceled`), drain at most 2000 turns
   (`step_draining` + `wait` 5 ms, each guest's `removed`), clear the entries, `pending.clear()`
d  every other `shutdown` hook in reverse registry order: fs (grants), io (hubs, idle)
```

Phases a and b release every `Global` and clear `pending` / `completions` **before** the loops are cancelled (c),
as today; d runs after the drain, as today's last lines do (`host.rs:554-558`). Do not merge them. Today's order inside a (`hubs`, `h2_hubs`, `js_streams`, `closings`, `http`,
`events`, then `chan_waits`, `port_factory`, `release_owned`) only drops values; the reversed registry order is
equivalent.

`Host.destroy` (`host.zig:311-374`) keeps its order, with the Rust call and three hooks:

```
1  isolate.host_deinit   children: terminate, join, destroy; snapshots released     (host.zig:313-320)
2  origine_api_detach_isolate (when attached)                                       (host.zig:321)
3  fs.host_deinit        grants, async grants, async requests                       (host.zig:321-331)
4  core                  scope states, imports, preloads                            (host.zig:332-345)
5  graph.host_deinit     contexts, orphans, handlers, caches, graphs, code caches   (host.zig:346-370)
6  core                  glue_unbound, free the Host                               (host.zig:371-372)
```

The snapshots (`host.zig:319-320`) belong to `host` until stage 7 but are released by `isolate`'s hook, so the
order stays exactly today's. Write that as a comment in `src/ext/isolate/ext.zig`.

## 9. The manifest and the build

`build/extensions.bzl` (new) replaces `FEATURES` and `if_feature` of `build/bazel/features.bzl:8-29,48-55`
(`COMPRESSION` stays there):

```python
"""The optional extensions compiled into origine. A set: the order is the tree's (src/ext/index.zig,
rust/src/extensions.rs). Keep it a plain literal: build.py reads it."""

EXTENSIONS = ["typescript", "tls", "http", "dns"]   # the default build

KNOWN = {
    "typescript": {"doc": "oxc TypeScript/JSX transformer (api.transform, REPL type erasure)", "requires": [], "cargo": ["typescript"], "native_deps": []},
    "tls": {"doc": "TLS (api.tls; rustls on AWS-LC)", "requires": [], "cargo": ["tls"], "native_deps": ["//lib/aws-lc:aws_lc_crypto"]},
    "http": {"doc": "HTTP/2 client and server (api.http; links nghttp2)", "requires": [], "cargo": ["http"], "native_deps": ["@origine_nghttp2//:nghttp2"]},
    "dns": {"doc": "DNS resolver (api.dns)", "requires": [], "cargo": ["dns"], "native_deps": []},
}

def if_ext(name, value):
    """`value` when `--//build/bazel/settings:<name>` is true, else `[]` (a select)."""
    if name not in KNOWN:
        fail("unknown extension: " + name)
    return select({"//build/bazel/settings:{}_on".format(name): value, "//conditions:default": []})
```

`requires` lists only **optional** extensions (mandatory ones are always on), so it is empty for all four today;
the multi-valued check is ready for `quic` (`["tls"]`) in stage 4.

| Consumer | Change |
| --- | --- |
| `build/bazel/settings/BUILD.bazel:17-23` | the comprehension iterates `KNOWN`, `build_setting_default = feature in EXTENSIONS`; flag names unchanged. `networking_on` (`:26-29`) stays until step 14 removes its last user |
| `src/BUILD.bazel:77-86` | `settings` from `KNOWN`; `implies = {name: info["requires"] for name, info in KNOWN.items() if info["requires"]}` (a list) |
| `build/bazel/zig_options.bzl:34-36,46` | `implies` becomes `attr.string_list_dict()`; the loop fails with `"{label}: `{option}` requires `{required}`"` for each missing one |
| `src/BUILD.bazel:155-163` | `_NATIVE_DEPS` ends with `[dep for n in KNOWN for dep in if_ext(n, KNOWN[n]["native_deps"])]`, replacing the two hand-written `if_feature` terms |
| `rust/BUILD.bazel:29-31` | `crate_features = [f for n in KNOWN for f in if_ext(n, KNOWN[n]["cargo"])]` (drops `quic`) |
| `rust/crates/origine_api/BUILD.bazel` | `if_feature` → `if_ext` (until step 15 deletes the file) |
| `build/bazel/model.py:56-58` | `load_literal(ROOT / "build/extensions.bzl", "KNOWN")` and `"EXTENSIONS"`; the default feature profile is `frozenset(EXTENSIONS)`; `-F` and `+name` keep their meaning |
| `build.zig:35-60` | one constant `const optional = [_]struct { name: []const u8, doc: []const u8, requires: []const []const u8 }{ … }` (the four of `KNOWN`); a loop makes the `-D<name>` options, the `config.addOption` lines, the cargo feature string and the requires check. `quic` removed, with `build.zig:81` (`.ssl = quic` → `false`) and `:133-135` (the libssl install). `build.zig` is retired at the Bazel cutover; no mirror file |
| `check-contracts` | a new check (in `rust/scripts/check-natives.py`, which already reads the repo): the names of `build.zig`'s `optional` equal `KNOWN`'s; the root Cargo `[features]` minus `default` equal the union of `KNOWN[*].cargo`; every `KNOWN` name has a descriptor in `src/ext/index.zig` |
| `docs/BUILD.md` | the feature list and the `quic` flag |

The `quic` flag is deleted everywhere: `features.bzl:25-28`, `build.zig:39-46,59,81,133-135`,
`rust/Cargo.toml:72,80`, `rust/BUILD.bazel:29-31`. It gates no Rust code (R decision 6) and returns in stage 4.

Shell flags (`main.zig:67-107`): `netFlag` becomes

```zig
fn extensionFlag(alloc: std.mem.Allocator, rules: *std.ArrayList(u8), arg: []const u8) !bool {
    inline for (index.all) |extension| for (extension.flags) |flag| {
        if (std.mem.startsWith(u8, arg, flag.prefix)) {
            try flag.apply(alloc, rules, arg[flag.prefix.len..]);
            return true;
        }
    };
    return false;
}
```

and `io` declares `--net-connect=` and `--net-listen=`, whose `apply` is the body of `netFlag` for one kind.

## 10. Steps

Each step: goal, files, what to write, the narrow check, what it deletes. "Inside `origine_api`" means the
crate still compiles as one; crates are split from step 10 on.

### Step 1. Rust descriptor inside `origine_api`

- **First**: change the constant idents of `#[native]` / `#[class]` to the user's span and add
  `#[deny(dead_code)]` (section 6). Add a probe `#[native(path = "io.zzProbe", side_effect = "none")] fn
  zz_probe() {}` to `io.rs`, do not list it, `bazel build //rust/crates/origine_api`. It must fail with
  `dead_code` on `NATIVE_ZZ_PROBE`. Remove the probe. If it does not fail, apply the fallback of section 6 in
  this step instead of the lint, and say so in the commit.
- Create `origine_api/src/ext.rs` (`Extension` with `guest: None` everywhere for now, `Hooks` with `NONE`, `Slot`) as in section 6,
  with `pub mod ext;` in `lib.rs`.
- Create `origine_api_macros/src/extension.rs` and export `extension!` from `origine_api_macros/src/lib.rs`
  (a function-like proc macro); re-export it as `origine_api::extension`.
- Write one `extension!` per extension, all hooks empty (`hooks: {}`), in the file named here, listing the
  natives of the files named here (`runtime` gets an empty one, in a new `runtime.rs`, so the registry already has
  its entry):
  `channel` in `channel.rs` (natives of `channel.rs`); `io` in `io.rs` (of `io.rs`, `net.rs`, `stream.rs`,
  `udp.rs`, `sub.rs`, `sockstream.rs`, and the three TLS stream classes of `tls.rs` under
  `#[cfg(feature = "tls")]`); `fs` in `fs.rs`; `tls` in `tls.rs` (the rest of `tls.rs`); `http` in `http.rs`
  (of `http.rs`, `h2.rs`, `fields.rs`); `dns` in `dns.rs`. Take the entries from `NATIVES` (`registry.rs:27-182`).
- `registry.rs`: replace `NATIVES` with `EXTENSIONS` (section 6 order, `crate::<module>::EXTENSION`), the
  flattened `natives()` and the `install` function; `origine_api_natives_count/get` read `natives()`. Delete
  the test `every_native_fn_is_registered_once` (`registry.rs:265-298`); keep the other two tests, reading
  `natives()`.
- **Check**: `bazel build //rust/crates/origine_api`; then the gate. The set of registered paths must not
  change: `just check-contracts` runs `rust/scripts/check-natives.py`, which compares the registered natives
  with the glue's `native.<ns>.<name>` uses in both directions.
- **Deletes**: the hand list `NATIVES`, the scanning test.

### Step 2. Zig descriptor and index, over the code where it is

- Create `src/ext/ext.zig` (section 4) and `src/ext/index.zig`.
- Create each `src/ext/<name>/ext.zig` with the field values of section 4. The `build` functions are new
  functions in those files that call into `src/api/*.zig` exactly as the `switch` arms of `bindCapability` do
  (copy the arm bodies; the `switch` stays in place until step 6 and is not yet replaced).
- `src/BUILD.bazel:128`: add `"ext/**/*.zig"` to the `managed` globs and `src/BUILD.bazel:244` (`gen_contracts`)
  if `src/api` now imports `src/ext`.
- Nothing calls the new code yet, so force its compilation: `comptime { _ = @import("../ext/index.zig"); }` in
  `src/api/host.zig`.
- **Check**: `bazel build //src:managed`.

### Step 3. `Host.modules` from the descriptors

- `host.zig`: `Config.modules` (`:152`) is replaced by `extensions: []const ext.Extension = &index.all`;
  `Host.create` (`:303-306`) allocates `modules` = core std ++ each extension's `std`, in order, and
  `destroy` frees it. Keep the field name `Host.modules` (read by `snapshot.zig:96`, `init_loader.zig:55,94`,
  `init_cache.zig:136`).
- `init_loader.zig:7,17-18`: `pub const std_modules = ext.stdModules(&index.all);` (same public name, so
  test code that reads it compiles unchanged).
- Delete `src/api/std/modules.zig`; each `src/api/std/<x>.zig` keeps its `modules()`, now referenced from a
  descriptor's `std` or from `ext.core_std`.
- Tests that passed modules (`src/tests/managed/api.zig:19,28,39,55,2724,2754,3004,3016,3032`,
  `native_snapshot.zig:32,73`): the fixture parameter `modules: []const Module` becomes
  `extensions: []const ext.Extension`; callers that passed `&m.Api.std_modules` pass `&m.Api.extensions`
  (export `index.all` as `extensions` in `src/api.zig:36`); callers that appended a test module pass
  `&(m.Api.extensions_array ++ [_]ext.Extension{.{ .name = "test", .std = &.{counter_module} }})`.
- Snapshot key (`init_cache.zig:136-141`): also hash each extension name followed by `0`.
- **Check**: `bazel test //src:managed_test`. The std module order changes once (core, then extensions in
  order); a snapshot cached by the previous build is simply not found (the key changes).
- **Deletes**: `src/api/std/modules.zig`, `Config.modules`.

### Step 4. `needs` → `Namespace.rust_available` / `available`

- Macros: remove the `needs` option (`origine_api_macros/src/native.rs:41-48`, its use in the option parser and
  the emitted `needs:` field at `:305`; `class.rs:19,24,29,251,277`; the docs at `lib.rs:7-26`).
- `origine_api/src/native.rs:26-49`: delete `enum Needs` and the field `RawNative::needs`.
- Every `needs = "…"` attribute: delete it (`rg -n 'needs = ' rust/crates/origine_api/src` lists them).
- C ABI: remove `needs` from `origine_api_native` and the `ORIGINE_API_NEEDS_*` enum in
  `include/origine_api.h` and `src/api/api_abi.zig`; `registry.rs` stops writing it; `just gen-contracts`
  regenerates `abi_gen.rs` and `src/api/api_abi_check.c`.
- `host.zig:402-436` `installRustNatives`: delete `has_runtime`, `has_async_fs` and the `needs` switch; the
  caller decides (it already does: `host.zig:843-850`).
- `docs/contracts.md` surface B: drop `needs`.
- **Check**: `just check-contracts`, `bazel test //src:managed_test`. A host without `Config.runtime` still has
  no `io` / `net` / `tls` / `http` / `dns` (the managed capability tests cover it).
- **Deletes**: `Needs`, `ORIGINE_API_NEEDS_*`.

### Step 5. `HostState` split, the `runtime` module, hooks, `realm_release` (inside `origine_api`)

Biggest step; do it as three commits in this order, each passing the gate.

**5a. `runtime.rs`.** Move into `origine_api/src/runtime.rs` (the future `origine_ext_runtime`):
- from `host.rs`: `Pending`, `Completion`, `CompletionQueue`, `Task`, `RtState`, `RuntimeEntry`, and the
  functions listed in section 5 ("What moves into `runtime`"), as methods of a new `RuntimeState` that holds
  the fields listed there; `HostState` keeps a `pub(crate) runtime: RuntimeState` field for now;
- from `native.rs`: the promise half (`Hook`, `Wrap`, `Op`, `promise`, `copy_into`'s caller stays, `settle`,
  `finish`; `native.rs:169-374`); `native.rs` keeps `RawNative`, `SideEffect`, `error_value`, `run_sync`,
  `host_mut`, `host_ref`, `ScopeKey`, `scope_key`;
- from `sys.rs`: `wait_readable` and the wake channel (`WakeRx`), which only the runtime uses.
- Macros: add the attribute `promise` to `origine_api_macros` (new file `promise.rs`, section 5 "Async
  natives"), re-exported as `origine_api::runtime::promise`; delete the `promise` option of `#[native]` and of
  `#[class]` members (`native.rs` option parsing and `call_body`'s promise branch, `class.rs` member options).
- Every `#[native(..., promise)]` becomes `#[runtime::promise]` above `#[native(...)]` (`rg -n 'promise\)' rust/crates/origine_api/src`
  lists them); every `#[method(promise)]` / `#[static_method(promise)]` likewise.
- Every `crate::host::{Pending, Completion, …}` and `crate::native::{Op, promise, finish}` import is repointed.
- **Check**: `bazel build //rust/crates/origine_api`, `bazel test //src:managed_test`. Pure move, no behaviour.

**5b. Slots and hooks.**
- Write `HostState { core, slots }`, `Core`, `Slot`, `ext`, `ext_mut`, `ext2_mut` (section 5) in `host.rs`;
  `RuntimeState` moves into the `runtime` slot; the other fields go to `IoState`, `FsState`, `HttpState`,
  `ChannelState` in `io.rs`, `fs.rs`, `http.rs`, `channel.rs` (section 5 table).
- Write `RuntimeGuest`, `Guest`, `Listening` in `runtime.rs`; `IoGuest`, `FsGuest`, `HttpGuest` in `io.rs`,
  `fs.rs`, `http.rs`, with `pub static GUEST`; list them as `guest:` in their `extension!`.
- Implement the hooks of section 6 and list them in each `extension!`.
- `poll` becomes core's walk over `tick`, `deliver`, `wait`, `work` (section 6); `turn`'s body becomes
  `runtime`'s `tick`; `drop_all` follows section 8. `RuntimeEntry.held` becomes `Vec<Box<dyn Any>>`;
  `GrantRecord` moves to `fs.rs`.
- `lib.rs:145-177` `origine_api_configure` calls each `configure` hook with `cfg` (the ceiling part,
  `lib.rs:149-153`, is `runtime`'s). Delete `HostState::configure`.
- Every `host.<field>` of a moved field is rewritten through `ext_mut` / `ext2_mut`;
  `rg -n 'host\.(hubs|next_hub|closings|events|refill|idle|js_streams|http|h2_hubs|next_h2_hub|chan_waits|identity|port_factory|grants|net|fs|pending|runtimes|timers|completions)\b' rust/crates/origine_api/src`
  finds nothing afterwards.
- **Check**: `bazel build //rust/crates/origine_api`, then `bazel test //src:managed_test` (its net, http,
  channel, fs and disposal tests exercise these paths). `rg -n 'cfg\(feature' rust/crates/origine_api/src/host.rs`
  finds nothing.

**5c. C entry points.**
- Add `origine_api_realm_release` and `origine_api_ext_count/get` (section 6) to `lib.rs`, the header and
  `api_abi.zig`; `just gen-contracts`.
- `host.zig:556` `release`: after the Zig work, `if (self.rust_isolate) |isolate| origine_api_realm_release(isolate.handle, @intFromPtr(state))` for each state it released.
- `Host.create`: under `std.debug.runtime_safety`, check that the names of `index.all` entries with `rust = true`
  equal the names `origine_api_ext_get` reports, in order; `error.BadNativeRegistry` otherwise.
- **Check**: `just check-contracts`, `bazel test //src:managed_test`.
- **Deletes**: every `#[cfg(feature)]` of `host.rs`, `HostState::configure`.

### Step 6. Generic bind and teardown, shell flags

- `host.zig:734-856` `bindCapability` → `bindNamespace(state: *ScopeState, call: *binding.Call, name: []const u8, native: v8.Object) !v8.Value`:
  1. `name` not in `index.known` → `error.InvalidInput`.
  2. `ext.find(host.extensions, name)` null (not compiled), or the extension's `available` false →
     `error.PermissionDenied`. (`channel`, the one `bindable = false` namespace, is not in `known`, so step 1
     already answers `InvalidInput` for it, as today.)
  3. If `build != null`: `const part = try ns.build(env, call, state);` then for each own key of `part`, if
     `native` has no such key, `binding.set(env, native, key, value)`.
  4. If `rust != null` and (`rust_available` null or true): `host.ensureRust(env)` then
     `host.installRustNatives(env, native, state, ns.rust.?)`.
  5. Return `undefined`.
- `attachChannels` (`host.zig:448-452`) installs `"channel"` exactly as today (it does not go through
  `bindNamespace`).
- `Host.destroy` (`host.zig:311-374`): section 8, calling `isolate`, `fs`, `graph` `host_deinit` (the moved
  bodies) in that order around the core parts.
- `main.zig:67-107`: section 9 (`extensionFlag`); `io`'s two flags.
- Delete the arms that moved, `tls_enabled`, `http_enabled`, `dns_enabled` (`host.zig:60-65`).
- **Check**: `bazel test //src:managed_test`; `rg -n 'switch \(module\)' src/api/host.zig` finds nothing;
  `bazel-bin/src/origine --net-connect=127.0.0.1@80 examples/...` starts as before (any example that uses the network).
- **Deletes**: `bindCapability`'s `switch`, `netFlag`, the three `*_enabled` constants.

### Step 7. Manifest, Bazel side; the `quic` flag

- Create `build/extensions.bzl` (section 9). Edit `features.bzl` (keep `COMPRESSION`; remove `FEATURES`,
  `if_feature` keeps only the `COMPRESSION` and `networking` names), `settings/BUILD.bazel`,
  `src/BUILD.bazel`, `zig_options.bzl`, `rust/BUILD.bazel`, `origine_api/BUILD.bazel`, `model.py`, `docs/BUILD.md`.
- **Check**: `just show` lists `typescript`, `tls`, `http`, `dns` (no `quic`);
  `bazel build //src:origine --//build/bazel/settings:tls=false --//build/bazel/settings:http=false --//build/bazel/settings:dns=false`
  links.
- **Deletes**: `FEATURES`, the `quic` flag.

### Step 8. `build.zig` table and the manifest checks

- `build.zig:35-60`: section 9's `optional` table and loop; `quic` removed (`:81`, `:133-135`).
- `rust/scripts/check-natives.py`: the three name checks of section 9 (`check-contracts`).
- **Check**: `zig build test-io -Dtypescript=false` (what `check-contracts` builds with `build.zig`), then
  `just check-contracts`.
- **Deletes**: the per-feature lines of `build.zig`.

### Step 9. Zig sources into their extension directories

One extension per commit, pure moves (`git mv`), then the imports fixed:

| From | To |
| --- | --- |
| `src/api/{env,threading}.zig` | `src/ext/host/` |
| `src/api/{graph,context}.zig`, `src/api/std/graph.zig`, `src/js/std/graph*` | `src/ext/graph/` (`std/` subdir for the JS) |
| `src/api/std/transformer/`, `src/js/std/transformer/` | `src/ext/typescript/` |
| `src/api/{isolate,thread_isolate}.zig` | `src/ext/isolate/` |
| `src/api/fs.zig`, `src/api/std/{fs,io}.zig`, `src/js/std/{fs,io}.js` | `src/ext/fs/` |
| `src/api/std/net.zig`, `src/js/std/net.js` | `src/ext/io/` |
| `src/api/std/dns.zig`, `src/js/std/dns/` | `src/ext/dns/` |

`src/api/snapshot.zig` stays: its natives are under `host` today (`host.zig:751-759`) and stage 7 moves them.

- `src/BUILD.bazel:128-129`: add `"ext/**/*.js"` to `extra_srcs`; `build.zig` module roots, if a module named
  one of these files.
- **Check** per commit: `bazel build //src:managed`; at the end `bazel test //src:managed_test`.

### Step 10. Support crate

- `git mv` into `rust/crates/origine_ext/src/`: `native.rs`, `class.rs`, `gc.rs`, `decode.rs`, `encode.rs`,
  `pinned.rs`, `sys.rs`, `abi_gen.rs`, `ext.rs`, `host.rs` (only `HostState`, `Core`, `Slot` are left in it after
  step 5) and `registry.rs` (flattening and `install` to `origine_ext/src/registry.rs`, the `EXTENSIONS`
  list stays); move `include/`. `origine_ext/src/lib.rs` has `extern crate self as origine_ext;` (as
  `origine_api/src/lib.rs:17` does).
- Macros (`native.rs:216-316`, `class.rs:205-278`, `derive.rs:64-101`, `extension.rs`): emit `::origine_ext::…`,
  except the `promise` attribute's expansion, which names `::origine_api::runtime::promise` until step 13.
- `origine_api` depends on `origine_ext` and `pub use origine_ext::*;` so its own modules compile unchanged.
- Cargo, Bazel, `opt.bzl`, `rust_dependencies.bzl` (section 7).
- **Check**: `bazel build //rust/crates/origine_api //rust/crates/origine_ext`.
- **Deletes**: nothing; `origine_api` still holds every feature.

### Step 11. Cut E3 and E4 inside `origine_api`

- E3: `ReadInto`, `AllocRead` (`fs.rs:367-420`) move to `pinned` (in `origine_ext` at step 11; `pinned.rs` goes to `origine_ext_runtime` at step 13 because it needs `origine_io`); `stream.rs:18`, `tls.rs:25`
  import them from there.
- E4: the three TLS stream classes (`tls.rs:364-551`) move into `stream.rs` (or a new `tls_stream.rs` in the io
  file group) under `#[cfg(feature = "tls")]`; they leave `tls`'s `extension!` list and join `io`'s under the
  same `cfg`. Their `path`s stay `tls.*`.
- **Check**: `bazel build //rust/crates/origine_api`; `rg -n 'struct (TlsStreamUnshaped|PullTlsStream|EventTlsStream)' rust/crates/origine_api/src/tls.rs` finds nothing.

### Step 12. Registry and C entry points to the root crate

- `rust/src/extensions.rs`: the `EXTENSIONS` list (section 6, still `origine_api::<module>::EXTENSION` paths).
- `rust/src/api.rs`: the C entry points of `origine_api/src/lib.rs:76-245` (attach, detach, configure,
  net_rules_check, poll, has_work, pollable, wake, realm_release, ext_count, ext_get); `natives_count/get` stay
  in `origine_ext::registry`. `attach` calls `origine_ext::registry::install(extensions::EXTENSIONS)`.
- `rust/src/lib.rs`: `mod extensions; mod api;`.
- **Check**: `just check-contracts` (it checks the exported symbols, `rust/scripts/check-exports.py`).

### Step 13. Peel `origine_ext_runtime`, then `origine_ext_channel`

Two commits.
- `runtime`: `git mv runtime.rs` into `rust/crates/ext/runtime/src/lib.rs` (plus the `extension!`); it depends on
  `origine_ext`, `origine_io`, `origine_api_core`. `origine_api` depends on it and `pub use`s it. The
  `promise` attribute stays in `origine_api_macros` (section 5, Crate) and `origine_ext_runtime` re-exports it; the
  macros name `::origine_ext_runtime::{promise, rejecting, IntoOp}`; `pinned.rs` moves here from `origine_ext`;
  `rust/src/extensions.rs` names
  `origine_ext_runtime::EXTENSION` first. **Check**: `bazel build //rust/crates/ext/runtime //rust:origine_native`;
  `rg -n 'origine_io' rust/crates/origine_ext/Cargo.toml` finds nothing (core no longer knows the loops).
- `channel`: `git mv channel.rs message.rs` into `rust/crates/ext/channel/src/`, `lib.rs` with the `extension!`;
  it depends on `origine_ext` and `origine_ext_runtime`; the root depends on it; `rust/src/extensions.rs` names
  `origine_ext_channel::EXTENSION`. **Check**: `bazel build //rust/crates/ext/channel //rust:origine_native`.

### Step 14. Peel `origine_ext_dns`, then `origine_ext_http`, then `origine_ext_tls`

One commit each, in that order (each is a leaf when it is peeled). Until step 15 each depends on
`origine_api` for the io items. Root features become `dep:` and weak features (section 7). After `tls`:
delete `origine_api`'s `[features]` and `crate_features`, and the `networking` group
(`settings/BUILD.bazel:26-29`, `features.bzl:50`, `origine_api/BUILD.bazel:23`).

- **Check** per commit: `bazel build //rust:origine_native`; after `tls`:
  `bazel build //src:origine --//build/bazel/settings:tls=false` compiles no `origine_tls`
  (`bazel query 'deps(//src:origine)' | rg origine_tls` empty).

### Step 15. Peel `origine_ext_fs`; rename the rest to `origine_ext_io`

- Peel `fs` (it depends on `origine_ext` and `origine_ext_runtime`, not on `io`, K2). Then `git mv rust/crates/origine_api rust/crates/ext/io`,
  package `origine_ext_io`, and repoint every `origine_api` dependency.
- **Check**: `rg -n 'origine_api\b' rust build src --glob '!*.h'` finds only the C prefix `origine_api_` and the
  crates `origine_api_core`, `origine_api_fs`, `origine_api_macros`.
- **Deletes**: the crate `origine_api`.

### Step 16. Contracts and docs

`docs/contracts.md` B and C, `rust/scripts/check-natives.py:22` (source roots: `rust/crates/origine_ext/src`
and `rust/crates/ext/*/src`; the unlisted-native fallback, if step 1 needed it, covers them), `build/bazel/contracts/BUILD.bazel:27,42,108,125,145`, `justfile:67`,
`rust/docs/README.md`, `just bazel-sync-rust-deps`. **Check**: `just check-contracts`, `just check-rust`.

## 11. Order and what can run at the same time

```
1 ──► 4 ──► 5 ──► 10 ──► 11 ──► 12 ──► 13 ──► 14 ──► 15 ──► 16
2 ──► 3 ──┘     └► 6 ──► 9
7, 8: any time after 2 (build files only)
```

- 1 ∥ 2: disjoint files (Rust macros and `origine_api` vs new `src/ext/`).
- 3 waits for 2; 4 waits for 1 and 3 (both touch `host.zig` and the C ABI); 5 waits for 4; 6 waits for 5
  (`host.zig` again).
- 7 ∥ 8 ∥ the chain 3 to 6: they touch only build files, except that 7 edits `src/BUILD.bazel:77-86,155-163`
  while 2 and 9 edit `:128-129,244`: different lines, merge in order.
- 9 ∥ 10 to 15: Zig files vs Rust crates. Both touch `src/BUILD.bazel` / `rust/` build files only in their own
  lines.
- 10 to 15 are a chain (each moves files the next one reads).

## 12. Settled by reading, and what only a build settles

| Item (R 4.1) | Result |
| --- | --- |
| Nothing outside `host.rs` relies on `pending` surviving until the runtimes drain | **Settled.** The only readers outside `host.rs` are `native::settle` (`native.rs:341-342`), which returns when the entry is gone ("the runtime was closed meanwhile"), and `channel.rs:154`, which takes a `Pending` it already owns. No JS runs during the drain: `drop_all` drops what `step_draining` returns. Phases a/b before c are safe as written. |
| The `pub(crate)` items E9 must open | **Listed** by a scan of `crate::<module>::<item>` paths across the new crate boundaries (the compiler confirms in steps 10 to 15): `dns` → `io`: `Io`, `net::{SEND_FLAGS, Socket, new_datagram, new_stream, sockaddr_bytes}`, `sockstream::SocketTransport`; `dns` → `tls`: `RootPki`, `tls_error_of`; `http` → `io`: `io::{Closable, Io, IoCore}`, `sockstream::{StreamArg, Under}`, `stream::resolved`; `tls` → `io`: `conn::{Conn, Front, Kind}`, `io::Io`, `net::{SockAddr, Socket}`, `sockstream::{JsStreamError, StreamArg, Under}`, `stream::{ShapeOptions, Side}`; every crate → `origine_ext`: `HostState`, `Core`, `Slot`, `host_mut`, `ScopeKey`; every async crate → `origine_ext_runtime`: `Completion`, `CompletionQueue`, `Task`, `Pending`, `Op`, `promise`, `finish`, `RuntimeState`. Make each `pub` with `#[doc(hidden)]`. |
| `dead_code` fires on a macro-emitted constant | **Build only**, step 1. The span change of section 6 is what makes it likely; the fallback is fixed. |
| A build with every optional extension off links and starts | **Build only**, step 7 (`tls`, `http`, `dns` off) and step 14. |
| A lazy data property stays a data property under freeze | Not stage 0 (stage 2, task L2). |

## 13. Questions for the owner

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Core stays sync-only and async is the `runtime` extension (K1). | **Decided by the owner, 2026-12-06.** |
| Q2 | `channel` before `io` in the canonical order (K3). | **Decided by the owner, 2026-12-06: yes.** |

No open question remains in this file.

## 14. What stage 0 deletes, and what it leaves

Deleted: `FEATURES` and `if_feature` (but `COMPRESSION`); the per-feature lines of `build.zig`; the `quic` flag;
the crate `origine_api` with its feature list and every `#[cfg(feature)]` of its `lib.rs`, `registry.rs`,
`host.rs`; the hand-kept `NATIVES` list and its scanning test; `needs` and `enum Needs`; the `switch` of
`bindCapability`; `src/api/std/modules.zig`; `Config.modules`; `netFlag`; the three `*_enabled` constants; the
`networking` group.

Left for later stages, do not touch:

| Left | Stage |
| --- | --- |
| The JS glue (`src/js/glue/`), `glue.zig`, `native.bind`, the snapshot's API bundle | 2 (native `api` builder) to 6 |
| `ensureRust`, `attachChannels` | 2 (task L1b) |
| `Config.fs`, `Config.net`, `Config.runtime`, `Config.isolates`, `origine_api_cfg` | 2 and 3 (`Config.ceiling.<name>`) |
| Errno errors, `PermissionDenied` for "not compiled" | 1 |
| The `tls` feature of `origine_ext_io` and the TLS stream classes there | 2 (`stream::KIND`, task L8) |
| The `tls` feature of `origine_ext_dns` | 5 (`dns::TRANSPORT`) |
| `kinds`, `errors`, `abi`, `path`, `known.functions` | 1 and 2 |
| The split of `io` into `loop` / `stream` / `net`, of `http` into `h2` / `http` | 2, 4 |

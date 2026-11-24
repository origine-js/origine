# Stage 0: the extension system

Design: [../extensions.md](../extensions.md). Evidence for every statement about the current code, with file
and line: [../research/extension-system.md](../research/extension-system.md) (cited below as R, e.g. R G1).

This stage changes **no public behaviour**: today's surface is moved into extensions, so every later stage lands
inside one. It keeps the JS glue, the errno errors, `PermissionDenied` for a feature that is compiled out, and
the lazy attach of the Rust side. Line numbers are of commit `c2961cc`; re-check them before editing.

Rules for whoever implements this:

- Do the steps in order. Each step is one commit that builds and passes `bazel test //:tests` and
  `just check-contracts`; steps that touch Rust also pass `just check-rust`.
- A step moves or reshapes code. It does not change what a native does, a JS-visible name, or an error.
- [AGENTS.md](../../../AGENTS.md) applies: no `std.Io` in shipped Zig, Rust errors are enums.
- Not decided here = ask. Do not invent a field, a hook or a crate.

## 1. What stage 0 produces

| Thing | Where |
| --- | --- |
| Zig descriptor type and the index of extensions | `src/ext/ext.zig`, `src/ext/index.zig` |
| One Zig descriptor per extension | `src/ext/<name>/ext.zig` |
| Support crate | `rust/crates/origine_ext/` |
| One crate per Rust-backed extension | `rust/crates/ext/<name>/` (package `origine_ext_<name>`) |
| Rust registry and the C entry points | `rust/src/extensions.rs`, `rust/src/api.rs` (root crate `origine_native`) |
| The manifest | `build/extensions.bzl` |

## 2. The extensions of stage 0

Canonical order, which is also the init order. It is written in `src/ext/index.zig` and (Rust-backed ones only)
in `rust/src/extensions.rs`.

| # | Extension | Zig dir | Crate | Namespaces in the glue's `native` object | Std modules | Requires | Always present |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | core (not an extension) | `src/api/` | | `bind`, `addr`, `errno`, `detail` | `errors`, `errno`, `text`, `data`, `quansync`, `debug` | | |
| 1 | `host` | `src/ext/host/` | | `env`, `threading`, `snapshot` | | | yes |
| 2 | `graph` | `src/ext/graph/` | | `graph`, `context` | `graph` | | yes |
| 3 | `typescript` | `src/ext/typescript/` | (uses `origine_oxc`; no extension crate) | | `transformer/oxc` | `graph` | |
| 4 | `io` | `src/ext/io/` | `origine_ext_io` | `io`, `net` | `net` | | yes |
| 5 | `fs` | `src/ext/fs/` | `origine_ext_fs` | `fsRequest`, `fsRequestAsync`, `fsAsyncClosed` (Zig); `fsAsync` (Rust) | `fs`, `io` | `io` (Rust half) | yes |
| 6 | `tls` | `src/ext/tls/` | `origine_ext_tls` | `tls` | | `io` | |
| 7 | `http` | `src/ext/http/` | `origine_ext_http` | `http` | | `io` | |
| 8 | `dns` | `src/ext/dns/` | `origine_ext_dns` | `dns` | `dns/presets` | `io` | |
| 9 | `channel` | `src/ext/channel/` | `origine_ext_channel` | `channel` | | | yes |
| 10 | `isolate` | `src/ext/isolate/` | | `isolate` | | `channel`, `host` | yes |

- Rust-backed extensions (4 to 9) are contiguous. `ext.checkOrder` asserts it.
- `io` is one extension with two namespaces: `io.rs`, `conn.rs`, `sub.rs`, `net.rs`, `stream.rs`, `udp.rs` and
  `sockstream.rs` use each other (R G1). `http` holds `http.rs`, `h2.rs`, `fields.rs` for the same reason.
  Stages 2 to 5 split them.
- Host-time availability (today's `needs`, R G2): `io`, `tls`, `http`, `dns` need `Config.runtime != null`;
  `fsAsync` needs `Config.runtime != null` and `Config.fs.?.async`; `fs` needs `Config.fs != null`;
  `isolate` needs `Config.isolates != null`; `channel` and `host` always.
- `quic`, `h3`, `http1`, `stdio`, `time`, `random`, `loop`, `stream` do not exist yet and are not created here.

## 3. The Zig descriptor

`src/ext/ext.zig`. Exactly these fields in stage 0.

```zig
pub const Extension = struct {
    name: []const u8,
    requires: []const []const u8 = &.{},
    optional: []const []const u8 = &.{},
    namespaces: []const Namespace = &.{},
    std: []const module_api.Module = &.{},      // src/api/module.zig `Module`, unchanged
    /// Null: every host has it. Else whether this host has it.
    available: ?*const fn (*const Host) bool = null,
    hooks: Hooks = .{},
    flags: []const Flag = &.{},
    /// True when `rust/src/extensions.rs` has an `Extension` of the same name.
    rust: bool = false,
};

pub const Namespace = struct {
    /// The key in the glue's `native` object. From stage 1 this field is `path` (see "Paths and groups"): `"net.quic"`.
    name: []const u8,
    /// Zig natives: the object for one realm, a `binding.object` table over `*ScopeState`. Null: Rust only.
    build: ?*const fn (binding.Env, *ScopeState) anyerror!v8.Object = null,
    /// Rust natives whose `path` is `<rust>.<fn>` are installed into the same object. Null: Zig only.
    rust: ?[]const u8 = null,
    /// Null: whenever the extension is available. Else an extra condition for this namespace.
    available: ?*const fn (*const Host) bool = null,
};

pub const Hooks = struct {
    host_init: ?*const fn (*Host) anyerror!void = null,
    realm_release: ?*const fn (*Host, *ScopeState) void = null,
    host_deinit: ?*const fn (*Host) void = null,
};

pub const Flag = struct {
    /// With its `=`, e.g. "--net-connect=".
    prefix: []const u8,
    /// Appends what the flag means to the extension's ceiling text (today: a net rule, main.zig `netFlag`).
    apply: *const fn (alloc: std.mem.Allocator, out: *std.ArrayList(u8), value: []const u8) anyerror!void,
};
```

Functions of `ext.zig`:

| Function | Does |
| --- | --- |
| `checkOrder(comptime all)` | compile error unless: names unique; every `requires` name is in `all` and earlier; entries with `rust = true` are contiguous |
| `stdModules(comptime all)` | core's std modules, then each extension's `std` in order, as one comptime array. Compile error if a module with `bindings != null` has index `>= binding.max_rebind` (32): such a module silently loses its natives in a snapshot (`init_loader.zig:94-101`) |
| `find(name)` | the extension that has a namespace `name`, and whether it is compiled |

`src/ext/index.zig`:

```zig
const on = @import("origine_config");
const ext = @import("ext.zig");
pub const all = .{ @import("host/ext.zig").extension, @import("graph/ext.zig").extension } ++
    (if (on.typescript) .{@import("typescript/ext.zig").extension} else .{}) ++
    .{ @import("io/ext.zig").extension, @import("fs/ext.zig").extension } ++
    (if (on.tls) .{@import("tls/ext.zig").extension} else .{}) ++
    (if (on.http) .{@import("http/ext.zig").extension} else .{}) ++
    (if (on.dns) .{@import("dns/ext.zig").extension} else .{}) ++
    .{ @import("channel/ext.zig").extension, @import("isolate/ext.zig").extension };
/// Every namespace in the tree with its owner, compiled or not: a disabled one is refused by name.
pub const known = [_]struct { namespace: []const u8, extension: []const u8 }{ ... }; // from stage 1: { path, extension, functions }
comptime { ext.checkOrder(all); }
```

A disabled extension's file is not imported, so it is not compiled.

Deferred, do **not** add in stage 0: `kinds` (stage 2), `errors` and `abi` (stage 1), `ceiling` (stage 2;
`Config.fs`, `Config.net`, `Config.runtime`, `Config.isolates` and `origine_api_cfg` stay as they are),
`provides` / `slots` (stage 2), a Zig `poll` hook (stage 2; `Host.settle` is not touched).

### Paths and groups (the descriptor is ready in stage 0, the paths arrive from stage 1)

README decision 16 groups `api`: `api.sys`, `api.io` and `api.net` are groups of tables; `api.fs`, `api.isolate` and
`api.graph` are tables that hold sub-tables. Stage 0 changes no name (`Namespace.name` stays the glue's key); it only
makes the descriptor able to say where a namespace goes, so the stages that create namespaces do not touch `ext.zig`
again.

| Item | Decided |
| --- | --- |
| Path | `Namespace.name` becomes `path` in stage 1, the first stage that creates a namespace under a group. A path has one segment (`fs`, `isolate`, `graph`) or two (`net.quic`, `io.stream`, `isolate.channel`, `graph.context`). Stage 0 entries are one-segment paths equal to today's glue keys. |
| Groups | `sys`, `io`, `net`, written once in `src/ext/groups.zig` (`pub const groups = [_][]const u8{ "sys", "io", "net" };`). A group has no owner, no natives, no `available`: it is data, and it is always present. A two-segment path whose first segment is a group is a **member** of it. |
| Sub-tables | A two-segment path whose first segment is not a group is a **sub-table**: it is mounted into the table of its first segment (`isolate.channel` into `isolate`, `graph.context` into `graph`). Its owner is the parent's owner or an extension the parent's owner `requires` (`isolate` requires `channel`), so the child exists when the parent is built. |
| Names | The last segment is the namespace's **leaf** and is unique in the whole tree. Op names stay `<leaf>.<fn>` (`quic.connect`, not `net.quic.connect`), so `Op` of `origine:@std/abi`, the errors' `op` field and every `#[native(path = "…")]` are unchanged by grouping. The Zig entry joins them: `path = "net.quic"`, `rust = "quic"`. |
| `checkOrder` | Also a compile error unless: paths are unique; leaves are unique; every path has one or two segments; a member's group is in `groups`; a sub-table's parent path exists and its owner rule above holds; no leaf equals a group name. |
| `known` (E1b) | One entry per path of every extension, compiled or not: `{ extension, path, functions[] }`. Group membership is derived from it, so a build without `quic` still has a `net.quic` member, as a stub. |
| `find(path)` | The extension that owns `path`, and whether it is compiled. Replaces `find(name)` when the paths arrive. |

**Assembly** (stage 0: `bindNamespace` serves each glue key as today; stages 1 to 5: `api` is built by L2 for the
migrated paths and by `bindNamespace` for the rest; stage 6: L2 only). A realm's `api` comes from one template:

1. `api` has one lazy data property per top-level table path (`fs`, `isolate`, `graph`) and one data property per
   group. The properties exist whatever the build: they come from `known`, not from the compiled set.
2. A group object is created with the template, frozen, null-prototype, with one lazy data property per member
   path in `known`. Reading a member builds its table once and caches it in the realm slot under its path, so
   `api.net.tcp === api.net.tcp` and destructuring `const { tcp } = api.net` never throws.
3. Building a table: extension compiled and `available` -> `build` plus the Rust natives of the leaf, as
   `bindNamespace` does today; else a **stub** with the same keys from `known`, whose functions throw
   `Unsupported` (`PermissionDenied` when `available` is false).
4. A sub-table is built with its parent, before the parent is frozen, and set on it under its leaf name
   (`api.isolate.channel`); a missing child is a stub like any other.
5. Isolate grants change which extensions are compiled-and-available for the child, not the shape: the child's
   `api` is the same template with stub tables for the extensions it was not granted.
6. Nothing in the groups is a native: `deny`, `denied` and `override` are `origine:@std/api` and work on paths
   (`'net.quic'`), so no native knows what a group is except the builder.

| Stage | Paths that appear |
| --- | --- |
| 0 | none: glue keys. `known` and `Namespace` carry them as one-segment paths. |
| 1 | `sys.host`, `sys.stdio`, `sys.time`, `sys.random` |
| 2 | `io.loop`, `io.handle`, `io.timer`, `io.stream`, `net.tcp`, `net.udp` |
| 3 | `net.tls`, `fs` |
| 4 | `net.quic`, `net.h2`, `net.h3` |
| 5 | `net.http`, `net.dns` |
| 7 | `graph`, `graph.context`, `isolate`, `isolate.channel`, `isolate.snapshot` |

Until a path appears, its old glue key is served by `bindNamespace` and is not reachable from the new `api`
(L2's "unmigrated namespaces served through stage 0's `bindNamespace`").

## 4. The Rust descriptor

`rust/crates/origine_ext/src/ext.rs`.

```rust
pub struct Extension {
    pub name: &'static str,
    /// `#[native]` functions and `#[class]` installers. The namespace is the first segment of `path`.
    pub natives: &'static [RawNative],
    pub hooks: Hooks,
}

pub struct Hooks {
    /// Once per process, at the first attach, in registry order.
    pub process_init: Option<fn()>,
    /// The extension's per-host state; stored in `HostState.slots[index]`.
    pub state_new: Option<fn() -> Box<dyn Any>>,
    /// Reads its part of the embedder's ceiling (`origine_api_cfg`).
    pub configure: Option<fn(&mut HostState, &OriginCfg)>,
    /// `io` only: tick every runtime and advance closing ones; returns the close promises that are done.
    pub tick: Option<fn(&mut HostState) -> Vec<Pending>>,
    /// `io` only: block until a loop, the wake channel, a timer or the timeout fires.
    pub wait: Option<fn(&mut HostState, Option<Duration>)>,
    /// Deliver queued events to JS; returns how many promises or handlers ran.
    pub deliver: Option<fn(&mut v8::PinScope<'_, '_, ()>) -> usize>,
    /// What still keeps the host alive.
    pub work: Option<fn(&HostState) -> usize>,
    /// A realm is gone: drop what was kept for it.
    pub realm_release: Option<fn(&mut HostState, ScopeKey)>,
    /// Teardown phase 1: release every V8 `Global` and queued value the extension holds.
    pub state_drop: Option<fn(&mut HostState)>,
    /// Teardown phase 2, `io` only: cancel and drain the runtimes.
    pub shutdown: Option<fn(&mut HostState)>,
}
```

| Item | Method | Notes |
| --- | --- | --- |
| `RawNative` | Remove the `needs` field and `enum Needs` (`native.rs:29-49`); availability is the Zig `Namespace.available`. Remove `ORIGINE_API_NEEDS_*` and the `needs` member from `origine_api.h` and `src/api/api_abi.zig`; regenerate (`just gen-contracts`). | 95 attributes carry `needs = …` today; it is uniform per namespace (R G2), so nothing is lost. |
| `extension!` | A **proc macro** in `origine_api_macros` (new file `extension.rs`). Input: `name: "…"`, `natives: [ident, …]`, `hooks: { key: path, … }`. For each ident: lower-case first letter -> `NATIVE_<UPPER>` (as `native.rs:284`), else `CLASS_<UPPER_SNAKE>` (as `class.rs:105`). Output: `pub static EXTENSION: ::origine_ext::ext::Extension`. | A `macro_rules!` cannot build those identifiers. Idents may be paths (`stream::take`): mangle the last segment. |
| Unlisted native | `#[native]` and `#[class]` put `#[deny(dead_code)]` on the constant they emit. It is `pub(crate)`, so one that no `extension!` references is dead code and the crate does not compile. | **First thing to verify in step 1**: add a native, leave it out of the list, build. If rustc does not report it (the lint may be silenced for macro output), put the same check in `rust/scripts/check-natives.py`, which already parses these sources (`docs/contracts.md` surface B), and say so in the commit. |
| Slots | `HostState.slots: Vec<Option<Box<dyn Any>>>`, one entry per `EXTENSIONS` element, filled by `state_new` at attach. Each extension crate has `static SLOT: OnceLock<usize>` set by the support crate when it first walks the registry, and uses `host.ext::<T>(&SLOT)` / `host.ext_mut::<T>(&SLOT)` (return `Result<_, NativeError>`: the slot is missing only if the registry is wrong). | The index is the same for every isolate of the process because the registry is a `static`. |
| Generated paths | The macros emit `::origine_ext::…` instead of `::origine_api::…` (`native.rs:216-316`, `class.rs:205-278`, `derive.rs:64-70`); the support crate has `extern crate self as origine_ext;` (as `lib.rs:17` does today). | |

The registry, in the root crate because the support crate cannot see the extension crates:

```rust
// rust/src/extensions.rs
pub static EXTENSIONS: &[&Extension] = &[
    &origine_ext_io::EXTENSION,
    &origine_ext_fs::EXTENSION,
    #[cfg(feature = "tls")] &origine_ext_tls::EXTENSION,
    #[cfg(feature = "http")] &origine_ext_http::EXTENSION,
    #[cfg(feature = "dns")] &origine_ext_dns::EXTENSION,
    &origine_ext_channel::EXTENSION,
];
```

`rust/src/api.rs` holds every host-level C entry point, unchanged in name and signature (`origine_api.h`):
`origine_api_attach_isolate`, `_detach_isolate`, `_configure`, `_net_rules_check`, `_poll`, `_has_work`,
`_pollable`, `_wake`, `_natives_count`, `_natives_get`, plus two new ones:

| New C function | Does |
| --- | --- |
| `size_t origine_api_ext_count(void)` / `int origine_api_ext_get(size_t index, origine_api_ext *out)` with `{ const char *name; size_t first_native; size_t native_count; }` | lets Zig match the Rust half of an extension by name |
| `void origine_api_realm_release(void *isolate, size_t scope_key)` | runs every `realm_release` hook in reverse order. Called from `Host.release` (`host.zig:551`). Today nothing tells Rust that a realm died, and a `ScopeState` address can be reused (R G8) |

`origine_api_natives_get` iterates the natives of `EXTENSIONS` flattened in order.

## 5. Crates and what each is made from

Source paths are under `rust/crates/origine_api/src/`.

| Crate | Path | Made from | Depends on |
| --- | --- | --- | --- |
| `origine_ext` | `rust/crates/origine_ext/` | `native.rs`, `class.rs`, `gc.rs`, `decode.rs`, `encode.rs`, `pinned.rs`, `sys.rs`, `abi_gen.rs`, new `ext.rs`; from `fs.rs`: `ReadInto`, `AllocRead` (`fs.rs:367-420`) into `pinned.rs`; from `host.rs`: `Pending`, `Completion`, `CompletionQueue`, the wake channel, `classes`, `slots`, and `poll` / `turn` / `live_items` / `drop_all` as loops over hooks | `origine_api_core`, `origine_api_macros`, `v8` |
| `origine_ext_io` | `rust/crates/ext/io/` | `io.rs`, `conn.rs`, `sub.rs`, `net.rs`, `stream.rs`, `udp.rs`, `sockstream.rs`; from `host.rs`: `RuntimeEntry`, `RtState`, `create_runtime`, `start`, the timers, `begin_close`, `step_draining`, `tick_all`, `wait`, the runtime part of `live_items`, `loop_of`, `conns_of`, `closers_of`, `idle_of`, `spawn_detached`; the io ceiling and net rules; from `tls.rs`: the three stream classes (see E4) | `origine_ext`, `origine_io`; feature `tls`: `origine_tls`, `origine_transport` |
| `origine_ext_fs` | `rust/crates/ext/fs/` | `fs.rs`; from `host.rs`: `FsConfig`, `GrantRecord`, `grant`, `prepare_grant`, `register_grant` | `origine_ext`, `origine_ext_io`, `origine_api_fs` |
| `origine_ext_tls` | `rust/crates/ext/tls/` | `tls.rs` without the three stream classes | `origine_ext`, `origine_ext_io` with its `tls` feature, `origine_tls` |
| `origine_ext_http` | `rust/crates/ext/http/` | `http.rs`, `h2.rs`, `fields.rs` | `origine_ext`, `origine_ext_io`, `origine_h2`, `origine_transport` |
| `origine_ext_dns` | `rust/crates/ext/dns/` | `dns.rs` | `origine_ext`, `origine_ext_io`, `origine_dns`, `origine_transport`; feature `tls`: `origine_ext_tls` |
| `origine_ext_channel` | `rust/crates/ext/channel/` | `channel.rs`, `message.rs`, the C exports `origine_api_channel_close` and `origine_api_stash_discard` | `origine_ext` |
| `origine_native` | `rust/` (root) | `src/lib.rs`, new `src/extensions.rs`, `src/api.rs` | all of the above, `origine_alloc`, `origine_repl`, optional `origine_oxc` |

Dependency graph: `origine_ext` -> `origine_ext_io` -> { `fs`, `tls`, `http`, `dns` }; `channel` only needs
`origine_ext`. The four leaves and `channel` compile in parallel.

Per crate: `Cargo.toml` (`edition.workspace = true`, `publish = false`, `[lints] workspace = true`),
`BUILD.bazel` modelled on `rust/crates/origine_api/BUILD.bazel` (a `rust_library` with `lint_config`,
`rustc_flags = rust_opt("<crate>")`, `registry_deps("<crate>")`; **no runnable `rust_test`**, these crates link
V8; a `manual` lint-only one as today), and a `rust_sources` filegroup for the contract checks.

Workspace and build files:

| File | Change |
| --- | --- |
| `rust/Cargo.toml:5` | `members = ["crates/*", "crates/ext/*"]`, `exclude = ["crates/ext"]` (the glob would otherwise take `crates/ext` as a member) |
| `rust/Cargo.toml:17-39` | a `[workspace.dependencies]` line per new crate; drop `origine_api` at the end |
| `rust/Cargo.toml:71-80` | `tls = ["dep:origine_ext_tls", "origine_ext_io/tls", "origine_ext_dns?/tls"]`, `http = ["dep:origine_ext_http"]`, `dns = ["dep:origine_ext_dns"]`, `typescript` unchanged, `quic` deleted, `default` without `quic` |
| `rust/Cargo.toml:92-100` | `opt-level = 3` for `origine_ext` and every `origine_ext_*` (they replace `origine_api`) |
| `rust/src/lib.rs` | `pub use` each extension crate (their `#[no_mangle]` items must reach the archive) and `mod extensions; mod api;` |
| `build/bazel/opt.bzl`, `build/bazel/model.py` | an entry per new crate where `origine_api` has one |
| `build/bazel/rust_dependencies.bzl` | regenerate with `just bazel-sync-rust-deps` |
| `docs/contracts.md` surfaces B and C, `rust/scripts/check-natives.py`, `build/bazel/contracts/BUILD.bazel` | new source paths; the header stays `origine_api.h` in `rust/crates/origine_ext/include/` |

## 6. Edges the split cuts

Cut each edge **inside `origine_api` first** (it still compiles as one crate), then move files.

| # | Edge today | Cut |
| --- | --- | --- |
| E1 | `host.rs` names `Conn`, `io::Closers`, `sub::{Events, Hub, Idle}` and calls `channel::service`, `sub::refill`, `sub::deliver_all`, `channel::release_owned` (`host.rs:25-28,100-103,133-146,540,589-591`) | Those fields move into the slot states of `io` and `channel`. `turn` = every `tick` hook, take completions, every `deliver` hook, finish the closed promises, run the completions. `poll`'s blocking wait = the `wait` hooks. `live_items` = queued completions + the sum of `work` hooks. |
| E2 | A draining runtime keeps fs grants and releases them after its tasks are gone (`host.rs:84-99`) | `origine_ext_io` declares `pub trait RuntimeGuest { fn drained(&self); }` and a per-runtime list of `Rc<dyn RuntimeGuest>`; `fs` registers its grants. `io` never names a grant. |
| E3 | `stream.rs` and `tls.rs` use `fs::{AllocRead, ReadInto}` (`stream.rs:18`, `tls.rs:25`) | Both types move to `origine_ext::pinned`. |
| E4 | `io` and `tls` use each other: `stream.rs:72-83` and `sockstream.rs:97` build and unwrap `tls::{TlsStreamUnshaped, PullTlsStream, EventTlsStream}`; `net.rs:36-45` holds an `origine_tls::TlsStream`; `tls.rs:23-30` uses `conn`, `net`, `stream`, `sockstream` | The three TLS stream classes (`tls.rs:364-551`) move into `origine_ext_io` under `#[cfg(feature = "tls")]`, next to `Endpoint::Tls`, and are listed in `origine_ext_io`'s `extension!` under the same `cfg`. Their `path`s stay `tls.*`, so they are still installed under `native.tls`. `origine_ext_tls` then depends on `io`, one way. This is the only place where a crate lists natives of a namespace it does not own; stage 2 ends it (`stream::KIND`). Do **not** design that slot here. |
| E5 | `dns.rs:276,307` uses `tls::RootPki`, `tls::tls_error_of` | `origine_ext_dns` depends on `origine_ext_tls` under its own `tls` feature; both items become `pub`. |
| E6 | `h2.rs`, `http.rs` use `io::{Closable, Io, IoCore}`, `sockstream::{StreamArg, Under}`, `stream::resolved` | A plain dependency on `origine_ext_io`; the items become `pub`. `sockstream.rs`'s `cfg(any(feature = "tls", feature = "http"))` items are compiled always (they are `io`'s own). |
| E7 | `origine_api_configure` fills the io ceiling, the fs root and the net rules in one function (`lib.rs:146-172`) | It stays one C function, in `rust/src/api.rs`, and calls each extension's `configure` hook with the same `OriginCfg`. `HostState::configure` goes. |
| E8 | Macro output names `::origine_api::` | See section 4. |
| E9 | `pub(crate)` items used across the new boundaries | `pub`, with `#[doc(hidden)]` when they are not meant as API. Let the compiler list them; do not widen anything it does not ask for. |

The only `#[cfg(feature = …)]` left in the extension crates after this stage is `tls` inside `origine_ext_io`
(E4) and `origine_ext_dns` (E5).

## 7. The manifest and the build

`build/extensions.bzl` replaces `FEATURES` and `if_feature` of `build/bazel/features.bzl` (`COMPRESSION` stays there).

```python
EXTENSIONS = ["typescript", "tls", "http", "dns"]
KNOWN = {
    "typescript": {"doc": "oxc TypeScript/JSX transformer", "requires": ["graph"], "cargo": ["typescript"], "native_deps": []},
    "tls":  {"doc": "TLS (rustls on AWS-LC)", "requires": ["io"], "cargo": ["tls"],  "native_deps": ["//lib/aws-lc:aws_lc_crypto"]},
    "http": {"doc": "HTTP/2 client and server", "requires": ["io"], "cargo": ["http"], "native_deps": ["@origine_nghttp2//:nghttp2"]},
    "dns":  {"doc": "DNS resolver", "requires": ["io"], "cargo": ["dns"],  "native_deps": []},
}
def if_ext(name, value): ...   # the body of today's if_feature, checking `name in KNOWN`
```

| Consumer | Change |
| --- | --- |
| `build/bazel/settings/BUILD.bazel:17-23` | one `bool_flag` + `<name>_on` per `KNOWN` key, `build_setting_default = name in EXTENSIONS`. Flag names do not change. Delete the `networking_on` group (`:26-29`) once nothing uses it (step 14). |
| `src/BUILD.bazel:78-86` | `origine_config` booleans from `KNOWN`; `implies` takes **a list** per option (`zig_options.bzl:34-36` checks one today) and reports `<a> requires <b>` |
| `src/BUILD.bazel:155-163` | `_NATIVE_DEPS` ends with `if_ext(n, KNOWN[n]["native_deps"])` for each `n` |
| `rust/BUILD.bazel:30-36` | `crate_features` from `KNOWN[n]["cargo"]`; `deps` add `if_ext(n, ["//rust/crates/ext/" + n])` for the Rust-backed optional ones |
| `build/bazel/model.py:56-58`, `build.py` | read `KNOWN` and `EXTENSIONS` from the new file; `-F` and `+name` keep their meaning |
| `build.zig:32-47,54-59` | one table constant of the optional extensions (name, description, requires) drives the options, `origine_config`, the cargo feature string and the requires check. `check-contracts` fails when its names differ from `KNOWN`. `build.zig` is retired at the Bazel cutover; no mirror file is generated for it |
| the `quic` flag | deleted everywhere (`features.bzl:25-28`, `build.zig:39-46,59,81,135`, `rust/Cargo.toml:72,80`, `rust/BUILD.bazel:31`): it gates no Rust code. It returns in stage 4 |

`check-contracts` additions: the root's Cargo `[features]` names equal the union of `KNOWN[*]["cargo"]`; every
`KNOWN` name is in `src/ext/index.zig`'s `known`.

## 8. Lifecycle in stage 0

```
process   process_init      at the first attach, registry order (no extension needs it yet)
snapshot  std collection    Host.modules = ext.stdModules(index.all)
host      Host.create       Zig `host_init` hooks in order; the Rust side is not attached yet
realm     Host.install      unchanged, except that `native.bind` is the generic bindNamespace
run       origine_api_poll  turn: `tick` hooks, completions, `deliver` hooks; live_items: completions + `work`
realm     Host.release      Zig `realm_release` hooks in reverse, then origine_api_realm_release
host      Host.destroy      below
```

| Item | Method | Notes |
| --- | --- | --- |
| `bindNamespace(state, call, name, native)` | Replaces `bindCapability` (`host.zig:734-856`). `name` is the capability the glue asks for (a glue key in stage 0; from stage 1 the glue asks for the keys that have not migrated and L2 builds the others by path). Find the extension that owns it. Not compiled, or `available` false -> `error.PermissionDenied`, as today (`host.zig:820,845-848`). Else, for each namespace of that extension whose own `available` holds: call `build` and `binding.set` each key of the result on `native`; if `rust != null`, `ensureRust` then `installRustNatives(env, native, state, rust)`. | The bodies of the `switch` become the `build` functions of `host`, `fs`, `graph`, `isolate`. Keep the "graph and context share one object, install once" rule (`host.zig:809-816`). The glue (`src/js/glue/`), its `Module` enum, `needs`, `late`, `rustNamespaces` are **not** touched. |
| `installRustNatives` | As today (`host.zig:402-436`) without the `needs` switch. | |
| `ensureRust`, `attachChannels` | Stay (`host.zig:439-452`): the Rust side is attached on first need, and `channel` is installed by `native.threading.attach`. | Attaching in `Host.create` is impossible (no isolate yet) and is stage 2's change. |
| `Host.modules` | `Config.modules` is replaced by `Config.extensions` (default `&index.all` as a slice); `Host.modules` is computed from it. Tests that injected modules (`src/tests/managed/api.zig:55`, `native_snapshot.zig:73`) pass a test extension whose `std` holds them. | The module order changes once (core, then extensions in order, instead of `std/modules.zig:7-17`). Nothing depends on the old order across builds. |
| Snapshot key | `engineKey` (`init_cache.zig:122-145`) also hashes the names of the host's extensions. | The compiled set is already covered by the executable's identity. |
| What an extension may put in a snapshot | Its std modules and their natives. `host_init` creates no V8 handle. | External references keep coming from `host.modules` in order (`host.zig:626-641`). |
| Shell flags | `main.zig`'s `netFlag` (`:86-107`) becomes a loop over the `flags` of the enabled extensions; `io` declares `--net-connect=` and `--net-listen=` with today's rule text. | An argument that matches no flag starts the init path, as today. |

Teardown, `Host.destroy` (`host.zig:311-375`). Keep today's order; express it through the hooks:

```
1  isolate.host_deinit      children: terminate, join, destroy; snapshots released          (host.zig:313-320)
2  origine_api_detach_isolate -> drop_all:
     a  `state_drop` hooks in reverse registry order: channel, dns, http, tls, fs, io
     b  core: pending, classes, completions
     c  `shutdown` hooks in reverse: io cancels every runtime and drains (at most 2000 turns, as today)
     d  core: pending again
3  fs.host_deinit           grants, async grants, async requests                            (host.zig:322-332)
4  core                     scope states (module states in reverse creation), imports, preloads
5  graph.host_deinit        contexts, orphans, handlers, caches, graphs, code caches         (host.zig:348-372)
6  host.host_deinit         nothing today
```

Phases a to d reproduce `host.rs:526-555`, which releases every `Global` and clears `pending` and `completions`
**before** it cancels and drains the runtimes. Do not merge them into one pass.

## 9. Steps

Each row is one commit. "Check" is what must hold besides the three commands at the top.

| # | Step | Files | Check |
| --- | --- | --- | --- |
| 1 | Rust descriptor in place, inside `origine_api`. Add `ext.rs` and the `extension!` macro; one `EXTENSION` per extension (`fs`; `io` over `io.rs`+`net.rs`+`stream.rs`+`udp.rs`+`conn.rs`+`sub.rs`+`sockstream.rs`; `tls`; `http` over `http.rs`+`h2.rs`+`fields.rs`; `dns`; `channel`); `NATIVES` becomes the flattening of a local `EXTENSIONS`; `#[deny(dead_code)]` on the generated constants; delete the scanning test `every_native_fn_is_registered_once`. | `origine_api/src/{ext.rs, registry.rs, *.rs}`, `origine_api_macros/src/{lib.rs, native.rs, class.rs, extension.rs}` | Verify the unlisted-native check (section 4) before anything else. `origine_api_natives_get` returns the same set of paths as before. |
| 2 | Zig descriptor type and index over the code where it is. | new `src/ext/ext.zig`, `src/ext/index.zig`, `src/ext/<name>/ext.zig` (each imports the existing files in `src/api/`) | additive: nothing uses them yet |
| 3 | `Host.modules` from the descriptors; delete `src/api/std/modules.zig`. `Config.modules` stays one more step as an override. | `src/api/host.zig:152,305`, `src/api/init_loader.zig:17`, `src/api/std/*.zig` | every `origine:@std/*` import of the examples and tests still resolves |
| 4 | `needs` -> `Namespace.available`. | `origine_api_macros/src/{native.rs, class.rs}`, `origine_api/src/native.rs`, every `needs = "…"` attribute, `include/origine_api.h`, `src/api/api_abi.zig`, `src/api/host.zig:402-436`, generated `abi_gen.rs` and `api_abi_check.c`, `docs/contracts.md` B | a host without `Config.runtime` still has no `io`/`net`/`tls`/`http`/`dns`; a host without async fs has no `fsAsync` |
| 5 | Rust slots and hooks (E1, E7): feature fields of `HostState` into slot states; `turn`, `poll`, `live_items`, `drop_all`, `configure` loop over hooks; add `origine_api_ext_count/get` and `origine_api_realm_release`. | `origine_api/src/{host.rs, lib.rs, http.rs, h2.rs, sockstream.rs, channel.rs, sub.rs, io.rs, fs.rs}`, header, `src/api/api_abi.zig`, `src/api/host.zig:551` | no `#[cfg(feature)]` left in `host.rs`; the managed net, http and channel tests pass |
| 6 | Generic bind and teardown: `bindCapability` -> `bindNamespace`; `Host.destroy` through `host_deinit`; `netFlag` -> `flags`. | `src/api/host.zig:311-375,734-856`, `src/main.zig:67-107`, the `build` functions in `src/ext/{host,fs,graph,isolate}/` | `src/api/host.zig` names no feature in a `switch` |
| 7 | Manifest (section 7, Bazel side); delete the `quic` flag. | `build/extensions.bzl`, `build/bazel/features.bzl`, `settings/BUILD.bazel`, `src/BUILD.bazel`, `rust/BUILD.bazel`, `origine_api/BUILD.bazel`, `zig_options.bzl`, `model.py`, `build.py`, `docs/BUILD.md` | `just show` lists the same features minus `quic`; a build with `-F typescript` (no tls/http/dns) links |
| 8 | `build.zig` table and the two contract checks. | `build.zig`, `build/bazel/contracts/` or `rust/scripts/` | `zig build test-io -Dtypescript=false` (what `check-contracts` runs) |
| 9 | Move the Zig sources into their extension directories, one extension per commit; `Config.modules` -> `Config.extensions`; snapshot key. `src/api/{env,threading}.zig` -> `src/ext/host/`; `{graph,context}.zig` and `src/js/std/graph*` -> `src/ext/graph/`; `{isolate,thread_isolate}.zig` -> `src/ext/isolate/`; `fs.zig`, `src/js/std/{fs,io}.js` -> `src/ext/fs/`; `src/js/std/net.js` -> `src/ext/io/std/`; `src/js/std/dns/` -> `src/ext/dns/std/`; `src/api/std/transformer/` and `src/js/std/transformer/` -> `src/ext/typescript/`. `snapshot.zig` stays where it is: its natives are under `host` today (`host.zig:751-759`) and stage 7 moves them. | `src/BUILD.bazel:128-129` globs (`ext/**/*.zig`, `ext/**/*.js`), `build.zig` module roots, `src/tests/managed/{api,native_snapshot}.zig` | pure moves |
| 10 | Support crate: move the shared files to `rust/crates/origine_ext/`; macros emit `::origine_ext::`; `origine_api` depends on it and re-exports it. | `rust/crates/origine_ext/`, `origine_api_macros/src/*.rs`, `rust/Cargo.toml`, `opt.bzl`, `model.py` | `origine_api` still holds every feature |
| 11 | Cut E2, E3, E4 inside `origine_api`. | `origine_api/src/{host.rs, fs.rs, stream.rs, tls.rs, sockstream.rs, net.rs}`, `origine_ext/src/pinned.rs` | `tls.rs` no longer defines a stream class; the paths `tls.TlsStreamUnshaped`, `tls.PullTlsStream`, `tls.EventTlsStream` are unchanged |
| 12 | Registry and C entry points to the root crate. | `rust/src/{lib.rs, extensions.rs, api.rs}`, `origine_api/src/{lib.rs, registry.rs}` | exported symbols unchanged (`just check-contracts`) |
| 13 | Peel `origine_ext_channel`. | `rust/crates/ext/channel/`, root `Cargo.toml` and `BUILD.bazel` | |
| 14 | Peel `origine_ext_dns`, then `origine_ext_http`, then `origine_ext_tls`, one commit each. Until step 15 each depends on `origine_api` for the io items. Root features become `dep:` and weak features; delete `origine_api`'s feature list and the `networking` group. | `rust/crates/ext/{dns,http,tls}/`, `rust/Cargo.toml:71-80`, `origine_api/{Cargo.toml, BUILD.bazel}`, `settings/BUILD.bazel:26-29`, `features.bzl:50` | a build without `tls` compiles no `origine_tls`; without `http` no `origine_h2` and no nghttp2 |
| 15 | Peel `origine_ext_fs`; then rename what is left of `origine_api` to `origine_ext_io` (`git mv rust/crates/origine_api rust/crates/ext/io`) and repoint the leaves. | `rust/crates/ext/{fs,io}/`, every `Cargo.toml` and `BUILD.bazel` that named `origine_api` | `rg origine_api rust build src --glob '!*.h'` finds only the C symbol prefix `origine_api_` and the crates `origine_api_core`, `origine_api_fs`, `origine_api_macros` |
| 16 | Contracts and docs. | `docs/contracts.md` B and C, `rust/scripts/check-natives.py`, `build/bazel/contracts/BUILD.bazel`, `rust/docs/README.md`, `just bazel-sync-rust-deps` | `just check-contracts` |

## 10. What stage 0 deletes, and what it leaves

Deleted: `FEATURES` and `if_feature`; the per-feature lines of `build.zig`; the `quic` flag; the crate
`origine_api` with its feature list and every `#[cfg(feature)]` of its `lib.rs`, `registry.rs`, `host.rs`; the
hand-kept `NATIVES` list and its scanning test; `needs` and `enum Needs`; the `switch` of `bindCapability`;
`src/api/std/modules.zig`; `Config.modules`; `netFlag`; the `networking` group.

Left for later stages, do not touch:

| Left | Stage |
| --- | --- |
| The JS glue (`src/js/glue/`), `glue.zig`, `native.bind`, the snapshot's API bundle | 2 (native `api` builder) to 6 (deleted) |
| `ensureRust`, `attachChannels` | 2 |
| `Config.fs`, `Config.net`, `Config.runtime`, `Config.isolates`, `origine_api_cfg` | 2 and 3 (`Config.ceiling.<name>`) |
| Errno errors, `PermissionDenied` for "not compiled" | 1 |
| The `tls` feature of `origine_ext_io` and the TLS stream classes there | 2 (`stream::KIND`) |
| The `tls` feature of `origine_ext_dns` | 5 (`dns::TRANSPORT`) |
| `kinds`, `ZigHandle`, `errors`, `abi`, the generator | 1 and 2 |
| The split of `io` into `loop` / `stream` / `net` and of `http` into `h2` / `http` | 2, 4, 5 |

## 11. Not verified by the research

Nothing here was compiled. Check these first, in the step named:

| What | Step |
| --- | --- |
| `dead_code` fires on a constant emitted by the proc macro | 1 |
| Nothing outside `host.rs` relies on `pending` surviving until the runtimes have drained | 5 |
| The set of `pub(crate)` items E9 opens (let the compiler tell) | 10 to 15 |
| A build with every optional extension off links and starts | 7 and 14 |

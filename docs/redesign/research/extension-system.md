# Stage 0: the extension system. Critique, revised design, migration

> **Layout note (2026-11).** This report was written against the flat `api.<namespace>` layout. `api` is now grouped (README decision 16): `host`, `stdio`, `time`, `random` are `api.sys.*`; `loop`, `handle`, `timer`, `stream` are `api.io.*`; `tcp`, `udp`, `tls`, `quic`, `h2`, `h3`, `http`, `dns` are `api.net.*`; `channel` and `snapshot` are `api.isolate.*`; `context` is `api.graph.context`. Paths and line numbers below are the old ones.

Read-only research on `docs/redesign/extensions.md` and `impl/01-extensions.md` against the tree at
`c2961cc` (branch `docs/api-redesign`, plus the uncommitted Bazel work). Nothing was built or run. Line
numbers are of that tree.

## 1. Critique

### 1.1 Contradictions inside the proposal

| # | Issue | Where |
| --- | --- | --- |
| C1 | **Stage 0 both keeps and deletes the glue binding.** The "bind" row replaces `glue_script.ensure`, `bindCapability` and `native.bind` with lazy data properties; the last paragraph says the JS glue stays in stage 0; `README.md` puts "`api` built natively after restore" and the removal of `native.bind` in stage 6, yet lists `bindCapability` under stage 0's deletions. With the glue alive, `native.bind(name, native)` is how every capability gets its natives (`src/js/glue/index.js:59-81`), so stage 0 can only make `bindCapability` generic, not delete it. | `impl/01-extensions.md:57,70-71`, `README.md:167,173` |
| C2 | **"No public behaviour change" vs `Unsupported`.** A feature compiled out is refused with `PermissionDenied` today (`src/api/host.zig:61-66`, `846-848`); extensions.md says `Unsupported`. That is an error-surface change and belongs to stage 1. | `extensions.md:148`, `impl/01:3` |
| C3 | **The generator cannot be `gen_contracts`.** `src/gen_contracts.zig` writes *committed* files that a check compares against the tree (`src/gen_contracts.zig:1-14`, `build/bazel/contracts/BUILD.bazel:56-82`). `extensions.rs` / `enabled.zig` depend on the per-build enabled set, so they cannot be committed. It also uses `std.Io` (`src/gen_contracts.zig:28-34`), fine for a tool, but it is not a build action today. | `impl/01:46` |
| C4 | **"The only place" is two places.** Bazel loads `build/extensions.bzl`; `build.zig` gets a string option "defaulting to the full list written in `build.zig` behind one constant". That is a second list. | `impl/01:45` vs `extensions.md:109` |
| C5 | **`-F` is not a delta.** `build.py -F` is an explicit set; `+name` words add to a base (`build/bazel/build.py:76-80`). And it works because each feature is a `bool_flag` + `config_setting` (`build/bazel/settings/BUILD.bazel:17-23`): a loaded constant list cannot be overridden per invocation, so the flags must stay. | `extensions.md:127` |
| C6 | **Extension table lists things that do not exist yet** as if stage 0 moved them: `stdio`, `time`, `random`, `stream`, `h2`/`h3`/`http1`, `quic`. There is no QUIC code in this tree (no crate under `rust/crates/`; `quic = ["tls"]` gates nothing, `rust/Cargo.toml:80`; its only effect is building AWS-LC's ssl, `build.zig:81,135`). Stage 0 can only wrap what exists (section 2.1). | `extensions.md:198-219`, `impl/01:8-24` |
| C7 | **Order rule vs today's teardown.** "Teardown is the reverse of the manifest" with `fs` before `loop` and `isolate` last. Today: children and snapshots first, then the whole Rust side in one `detach`, then fs grants, scope states, contexts, graphs (`src/api/host.zig:311-375`). The Rust side is one `HostState` dropped by one call (`rust/crates/origine_api/src/lib.rs:108-120`), so Rust extensions cannot interleave with Zig ones. | `extensions.md:169` |

### 1.2 Gaps against the code

| # | Gap | Evidence |
| --- | --- | --- |
| G1 | **The crate split is not a file move: the modules are cyclic.** `io.rs` uses `net`, `stream`, `udp`, `conn`, `sub` (`io.rs:22-28`; the `Io` class owns `io.tcp` / `io.udp`); `conn.rs` uses `io`, `net`, `sub` (`conn.rs:29-32`); `stream.rs` uses `fs::{AllocRead, ReadInto}` and, under `cfg`, `tls::PullTlsStream` (`stream.rs:18,72-83`); `net.rs`'s `Endpoint` has a `Tls` variant holding an `origine_tls::TlsStream` (`net.rs:30-45`); `host.rs` uses `conn`, `sub`, `io`, `channel` (`host.rs:25-28,103,589-591`); `fields.rs` and `h2.rs` call `http::h2_error` (`fields.rs:57`, `h2.rs:35-39`); `dns.rs` uses `tls::RootPki` (`dns.rs:276,307`). `loop` / `stream` / `net` as three crates and `h2` / `http` as two needs a redesign of those types, which stages 2 to 5 do anyway. |
| G2 | **`needs` is a host-time predicate, not a build-time one.** `Needs::{Runtime, AsyncFs}` (`native.rs:29-36`) is evaluated per host in `installRustNatives` (`host.zig:403-422`). "An extension is present or it is not" (`impl/00-conventions.md:10`) loses `Config.runtime == null` (no `api.io`, basic API: `host.zig:690`, `index.js:88-89`) and `fs.async`. It is uniform per namespace (30 `fsAsync` natives `async_fs`; every `io`/`net`/`tls`/`http`/`dns` native and class `runtime`; `channel` none), so it can move from the native to the namespace, but it cannot vanish in stage 0. |
| G3 | **The "unlisted native" check as designed does not work.** `extension!` as `macro_rules!` cannot see constants it was not given, and cannot build `NATIVE_BUNDLED_ROOTS` from `bundled_roots` (no ident concatenation). A `#[test]` in the expansion never runs under Bazel: crates that link V8 have no runnable test (`rust/crates/origine_api/BUILD.bazel:6,33-41`: "lint-only … never run"), which also means today's source-scanning test (`registry.rs:265-300`) is not run there. |
| G4 | **Macro output hard-codes `::origine_api::`** (`origine_api_macros/src/native.rs:216-316`, `class.rs:205-278`, `derive.rs:64-70`; `extern crate self as origine_api`, `lib.rs:17`) and emits `pub(crate)` constants (`native.rs:310`, `class.rs:276`). Extension crates need the support crate under that exact name, or the macros change. |
| G5 | **Rust extensions need a Zig face.** `Host.Config` is the Zig embedder API (`host.zig:138-157`); ceilings (`NetConfig`, `FsConfig`, `RuntimeConfig`, `host.zig:72-116`), shell flags (`main.zig:67-107`) and std sources (`@embedFile`, `src/api/std/*.zig`) are Zig. "Rust exports its std through `origine_ext_std_count/get`" and "ceiling serialized by the Zig descriptor's `ceiling` type" already imply a Zig descriptor per Rust extension; the docs never say so. |
| G6 | **Snapshot interaction is under-specified.** Today the init snapshot carries the glue bundle (`src/api/glue.zig:31-35,106`) and std natives built over rebind markers (`binding.zig:104-116`), with external references derived from `host.modules` in order (`host.zig:626-641`), capped at 32 modules with natives (`binding.zig:107`, `init_loader.zig:101`). Rust natives are never in a snapshot (`index.js:54-56`). The docs say "collect std" but not: who owns the external-reference order, what an extension may do before restore, or the 32 cap. |
| G7 | **"The manifest hash joins the fingerprint" is the wrong key.** The key already hashes the executable's path, size and mtime plus every `host.modules` id and source (`init_cache.zig:122-145`), so a different build is already a different key. What is *not* covered is the per-host subset (`Host.Config.extensions`) beyond its std modules. |
| G8 | **No realm-release hook into Rust.** Rust state is owned per `ScopeKey` = address of the Zig `ScopeState` (`native.rs:153-163`; `host.rs:213,243,444`). Scope disposal runs `Host.release` in Zig only (`host.zig:509-515`); I found no call into Rust, and a `ScopeState` address can be reused (`host.zig:539`). A per-realm extension state needs an explicit hook. |
| G9 | **`slots: Vec<Option<Box<dyn Any>>>` indexed by manifest position** needs each extension to know its index. It is not a compile-time constant across crates. Also `drop_all` clears feature state in a specific order *before* cancelling runtimes (`host.rs:526-555`); hooks must reproduce it. |
| G10 | **`requires` is single-valued in the Bazel check.** `implies = {feature: info["requires"][0] …}` (`src/BUILD.bazel:85`; `zig_options.bzl:34-36`). `quic` (net, tls) and `http` (stream, +1 protocol) need lists. |
| G11 | **`networking` pseudo-feature**: `origine_transport` is shared by tls/http/dns through a hand-made group (`settings/BUILD.bazel:26-29`, `features.bzl:50`, `origine_api/BUILD.bazel:23`). The proposal does not mention it; it disappears only once dependencies hang off extension targets. |
| G12 | **`#[cfg(ext = "tls")]` via `--cfg`** needs the same flag from Cargo (through `rust/scripts/cargo-env.py`, i.e. `RUSTFLAGS`, which rebuilds every crate) and Bazel, plus a `check-cfg` declaration or `unexpected_cfgs` fails clippy `-D warnings` (only `origine_alloc/build.rs:10` declares one today). Cargo's own weak dependency features do this without a custom cfg. |
| G13 | **`process_init` for TLS has nothing to move**: the provider is built per config (`origine_tls/src/config.rs:49,97`), not installed process-wide. |
| G14 | **Std module ownership changes behaviour.** `origine:@std/dns/presets` and `origine:@std/net` are embedded whatever the features (`std/modules.zig:7-17`, `std/dns.zig:5-7`, `std/net.zig:5-7`). Owned by `dns` / `net`, they vanish in builds without those. Acceptable, but it is a (non-default-build) change. |
| G15 | **`Config.modules` is used by tests to inject modules** (`src/tests/managed/api.zig:55`, `native_snapshot.zig:73`). Its replacement (`Config.extensions` accepting a test extension) must exist before it is deleted. |

### 1.3 Risks

- **Churn on code about to be rewritten** (accepted by the owner's decision, limited by the coarse granularity). Splitting `origine_api` into ~10 crates now moves `io.rs`, `stream.rs`, `net.rs`, `tls.rs`, `http.rs` that stages 2-5 replace. It buys nothing for "removing an extension removes code": optional deps + `cfg` already do that (`origine_api/Cargo.toml:12-27`, `BUILD.bazel:14-23`).
- **Build time / battery.** The split itself costs seven full Rust rebuilds (steps 10-16) and a rename of `origine_api` touches every `#[native]` expansion; afterwards builds are faster (parallel leaves, smaller incremental units).
- **Lazy data property + frozen `api`** is unverified (flagged in `impl/01:57`); irrelevant to stage 0 if C1 is resolved as below.
- **Descriptor drift** between the Zig and Rust halves of one extension, and between the manifest's `KNOWN` and descriptors, unless one side is checked from the other.

## 2. Revised design

Principle: **stage 0 introduces the descriptor, the manifest, the generic host loops and one crate per
extension. No surface change, no new generator.**

**Owner decision (2026-11-14): `origine_api` is split into one crate per extension in stage 0**, at the
granularity of the stage-0 extensions below (not the finer `loop` / `stream` / `net` / `h2` list of
`impl/01-extensions.md:8-20`, which stages 2-5 reach when they rewrite that code). This report had recommended
splitting later; sections 2.9 and 3 are written for the decision.

The owner's reasons: **crates compile in parallel**, and **responsibility is clearer and more modular** (a crate
boundary is enforced by the compiler; a module boundary inside `origine_api` is not, which is how the cycles of
G1 grew). What the stage-0 layout gives for each:

- Parallelism: the dependency graph is `origine_ext` -> `origine_ext_io` -> { `fs`, `tls`, `http`, `dns` }, with
  `channel` beside `io`. The four leaves (about 2,700 of `origine_api`'s 11,300 lines, with the engine crates
  `origine_tls`, `origine_h2`, `origine_dns` behind them) build in parallel; `origine_ext` then `origine_ext_io`
  (about 4,300 lines plus the runtime table) is a serial spine every leaf waits for. Splitting that spine into
  `loop` / `stream` / `net` is what stage 2 buys.
- Incremental builds: an edit in `http.rs` or `dns.rs` recompiles one leaf crate and relinks, not the whole
  API crate, which is the larger gain day to day.
- Modularity: each leaf may use only what `origine_ext` and `origine_ext_io` export, so E1-E9 are one-time
  costs that then stay cut. The remaining exception is E4.

### 2.1 Extensions of stage 0 (what exists today)

Canonical order (also init order). `R` = has a Rust half.

| Extension | Lang | Namespaces (`native.*` today) | Std modules | Requires | Optional | Host-time condition | Native deps |
| --- | --- | --- | --- | --- | --- | --- | --- |
| core (not an extension) | Zig | `bind`, `addr`, `errno`, `detail` (`host.zig:679-689`) | `errors`, `errno`, `text`, `data`, `quansync`, `debug` | | | | V8 |
| `host` | Zig | `env`, `threading`, `snapshot` (`host.zig:740-760`) | | | | | |
| `graph` | Zig | `graph`, `context` (one object, `host.zig:766-818`) | `graph` | | | | |
| `typescript` | Zig (calls `origine_oxc` over its own C ABI; no Rust `Extension`) | | `transformer/oxc` (`std/transformer/oxc.zig:8`) | `graph` | | | `origine_oxc` |
| `fs` | Zig+R | `fsRequest`, `fsRequestAsync`, `fsAsyncClosed`; R: `fsAsync` | `fs`, `io` | R half: `io` | | `Config.fs`; `fsAsync`: `runtime` and `fs.async` | |
| `io` | R | `io`, `net` (loop, stream, listener, udp classes) | `net` | | `tls` | `Config.runtime` | `io_native` |
| `tls` | R | `tls` | | `io` | | `Config.runtime` | `origine_tls`, `origine_transport`, AWS-LC |
| `http` | R | `http` (h2.rs, http.rs, fields.rs) | | `io` | `tls` | `Config.runtime` | `origine_h2`, `origine_transport`, nghttp2 |
| `dns` | R | `dns` | `dns/presets` | `io` | `tls` | `Config.runtime` | `origine_dns`, `origine_transport` |
| `channel` | R | `channel` | | | | | |
| `isolate` | Zig | `isolate` | | `channel`, `host` | | `Config.isolates` | |

`io` is one extension owning two namespaces (agreed with the API-shape session): `io.rs`, `conn.rs`, `sub.rs`,
`net.rs`, `stream.rs`, `udp.rs` and `sockstream.rs` are mutually dependent (G1) and become one crate.
`quic`, `h3`, `http1`, `stdio`, `time`, `random`, `stream`, `loop` are added by the stage that writes them.
The `quic` build flag is deleted in stage 0 (it gates no code) and returns with stage 4.

### 2.2 The descriptor

**Every extension has a Zig descriptor** (the host is Zig); a Rust-backed one also has a Rust descriptor for
what only Rust knows. The two are matched by `name`.

```zig
// src/ext/ext.zig
pub const Extension = struct {
    name: []const u8,
    requires: []const []const u8 = &.{},
    optional: []const []const u8 = &.{},
    /// Namespaces installed into the glue's `native` object (stage 6: into `api`).
    namespaces: []const Namespace = &.{},
    std: []const module_api.Module = &.{},          // src/api/module.zig:19-27, unchanged
    /// Null: always. Else whether this host has the extension (today's `needs`, `host.isolates == null`, ...).
    available: ?*const fn (*const Host) bool = null,
    hooks: Hooks = .{},
    flags: []const Flag = &.{},                     // `--net-connect=` (main.zig:86-107)
    rust: bool = false,                             // has a Rust `Extension` of the same name in the registry
};
pub const Namespace = struct {
    name: []const u8,
    /// Zig natives: builds the object for one realm (a `binding.object` table, binding.zig:756). Null: Rust only.
    build: ?*const fn (binding.Env, *ScopeState) anyerror!v8.Object = null,
    /// Rust natives whose path is `<rust>.<fn>` are merged in (keys disjoint, checked). Null: Zig only.
    rust: ?[]const u8 = null,
    available: ?*const fn (*const Host) bool = null, // `fsAsync`: runtime and fs.async
};
pub const Hooks = struct {
    host_init: ?*const fn (*Host) anyerror!void = null,
    realm_release: ?*const fn (*Host, *ScopeState) void = null,
    host_deinit: ?*const fn (*Host) void = null,
};
```

Deferred fields, added by the stage that needs them: `kinds` (stage 2), `errors` and `abi` (stage 1),
`ceiling` as a typed `Config.ceiling.<name>` (stage 2/3; stage 0 keeps `Config.fs/net/runtime/isolates` and
`origine_api_cfg`, `lib.rs:146-172`, `host.zig:455-468`), `provides`/`slots` (stage 2, first slot is
`stream::KIND`), `poll` on the Zig side (stage 2; `Host.settle` is unchanged in stage 0).

```rust
// rust/crates/origine_ext/src/ext.rs
pub struct Extension {
    pub name: &'static str,
    pub natives: &'static [RawNative],          // namespace comes from `path`, as today (host.zig:423-426)
    pub hooks: Hooks,
}
pub struct Hooks {
    pub process_init: Option<fn()>,
    pub state_new: Option<fn() -> Box<dyn Any>>,            // fills HostState.slots[index]
    pub configure: Option<fn(&mut HostState, &OriginCfg)>,  // lib.rs:146-172, split per extension
    pub tick: Option<fn(&mut HostState) -> Vec<Pending>>,   // io only: tick_all + step_draining (host.rs:347-380)
    pub wait: Option<fn(&mut HostState, Option<Duration>)>, // io only: host.rs:410
    pub deliver: Option<fn(&mut v8::PinScope<'_, '_, ()>) -> usize>,   // host.rs:589-591
    pub work: Option<fn(&HostState) -> usize>,              // host.rs:386-401
    pub realm_release: Option<fn(&mut HostState, ScopeKey)>,
    pub state_drop: Option<fn(&mut HostState)>,             // phase 1 of host.rs:526-555: release V8 Globals
    pub shutdown: Option<fn(&mut HostState)>,               // phase 2, io only: cancel and drain runtimes
}
```

`RawNative` loses `needs` (it moves to the Zig `Namespace.available`); `enum Needs` and
`ORIGINE_API_NEEDS_*` (`origine_api.h:39`) go.

### 2.3 `extension!` and the registry

- `extension!` is a **proc macro in `origine_api_macros`** (it already has the name mangling:
  `NATIVE_<UPPER>` `native.rs:284`, `CLASS_<UPPER_SNAKE>` `class.rs:105,249`). Input: `name`, `natives: [fn
  names and class types]`, `hooks`. Output: `pub static EXTENSION: Extension`.
- **Unlisted native = compile error, in every build**: `#[native]` and `#[class]` emit their constant with
  `#[deny(dead_code)]`. The constants are `pub(crate)`; one that no `extension!` references is dead code. This
  replaces `registry.rs:265-300` and needs no test binary. Not compiled here: step 1 starts by confirming the
  lint fires on a proc-macro-emitted constant. If it does not, the same check goes into
  `rust/scripts/check-natives.py`, which already parses these sources in `check-contracts`
  (`docs/contracts.md:152-155`).
- **The registry is hand-written once per extension, never per build**, mirroring `src/ext/index.zig`:

```rust
// rust/src/extensions.rs (the root crate `origine_native`, which depends on every extension crate)
pub static EXTENSIONS: &[&Extension] = &[
    &origine_ext_io::EXTENSION, &origine_ext_fs::EXTENSION,
    #[cfg(feature = "tls")] &origine_ext_tls::EXTENSION,
    #[cfg(feature = "http")] &origine_ext_http::EXTENSION,
    #[cfg(feature = "dns")] &origine_ext_dns::EXTENSION,
    &origine_ext_channel::EXTENSION,
];
```

  The support crate cannot see the extension crates, so the registry and every host-level C entry point
  (`origine_api_attach_isolate`, `_detach_isolate`, `_configure`, `_poll`, `_has_work`, `_pollable`, `_wake`,
  `_natives_count/get`; `lib.rs:77-242`, `registry.rs:189-220`) move to the root crate (`rust/src/api.rs`) and
  call `origine_ext::host::*` with `&EXTENSIONS`.

  `origine_api_natives_count/get` stay (`registry.rs:189-220`) and iterate the flattened list; a second pair
  `origine_api_ext_count/get(index, *{name, first_native, native_count})` lets Zig match halves by name.
- Checks without a generator: path uniqueness and "every native's namespace is declared by the Zig half of its
  extension" run in `Host.create` under `std.debug.runtime_safety` and in one managed test;
  `rust/scripts/check-natives.py` (contracts surface B, `docs/contracts.md:152-155`) keeps the glue cross-check.
- No generated `extensions.rs`, no `enabled.zig` generator: the enabled set reaches Rust as Cargo features and
  Zig as `origine_config` booleans, both of which exist (`rust/BUILD.bazel:30-31`, `src/BUILD.bazel:78-86`,
  `build.zig:54-59`).

```zig
// src/ext/index.zig: the tree's extensions in canonical order; a disabled one is not imported, so not compiled.
const on = @import("origine_config");
pub const all = .{ host, graph } ++ opt(on.typescript, "typescript/ext.zig") ++ .{ io, fs } ++
    opt(on.tls, "tls/ext.zig") ++ opt(on.http, "http/ext.zig") ++ opt(on.dns, "dns/ext.zig") ++ .{ channel, isolate };
/// Names of everything in the tree, enabled or not: lets the host refuse a disabled namespace by name.
pub const known = [_][]const u8{ "host", "graph", "typescript", "io", "fs", "tls", "http", "dns", "channel", "isolate" };
comptime { ext.checkOrder(all); }   // requires satisfied and earlier; Rust-backed ones contiguous (2.6)
```

(Zig needs literal import paths, so `opt` is written out as `if (on.tls) .{@import("tls/ext.zig").extension} else .{}`.)

### 2.4 The manifest

`build/extensions.bzl`, a plain literal, replacing `FEATURES` (`build/bazel/features.bzl:8-29`; `COMPRESSION`
stays there):

```python
# The default build. A set, not an order: order is the tree's (src/ext/index.zig, registry.rs).
EXTENSIONS = ["typescript", "tls", "http", "dns"]          # optional ones; the rest are always on in stage 0
KNOWN = {
    "typescript": {"doc": "...", "requires": ["graph"], "cargo": ["typescript"], "native_deps": []},
    "tls":  {"doc": "...", "requires": ["io"],  "cargo": ["tls"],  "native_deps": ["//lib/aws-lc:aws_lc_crypto"]},
    "http": {"doc": "...", "requires": ["io"],  "cargo": ["http"], "native_deps": ["@origine_nghttp2//:nghttp2"]},
    "dns":  {"doc": "...", "requires": ["io"],  "cargo": ["dns"],  "native_deps": []},
}
```

Mandatory extensions (`host`, `graph`, `fs`, `io`, `channel`, `isolate`) become optional one by one as
later stages cut their cross-references; each then gets a `KNOWN` entry.

**Manifest is a set; order is canonical in the tree.** A user toggling a line cannot produce a wrong order, and
the "listed after it" error class does not exist.

Consumers:

| Consumer | How | Change from today |
| --- | --- | --- |
| Bazel flags | `settings/BUILD.bazel` declares a `bool_flag` + `<name>_on` per `KNOWN` key, default `name in EXTENSIONS` (today `True`, `settings/BUILD.bazel:17-23`) | default from the list |
| Bazel deps | `if_ext(name, value)` (the renamed `if_feature`, `features.bzl:48-55`); `_NATIVE_DEPS` adds `if_ext(n, KNOWN[n]["native_deps"])` for each `n` (replaces the hand-written tail of `src/BUILD.bazel:163`); the root's `deps` add `if_ext(n, ["//rust/crates/ext/" + n])` and its `crate_features` loop over `KNOWN[n]["cargo"]` (`rust/BUILD.bazel:30-36`); the `networking` group (`settings/BUILD.bazel:26-29`) goes, `origine_transport` being a plain dep of the crates that use it | loops instead of one line per feature |
| Bazel check | `zig_options(implies = …)` takes a list per option (`zig_options.bzl:34-36`, `src/BUILD.bazel:85`); message `quic requires tls` | multi-valued |
| Zig | `origine_config.<name>: bool` as today, generated from the flags (`src/BUILD.bazel:78-86`) | none |
| `build.py` | `load_literal(…, "KNOWN")` and `EXTENSIONS` (`model.py:56-58`) | file and names |
| `build.zig` | Retired at the Bazel cutover; until then it only serves `test`, `check*`, `build-v8`, `v8-dev`, `patch-v8` (`docs/bazel-migration-progress.md:211`). No mirror file: its per-feature lines (`build.zig:32-47,55-59`) collapse into one table constant of the `KNOWN` names, and `check-contracts` fails when that table and `KNOWN` differ | one table, checked, deleted with `build.zig` |
| Cargo | `--no-default-features --features <list>` as today (`rust/build.zig:58`); `[features]` of the root (`rust/Cargo.toml:71-80`) are the only place an extension is switched: `tls = ["dep:origine_ext_tls", "origine_ext_io/tls", "origine_ext_dns?/tls", "origine_ext_http?/tls"]`, `http = ["dep:origine_ext_http"]`, `dns = ["dep:origine_ext_dns"]`. Hand-written (one line per extension, when it is created), checked against `KNOWN[n]["cargo"]` by `check-contracts`. `origine_api/Cargo.toml:21-27` is deleted with the crate | one feature list instead of two |

**Removing an extension removes code and deps** because the only edge to its crate is the root's optional
dependency: the extension crate (and the engine crate and C library only it uses) is a dep of the root under
`if_ext` / `dep:`, its natives enter the registry under one `cfg` in `rust/src/extensions.rs`, and its Zig
descriptor is not imported. `quic` (stage 4) is then `rust/crates/ext/quic` + `"native_deps": ["@ngtcp2//…"]`
and one `KNOWN` entry.

**Optional peers** (`io`/`http`/`dns` using `tls`: `net.rs:36-45`, `sockstream.rs:95`, `dns.rs:40,216-222`):
Cargo weak features, not a custom `--cfg` (G12). The peer crate has `tls = [...]`, the root's `tls` feature
turns it on (`origine_ext_dns?/tls`), and Bazel passes `crate_features = if_ext("tls", ["tls"])` to that crate.
The `#[cfg(feature = "tls")]` lines stay inside `origine_ext_io` and `origine_ext_dns`; they are the only
`cfg(feature)` left in the extension crates. The declared `optional` list is what `check-contracts` compares
these against. Slots (`stream::KIND` in stage 2, `dns::TRANSPORT` in stage 5) remove them.

### 2.5 Lifecycle in stage 0

```
process   process_init      Rust: a Once at the first attach (lib.rs:77), registry order. No user today (G13).
snapshot  std collection    Host.modules = core std ++ each enabled extension's `std`, canonical order.
host      Host.create       modules built; Zig host_init hooks; the Rust side is NOT attached yet (see below)
realm     Host.install      unchanged: glue_script.ensure, then `native.bind` -> generic bindNamespace
run       origine_api_poll  host::turn: `tick` hooks, completions, `deliver` hooks; live_items = completions + `work` hooks
realm     Host.release      Zig realm_release hooks (reverse), then origine_api_realm_release(isolate, key)
host      Host.destroy      section 2.6
```

- **`bindCapability` becomes `bindNamespace(state, call, name, native)`**: find the extension whose namespace
  list has `name`; not compiled (in `index.known`, not in `index.all`) or `available` false ->
  `error.PermissionDenied` (today's result: `host.zig:820,845-848`); else for each namespace of that
  extension: `build` the Zig object and `binding.set` it, then if `rust != null` `ensureRust` +
  `installRustNatives` (`host.zig:402-436`, minus the `needs` switch). The `switch` of `host.zig:738-854`
  becomes the extensions' `build` functions. The glue's `Module` enum (`glue.zig:21`), `needs`, `late`,
  `rustNamespaces` (`index.js:52-56`) stay until the glue goes.
- **`ensureRust` stays lazy in stage 0.** Attaching in `Host.create` is impossible as written (there is no
  isolate argument: `host.zig:303-307`; attach needs one, `host.zig:441`) and would attach Rust in hosts that
  only use `api.host`, which the current code avoids on purpose (`host.zig:446-447`). Move it to an eager attach
  in stage 2, when `loop` is always present. `attachChannels` (`host.zig:448-452`) stays as `channel`'s bind.
- **Rust state**: `HostState.slots: Vec<Option<Box<dyn Any>>>`, one per entry of `EXTENSIONS`; each extension
  has `static SLOT: OnceLock<usize>` set when the registry is first walked, and typed accessors
  `host.ext::<T>(&SLOT)` / `ext_mut`. Moves out of `HostState`: `http`, `h2_hubs`, `next_h2_hub` (http);
  `js_streams` (net); `chan_waits`, `identity`, `port_factory` (channel); `hubs`, `next_hub`, `events`,
  `refill`, `idle`, `closings`, `ceiling`, `net`, `runtimes`, `timers` (io); `fs`, `grants` (fs)
  (`host.rs:113-155`). Stays:
  `pending`, `completions`, `wake`, `classes`, `isolate`, `slots`. With the split every feature field moves:
  the support crate cannot name `Conn`, `Hub`, `HttpState` or `channel::Wait` (section 2.9).

### 2.6 Order, dependencies, teardown

- `requires` is checked at comptime over `index.all` (`ext.checkOrder`): each required name is enabled and
  earlier. A violated requirement is a compile error naming both; Bazel/`build.py` report it earlier from
  `KNOWN` (`model.py:70-77` already does).
- **Rust-backed extensions are contiguous** in the canonical order; Zig-only ones are before (`host`, `graph`)
  or after (`isolate`). That makes "reverse order" true with one Rust detach:

```
Host.destroy:  Zig-only after Rust, reverse     isolate: children terminate/join, snapshots   (host.zig:313-320)
               Rust block                        origine_api_detach_isolate -> drop_all:
                                                   1 `state_drop` in reverse (channel, dns, http, tls, fs, io)
                                                   2 core: pending, classes, completions
                                                   3 `shutdown` in reverse (io: cancel, drain <= 2000 turns)
                                                   4 core: pending again                       (host.rs:526-555)
               Zig halves of Rust-backed, reverse   fs: grants, async requests                (host.zig:322-332)
               core                              scope states (module states reverse creation, host.zig:599-612)
               Zig-only before Rust, reverse     graph: contexts, handlers, graphs, code caches (host.zig:348-372); host
```

  Two phases because today's `drop_all` releases every V8 `Global` and clears `pending` and `completions`
  *before* it cancels and drains the runtimes, then clears `pending` again (`host.rs:527-555`); one reverse
  pass would drain before `pending` is cleared. `channel` is last in the Rust block because `isolate` requires
  it; `release_owned` (`host.rs:540`) only needs the isolate alive, so running it first is safe.
- Namespace dependency = extension dependency: a namespace is owned by one extension; `tls` taking a stream is
  `tls requires io` (stage 2: `stream`); `http` needing a protocol is `http::PROTOCOL` with a build check "at
  least one provider enabled" (stage 5).

### 2.7 Per-realm state, snapshot, restore

- **Three state scopes.** Process: statics set in `process_init`. Host (= isolate): Zig fields of `Host` moved
  into the extension's `State` (stage 0 may leave them as fields and only route teardown through hooks); Rust
  `HostState.slots`. Realm: Zig `ScopeState` (`host.zig:159-165`) keeps `module_states`; Rust keeps maps keyed
  by `ScopeKey` and **must** get `realm_release(key)` when a scope is released (G8). Class templates are per
  isolate (`class.rs:158-209`), their functions per realm (`class.rs:292`); unchanged.
- **What an extension contributes to a snapshot: its std modules, nothing else.** Their native callbacks join
  `externalReferences` in (extension order, module order, callback order) (`host.zig:626-641`). Namespaces and
  classes are bound only after restore, never serialized (as Rust natives are today). `host_init` must not
  create V8 handles (it runs before any realm exists, and a snapshot-building host calls `attach` with
  `snapshotting = true`, `host.zig:650-653`).
- The rebind marker of a module is its **index in `host.modules`**, and a module with natives at index 32 or
  more is silently left without natives in a snapshot (`binding.zig:107`, `init_loader.zig:94-101`). Today there
  are 12 modules; `ext.stdModules` asserts at comptime that every module with `bindings` is below the cap.
- **Snapshot key**: add the names of the host's enabled extensions to `engineKey` (`init_cache.zig:122-145`).
  The compiled set is already covered by the executable's identity (G7).
- Stage 0 leaves the glue bundle in the init snapshot (`glue.zig:94-108`). The end state (stage 6) is in
  section 5, item 5.

### 2.8 How an extension declares things, by stage

| Thing | Stage 0 | Later |
| --- | --- | --- |
| natives (Rust) | `#[native(path = "ns.fn", side_effect, promise)]` + listed in `extension!` | unchanged; path is the `Op` name |
| natives (Zig) | `Namespace.build` returning a `binding.object` table over `*ScopeState` | first parameter becomes the extension's `*State` (stage 2) |
| classes | `#[class(path = "ns.Class")]`, listed in `extension!` (installer native, `class.rs:276`) | `kinds` with teardown and dispose kind (stage 2) |
| std modules | `.std` in the Zig descriptor (`Module { id, source, bindings }`); JS moves to `src/ext/<name>/std/` | `pure(table)` bindings only (stage 6) |
| error kinds | none: errno stays (`errno_codes.zig`) | `errors: [Kind { context type }]` on the Rust/Zig half; one generated `Kind` enum over **all** extensions in the tree, complete in every build (stage 1) |
| abi enums | none | `abi` list -> `origine:@std/abi` generator (stage 1) |
| ceiling / flags | `flags` only for `net` (`--net-connect`, `--net-listen`); `Config` fields unchanged | `Config.ceiling.<name>`, `origine_ext_configure(isolate, name, ptr, len)` with an `extern struct` per ceiling in `origine_api.h` |

### 2.9 Crates of stage 0 and the edges the split cuts

Directory `rust/crates/ext/<name>/`, package `origine_ext_<name>`. `members = ["crates/*"]`
(`rust/Cargo.toml:5`) would take `crates/ext` itself as a member: list `"crates/ext/*"` and exclude `crates/ext`.

| Crate | Made from (`rust/crates/origine_api/src/`) | Depends on |
| --- | --- | --- |
| `origine_ext` (support) | `native.rs`, `class.rs`, `gc.rs`, `decode.rs`, `encode.rs`, `pinned.rs` (+ `ReadInto`, `AllocRead` from `fs.rs:370-420`), `sys.rs`, `abi_gen.rs`, `ext.rs`, and from `host.rs`: `Pending`, completions, wake, `classes`, `slots`, `poll`/`turn` as loops over hooks | `origine_api_core`, `origine_api_macros`, `v8` |
| `origine_ext_io` | `io.rs`, `conn.rs`, `sub.rs`, `net.rs`, `stream.rs`, `udp.rs`, `sockstream.rs`, and from `host.rs` the runtime table (`RuntimeEntry`, `create_runtime`, `start`, timers, `begin_close`, `step_draining`, `tick_all`, `wait`, `live_items`'s runtime sum: `host.rs:84-103,213-440`) | `origine_ext`, `origine_io`; feature `tls`: `origine_tls`, `origine_transport` |
| `origine_ext_fs` | `fs.rs`, and from `host.rs` the grants (`GrantRecord`, `FsConfig`, `grant`, `prepare_grant`, `register_grant`: `host.rs:77-81,444-490`) | `origine_ext`, `origine_ext_io`, `origine_api_fs` |
| `origine_ext_tls` | `tls.rs` minus the three stream classes | `origine_ext`, `origine_ext_io` (feature `tls`), `origine_tls` |
| `origine_ext_http` | `http.rs`, `h2.rs`, `fields.rs` | `origine_ext`, `origine_ext_io`, `origine_h2`, `origine_transport` |
| `origine_ext_dns` | `dns.rs` | `origine_ext`, `origine_ext_io`, `origine_dns`, `origine_transport`; feature `tls`: `origine_ext_tls` |
| `origine_ext_channel` | `channel.rs`, `message.rs`, the C exports `origine_api_channel_close` / `origine_api_stash_discard` (`lib.rs:257-258`) | `origine_ext` |
| `origine_native` (root) | `rust/src/lib.rs` + `extensions.rs`, `api.rs` (C entry points) | all of the above, `origine_repl`, `origine_alloc`, `origine_oxc` |

`typescript` has no crate of its own in `origine_api` today: it is `origine_oxc` behind the root's feature
(`rust/Cargo.toml:74`, `rust/src/lib.rs:12-13`) and stays so; `rust/crates/ext/typescript` would be an empty wrapper.

Edges to cut, each inside the single crate first (so every step compiles), then the crate is peeled off:

| # | Edge today | Cut |
| --- | --- | --- |
| E1 | `host.rs` names `Conn`, `io::Closers`, `sub::{Events, Hub, Idle}` and calls `channel::service`, `sub::refill`, `sub::deliver_all`, `channel::release_owned` (`host.rs:25-28,100-103,133-146,540,589-591`) | Runtime table and hubs move to `io`'s slot; channel waits to `channel`'s. `turn` becomes: every `tick` hook, completions, every `deliver` hook; `poll`'s blocking wait is `io`'s `wait` hook; `live_items` = completions + sum of `work` hooks; `drop_all` = `state_drop` hooks in reverse, then pending and completions. |
| E2 | A draining runtime holds fs grants and releases them after its tasks are gone (`host.rs:84-99`, `RuntimeEntry.held`) | `origine_ext_io` exposes `trait RuntimeGuest { fn drained(&self) }` registered per runtime; `fs` registers its grants. `io` never names a grant. |
| E3 | `stream.rs` and `tls.rs` use `fs::{AllocRead, ReadInto}` (`stream.rs:18`, `tls.rs:25`) | Move both types to `origine_ext::pinned`: they are results over pinned stores, not fs logic. |
| E4 | `io` <-> `tls`: `stream.rs:72-83` and `sockstream.rs:97` build and unwrap `tls::{TlsStreamUnshaped, PullTlsStream, EventTlsStream}`; `net.rs:36-45` holds an `origine_tls::TlsStream`; `tls.rs:23-30` uses `conn`, `net`, `stream`, `sockstream` | The three TLS stream classes (`tls.rs:364-551`) move into `origine_ext_io` behind its `tls` feature, next to `Endpoint::Tls`; their paths stay `tls.*`, so they are still installed under `native.tls` (the namespace comes from the path, `host.zig:423-426`). `origine_ext_tls` keeps the configuration classes and the `client` / `server` natives and depends on `io`, one way. This is the one place where a crate lists natives of another extension's namespace; it ends in stage 2 with `stream::KIND` and one stream class. Designing that slot in stage 0 instead would mean writing the stage-2 stream model now. |
| E5 | `dns.rs:276,307` uses `tls::RootPki`, `tls::tls_error_of` | Optional dependency of `origine_ext_dns` on `origine_ext_tls` (weak feature); `RootPki` and `tls_error_of` become `pub`. |
| E6 | `h2.rs`, `http.rs` use `io::{Closable, Io, IoCore}`, `sockstream::{StreamArg, Under}`, `stream::resolved` (`h2.rs:29-31,578`) | Plain dependency on `origine_ext_io`; those items become `pub`. |
| E7 | `origine_api_configure` fills the io ceiling, fs root and net rules in one function (`lib.rs:146-172`) | Stays one C function (root crate) that calls each extension's `configure` hook with the same `OriginCfg`. |
| E8 | Macro output names `::origine_api::` (G4) | The macros emit `::origine_ext::`; the support crate has `extern crate self as origine_ext`. |
| E9 | `pub(crate)` items used across the new boundaries (about 60 `crate::<module>::` uses outside `registry.rs`) | `pub`, with `#[doc(hidden)]` where they are not meant as API. |

Build-file fallout: a `BUILD.bazel` per crate (no `rust_test`: they link V8, `origine_api/BUILD.bazel:6`);
`rust_opt("<crate>")` entries and the `opt-level = 3` overrides of `rust/Cargo.toml:99-100` for
`origine_ext` and `origine_ext_io` at least; `build/bazel/sync-rust-deps.py` regenerates
`rust_dependencies.bzl`; `rust/src/lib.rs:3` re-exports each extension crate so their `no_mangle` items reach
the archive; `origine_api.h` stays one header, with `abi_signatures` (`lib.rs:247-261`) split between the root
and `origine_ext_channel`; `docs/contracts.md` surfaces B and C name the new paths.

## 3. Stage-0 migration

Each step builds and passes the existing tests on its own. Steps 1-9 put the descriptors, hooks and manifest
in place inside `origine_api`; steps 10-16 are the crate split, which needs the hooks of step 5. Build cost:
1, 4, 5 are Rust-only edits in `origine_api`; 2, 3, 6 Zig-only; 7, 8 build files only; 10-16 each recompile the
Rust side once.

| # | Step | Files | Tree stays working because |
| --- | --- | --- | --- |
| 1 | Rust descriptor in place. Add `ext.rs` (`Extension`, `Hooks`), `extension!` in the macros crate; one `EXTENSION` per extension (`fs`, `io` = `io.rs`+`net.rs`+`stream.rs`+`udp.rs`+`conn.rs`+`sub.rs`+`sockstream.rs`, `tls`, `http` = `http.rs`+`h2.rs`+`fields.rs`, `dns`, `channel`); `NATIVES` becomes the flattening of `EXTENSIONS`; `#[deny(dead_code)]` on the generated constants; delete the scanning test. | `rust/crates/origine_api/src/{ext.rs (new), registry.rs, *.rs}`, `rust/crates/origine_api_macros/src/{lib.rs, native.rs, class.rs, extension.rs (new)}` | `origine_api_natives_count/get` return the same entries in the same order |
| 2 | Zig descriptor type and index, describing today's code without moving it. | `src/ext/ext.zig`, `src/ext/index.zig` (new); descriptors initially next to the code: `src/api/{env,threading,snapshot,fs,graph,context,isolate}.zig` export their namespace `build` fn | additive |
| 3 | `Host.modules` from descriptors: `Config.modules` default becomes `ext.stdModules(index.all)`; delete `src/api/std/modules.zig`; each `src/api/std/<x>.zig` `modules()` is referenced from its extension's `.std`. `Config.modules` stays as an override for tests until step 9. | `src/api/host.zig:152`, `src/api/init_loader.zig:17`, `src/api/std/*.zig` | same modules; the order changes once (core, then extensions in canonical order, instead of `modules.zig:7-17`). Indices are only used within one build, and the snapshot key hashes ids and sources in order (`init_cache.zig:136-141`), so snapshots cached by the previous build are simply not found |
| 4 | `needs` -> namespace `available`. Drop `needs` from `#[native]`/`#[class]`, `RawNative`, `origine_api.h:39,46-51`, `api_abi.zig`, regenerate `abi_gen.rs` and `api_abi_check.c` (`just gen-contracts`). `installRustNatives` loses the switch. | `origine_api_macros/src/native.rs:40-48,69`, `origine_api/src/native.rs:29-49`, `include/origine_api.h`, `src/api/api_abi.zig`, `src/api/host.zig:402-436`, `docs/contracts.md` (B) | availability is decided by the caller exactly as `rust_namespace` already does (`host.zig:843-850`) |
| 5 | Rust state slots and hooks: move the feature fields of `HostState` into slot states (http, io, channel, fs); `turn`, `poll`, `live_items`, `drop_all`, `configure` loop over hooks (E1, E7). Add `origine_api_realm_release`. | `origine_api/src/{host.rs, http.rs, h2.rs, sockstream.rs, channel.rs, sub.rs}`, `lib.rs`, header, `src/api/host.zig:551` (`release`) | same calls in the same order; `cfg`s of `host.rs` gone |
| 6 | Generic bind: `bindCapability` -> `bindNamespace` over `index.all`; the `switch` bodies move into the descriptors' `build`. Teardown through `host_deinit` hooks in the order of 2.6. `netFlag` -> loop over `flags`. | `src/api/host.zig:311-375,734-856`, `src/main.zig:67-107` | same objects under the same `native.*` keys; managed API tests cover every capability |
| 7 | Manifest: `build/extensions.bzl` (`EXTENSIONS`, `KNOWN`, `if_ext`); `features.bzl` keeps `COMPRESSION`; loops in `settings/BUILD.bazel`, `src/BUILD.bazel:78-86,155-163`, `rust/BUILD.bazel:30-36`, `origine_api/BUILD.bazel:14-23,39`; multi-valued `implies`; `model.py:56-58`; delete the `quic` flag. | those files, `build/bazel/zig_options.bzl`, `build/bazel/build.py`, `docs/BUILD.md` | flag names unchanged (`--//build/bazel/settings:tls=false`, `-F tls`) |
| 8 | `build.zig`: one table constant for the optional extensions (options, `origine_config`, cargo feature string, the `requires` check) instead of a line each; `check-contracts` compares its names and the root's Cargo `[features]` with `KNOWN`. | `build.zig:32-47,54-59`, `rust/scripts/` or `build/bazel/contracts` check | `-Dtls=false` etc. unchanged |
| 9 | Move files to their extension directories and delete leftovers: `src/api/{env,threading}.zig` -> `src/ext/host/`; `{graph,context}.zig` + `src/js/std/graph*` -> `src/ext/graph/`; `{isolate,thread_isolate,snapshot}.zig` -> `src/ext/isolate/` (`snapshot` natives are under `host` today, `host.zig:751-759`: keep them in `host` until stage 7); `fs.zig` + `src/js/std/{fs,io}.js` -> `src/ext/fs/`; std JS of `net`, `dns` -> `src/ext/{net,dns}/std/`; `Config.modules` -> `Config.extensions` (default `index.all`; tests pass a test extension: `src/tests/managed/api.zig:55`, `native_snapshot.zig:73`); snapshot key gets the names. | `src/BUILD.bazel:128-129` globs (`ext/**/*.zig`, `ext/**/*.js`), `build.zig` module roots | pure moves, one extension per commit |

| 10 | Support crate: move the shared files into `rust/crates/origine_ext/`; macros emit `::origine_ext::` (E8); `origine_api` depends on it and `pub use`s it. | `rust/crates/origine_ext/{Cargo.toml, BUILD.bazel, src/*}`, `origine_api_macros/src/*.rs`, `rust/Cargo.toml:5,36-39`, `build/bazel/opt.bzl`, `model.py` | `origine_api` still holds every feature and the C entry points |
| 11 | Cut E2, E3, E4 inside `origine_api`: `RuntimeGuest`, `ReadInto`/`AllocRead` to `pinned`, TLS stream classes next to `stream.rs` under `cfg(feature = "tls")`. | `origine_api/src/{host.rs, fs.rs, stream.rs, tls.rs, sockstream.rs}`, `origine_ext/src/pinned.rs` | same natives, same paths |
| 12 | Registry and C entry points to the root crate. | `rust/src/{lib.rs, extensions.rs, api.rs}`, `origine_api/src/{lib.rs, registry.rs}` | symbols unchanged (`origine_api.h`) |
| 13 | Peel `origine_ext_channel` (`channel.rs`, `message.rs`). | `rust/crates/ext/channel/`, root `Cargo.toml`/`BUILD.bazel` | leaf: nothing depends on it |
| 14 | Peel `origine_ext_dns`, then `origine_ext_http`, then `origine_ext_tls` (E5, E6); root features become `dep:` + weak features; delete `origine_api`'s features and the `networking` group. | `rust/crates/ext/{dns,http,tls}/`, `rust/Cargo.toml:71-80`, `settings/BUILD.bazel:26-29`, `features.bzl:50` | one crate per commit; each is a leaf when peeled and depends on `origine_api` (for the io items) until step 15 renames it |
| 15 | Peel `origine_ext_fs`, then rename what is left of `origine_api` to `origine_ext_io`. | `rust/crates/ext/{fs,io}/`; `rust/crates/origine_api/` deleted | `fs` depends on `io`, not the reverse (E2) |
| 16 | Contracts and docs: `docs/contracts.md` B and C, `rust/scripts/check-natives.py` source globs, `build/bazel/contracts` filegroups (`origine_api/BUILD.bazel:29-31`), `sync-rust-deps.py` run. | those files | checks only |

Deferred out of stage 0, each to the stage that rewrites the code: the finer split (`loop` / `stream` / `net`,
`h2` / `http`) and the `stream::KIND` slot (2, 4, 5), eager Rust attach (2), `Config.ceiling.<name>` (2/3), `kinds` and `ZigHandle` (2), `errors`/`abi`
generation (1), lazy native `api` (6), `Unsupported` (1).

What stage 0 deletes under this plan: `NATIVES` as a hand list and its scanning test, `Needs`, the `switch`
of `bindCapability`, `std/modules.zig`, `Config.modules`, `FEATURES`/`if_feature`, the per-feature lines of
`build.zig`, `netFlag`, the `quic` flag, the crate `origine_api` with its feature list and every `cfg` of
`lib.rs`/`registry.rs`/`host.rs`, and the `networking` group. It does **not** delete the root's Cargo features
(they are the switch) or the `tls` peer `cfg`s inside `origine_ext_io` and `origine_ext_dns` (E4, E5), which go
in stages 2 and 5.

## 4. Decisions

Question 1 was decided by the owner. The owner then delegated the rest ("decide these on your own and review
them", 2026-11-14); they are decided below and can be reopened.

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| 1 | Crate split in stage 0 or later? | **Stage 0, one crate per stage-0 extension** (owner). | Parallel compilation; responsibility enforced by crate boundaries (section 2). |
| 1b | E4: TLS stream classes in `origine_ext_io` behind `tls` until stage 2, or `stream::KIND` now? | **In `origine_ext_io` until stage 2.** | The slot is the stage-2 stream model; doing it now rewrites `stream.rs`/`tls.rs` twice. The API-shape session agreed and its stage 2 ends the exception. |
| 2 | Manifest: ordered list or set? | **Set**; order is canonical in `src/ext/index.zig` and `rust/src/extensions.rs`, checked at comptime. | A toggle cannot produce a wrong order; `requires` is a property of the code. |
| 3 | `build.zig` and the manifest. | **No mirror file.** One table constant in `build.zig`, compared with `KNOWN` by `check-contracts`, deleted at the cutover. | `build.zig` is kept only for `test`, `check*`, `build-v8`, `v8-dev`, `patch-v8` until cutover (`docs/bazel-migration-progress.md:211`); a generator for a retiring path is not worth it, an unchecked second list is not acceptable. |
| 4 | Not compiled / not granted in stage 0. | **`PermissionDenied`**, as today; `Unsupported` arrives with stage 1. | Stage 0 changes no surface (C2). |
| 5 | Namespace of a missing extension. | **Always present, functions throw, reading never throws**, from stage 2; stage 0 keeps the glue getter that fails on access. | `api.md:22-24`; agreed with the API-shape session. Needs the generated name list (section 5). |
| 6 | The `quic` flag. | **Deleted in stage 0** from `features.bzl:25-28`, `build.zig:39-46,59,81,135`, `rust/Cargo.toml:72,80`, `rust/BUILD.bazel:31`. | It gates no Rust code and only builds AWS-LC's ssl, which nothing links (`build.zig:133-135`). Stage 4 adds `quic` as a real extension when the QUIC branch is rebased. |
| 7 | Std modules of an optional extension vanish without it (`dns/presets`). | **Accepted.** `origine:@std/net` belongs to `io`, which is mandatory, so only `dns/presets` is affected. | Default build unchanged; a build without `dns` has no use for its presets. |
| 8 | Two descriptors for a Rust-backed extension. | **Yes**: Zig for std, flags, availability and the Zig natives; Rust for natives, state and hooks; matched by name through `origine_api_ext_count/get`, checked in `Host.create` (safe builds) and one managed test. | Ceilings, flags and std sources are Zig today (G5); routing them through a C ABI adds code and no capability. |
| 9 | Unlisted-native check. | **`#[deny(dead_code)]` on the generated constants**, with `check-natives.py` as the fallback if the lint does not fire (section 2.3). | The scanning test cannot run in V8-linked crates under Bazel (G3). |
| 10 | Mandatory extensions in stage 0. | **`host`, `graph`, `fs`, `io`, `channel`, `isolate` are mandatory**; optional: `typescript`, `tls`, `http`, `dns`. | The Zig side references them (`isolate` requires `channel`; the init loader uses `fs`). Each becomes optional in the stage that cuts those references. |

### 4.1 Review of this report (same session, after the decisions)

A second pass over sections 2-4 against the code found and fixed these; none was compiled or run.

| Fixed | Was |
| --- | --- |
| Teardown is two phases (`state_drop`, then `shutdown`), section 2.6 | One reverse pass would have drained runtimes before `pending` and `completions` were cleared, the opposite of `host.rs:527-555`. |
| The snapshot cap is on the module's index in `host.modules`, section 2.7 | Said the cap counted modules with natives. |
| Step 3 changes the std module order once | Claimed the order stayed the same; it cannot, once modules are grouped by extension. |
| `typescript` has no Rust `Extension`, section 2.1 | Listed as Zig+Rust, which would have broken "Rust-backed extensions are contiguous". |
| `build.zig` gets a checked table, not a generated mirror | Proposed a committed `.zon` mirror for a build path that is being retired. |
| Leaves depend on `origine_api` between steps 13 and 15 | Unstated; needed for each peel to compile. |

Still unverified, to check first when implementing: that `dead_code` fires on macro-emitted constants (step 1);
that nothing outside `host.rs` relies on `pending` surviving until after the runtimes drain; the exact set of
`pub(crate)` items E9 must open (counted by `rg`, not by the compiler); and whether a lazy data property stays a
data property under freeze (stage 2, agreed test).

## 5. Interfaces with the API-shape session

Sent to "Design api shape without glue" (`local_edc010ed-…`) on 2026-11-14; it replied the same day. Status per
item below (first round). Its successor "API shape design (Opus)" (`local_020a8b37-…`) then read this draft; the
second table is the final state and wins where the two differ.

| Item | Status |
| --- | --- |
| 1 Ownership | **Agreed.** It also assumes loop/stream/tcp/udp are **one `io` extension** in stage 0. Adopted in sections 2.1, 2.9 and 3: one extension `io` owning the namespaces `io` and `net`. |
| 2 Table contents | **Agreed, amended.** (a) The first session asked for per-native `powers` metadata (`net.connect`, `fs.read`, …) for std `deny(api, powers)`; **its successor withdrew this: `powers` is not part of the agreed interface** and no descriptor field is reserved for it. (b) A handle class's `Symbol.hasInstance` is brand-based (the cppgc kind), not prototype-based, so a handle works across realms: a requirement on `kinds` (stage 2). |
| 3 Mixed-language `fs` | **Agreed**: one namespace, disjoint keys, `sync` and `on(loop)` sub-tables. Its ask (API-shape side, not the extension system): one confinement walk in Zig `fs_light` behind a C ABI used by the Rust async side too, because `oio` has no readlink op. |
| 4 Declarations | **Agreed.** |
| 5 `api` after restore | **Agreed** on the lazy per-realm build with External data. A missing extension was open in this round (it leaned to *absent*, this report to *throwing on access*); settled in the second round as always present with throwing functions. Note: std `override` spreads `...api`, which forces every lazy table; fine, to be documented. |
| 6 Error kinds | **Agreed.** |

Second round with "API shape design (Opus)" (`local_020a8b37-…`), which read this draft and records the
comparison in `docs/redesign/research/api-shape.md` section 9. **All points agreed; no disagreement left.**

| Point | Agreed |
| --- | --- |
| Missing extension | The namespace is **always present**: a table whose functions throw `Unsupported` (`PermissionDenied` when `available` is false). Reading `api.quic` never throws (`api.md:22-24`; destructuring works). This replaces "throwing on access" in question 5 and item 5 below. Condition: stub tables need the function names of extensions that are not compiled, so the names come from a generated list over every extension in the tree (the stage-1 generator), not from compiled descriptors. Stage 0 keeps today's behaviour. |
| Lazy namespace | A lazy **data property** (rule 1: no getter), the built table cached in the per-realm slot so `api.tcp === api.tcp`; a test that freezing keeps it a data property; eager build of all namespaces if that test fails. |
| Timing | Stage 0: `bindNamespace` (this report). Stage 2: native lazy `api` builder with eager Rust attach and `realm_release` (G8); unmigrated namespaces served through `bindNamespace` behind the same property; the glue then exposes per-capability builders instead of the frozen `full`/`basic` objects (`index.js:96`), and basic-vs-full becomes `available`. Stage 6 only deletes. |
| Core at "realm: bind" | **Revised 2026-11-14 (api-shape Q13, with the owner's go-ahead).** `OrigineError` is one native class that core creates per realm (a `FunctionTemplate` whose prototype chains to `Error.prototype`); natives build errors from it, so no std module has to be evaluated first. `origine:@std/errors` re-exports that class and adds the JS helpers `is`, `of`, `transient`, `format`; `format`'s table is generated for Rust and JS from one source, with `Kind`. `abi` is an ordinary std module, loaded when imported. The earlier condition (force `errors`/`abi` into the init snapshot) is dropped. What this asks of the extension system, from stage 1: (a) a core per-realm hook that runs before any std module is evaluated, **including in the realm the init snapshot is made from**, because `std/errors` captures the class there: the class is then serialized, its constructor callback is one more external reference (`host.zig:626-641`), and after restore core recovers it from a context embedder slot (as the glue bundle is today, `glue.zig:31-35,106`) so there is one class, not two; (b) the native that hands the class to `std/errors` reads realm state, so it is not `pure` by the comptime rule of `runtime.md:46-48`: it is a named core binding, the only exception. Both sent to the API-shape session as conditions. |
| Isolate grant | `extensions` is a subset of the creator's; the child's `api` comes from the same template with non-granted extensions as stub tables. |
| Descriptor `api` | From stage 2: `Namespace { name, functions: &[RawNative], kinds: &[KindId] }` (stage 0: flat `natives`, namespace from `path`). Slot providers add no names to another extension's namespace. |
| Dependencies | A namespace's natives unwrap kinds of required extensions only; an `optional` dependency is a runtime check throwing `Unsupported` naming the missing extension (`api.fs.on(loop)`, `api.stdio.stream`). |
| std | Declared per extension, `pure(table)` bindings only, embedded only when the extension is compiled; `abi` and `iana` generated over every known extension. |

Descriptor fields the API shape needs from this design (final reply of `local_020a8b37-…`, all accepted), in the
stage that needs them:

| Field | Stage | Why |
| --- | --- | --- |
| `kinds[]` entries carry `owned: bool` and the dispose shape (sync / async) | 2 | `api.handle.*` decodes "any owned kind" (`impl/03-loop.md:36`) |
| `known`: per namespace `{ name, functions[] }` for **every** extension in the tree, compiled or not, generated | 1 (used from 2) | the stub table of a missing extension has the same keys as the real one |
| per-realm state slot + `realm_release` (G8) | 2 | caches the built tables and the `OrigineError` prototype |
| `available(host)` evaluated against a child isolate's grant | 7 | a child's `api` is the same template with stub tables |

Also agreed: a per-loop table returned by a function (`api.fs.on(loop)`, cached in the loop's core) is a function
result, not a sub-table; no two-owner namespaces; no natives in a snapshot other than pure std ones; no
constants in tables. The API-shape session defines no registry of its own. It relayed the owner's decision to split
crates in stage 0, which the owner then confirmed here.

The items as first sent (superseded where the tables above differ):

1. **Ownership.** Each `api.<ns>` is owned by exactly one extension; an extension may own several. Namespace
   dependency = the owners' `requires`. Binding a namespace never binds another; cross-extension use is native
   types and slots, never another namespace's JS object.
2. **Table contents.** Native functions, handle classes (throwing constructor, dispose symbol only), nested
   frozen sub-tables (`api.fs.sync`). No constants (those are `origine:@std/abi`).
3. **Mixed language.** One extension, two table sources (`build` in Zig, `rust` natives) merged into one
   namespace object; keys disjoint, checked.
4. **Declarations.** `namespaces`, `kinds` (class + teardown, sync or async dispose), `std` (`id`, `source`,
   pure natives), `errors` (kind + context type), `abi`. Stage 0 has `namespaces`/`std`/`hooks`/state only;
   `kinds` stage 2, `errors`/`abi` stage 1. Per-namespace availability stays a host-time predicate.
5. **`api` after restore (stage 6).** The host builds `api` per realm natively: one lazy accessor per namespace
   of every extension known to the tree, canonical order; first access builds the frozen null-prototype table
   and its classes, with the per-realm state as callback data; nothing API-side is in a snapshot; std modules
   receive `api` only as an argument.6. **Error kinds.** One `Kind` enum generated from every extension in the tree (complete in every build); an
   extension constructs only kinds it declared or core kinds (`BadHandle`, `InvalidInput`, `PermissionDenied`,
   `Unsupported`, `Canceled`, `ResourceBusy`, `Unexpected`).

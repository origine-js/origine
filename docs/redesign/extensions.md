# Extensions: a modular runtime init

The runtime is built from **extensions**. An extension is one feature, complete: its natives, its handle classes,
its `origine:@std/*` modules, its errors and enums, its ceiling, its state and its place in the host's lifecycle.
Which optional extensions a build has is decided in **one manifest**; turning one on or off is a change of one
line in that file and nowhere else. The host knows no feature by name.

This replaces the init described in [runtime.md](runtime.md)'s "today" columns. It is a proposal; the files named
under "today" exist, the ones under "redesign" do not. Stage 0 (what is built first, over today's surface) is
specified step by step in [impl/01-extensions.md](impl/01-extensions.md); the research behind it, with the
evidence for every claim about the current code, is [research/extension-system.md](research/extension-system.md).

## Why

Today one feature is written in about ten places, and the host's init is a set of special cases.

| Where a feature such as `tls` is named today | File |
| --- | --- |
| build option and `origine_config` field | `build.zig` |
| Bazel flag, its `requires` | `build/bazel/features.bzl` |
| link dependencies behind `if_feature` | `src/BUILD.bazel` |
| Cargo features, twice | `rust/Cargo.toml`, `rust/crates/origine_api/Cargo.toml` |
| `#[cfg(feature = "tls")]` on the module and on **each** of its lines in the native table | `rust/crates/origine_api/src/lib.rs`, `registry.rs` |
| a member of the glue's `Module` enum and a branch of `bindCapability` | `src/api/glue.zig`, `src/api/host.zig` |
| a factory, an entry in `needs`, `rustNamespaces` and `late`, and a name in the basic-or-full filter | `src/js/glue/index.js` |
| its std modules | `src/api/std/modules.zig` |
| its ceiling | a field of `Host.Config`, forwarded by hand in `configureRust` |
| its declarations | `types/*.d.ts`, `types/index.d.ts` |

And the lifecycle is implicit: the Rust side is attached on first need (`ensureRust`), channels attach through a
native of `api.sys.host`, capabilities bind on first property access through a JS getter, a shell flag is parsed by a
function in `main.zig`, and tests replace the module table through `Config.modules`.

## An extension

Every extension has a directory in Zig, because the host is Zig. A Rust-backed extension also has a crate.

```
src/ext/<name>/             ext.zig (the Zig descriptor)   std/*.js   types/*.d.ts   tests/   Zig natives, if any
rust/crates/ext/<name>/     the crate `origine_ext_<name>`: natives, classes, state, hooks, the Rust descriptor
rust/crates/origine_ext/    the support crate every extension crate is written against
```

The two descriptors of a Rust-backed extension have the same `name` and are matched by it (checked when a host
is created in a safe build, and by a test). One crate per extension is what makes the boundaries real: crates
compile in parallel, and a crate can only use what the crates it depends on export.

| Field | Half | What it declares | Consumed by | From stage |
| --- | --- | --- | --- | --- |
| `name` | both | its name, the value of `Extension` in `origine:@std/abi` | the manifest, `api.sys.host.extensions()`, isolate grants | 0 |
| `requires` | Zig | extensions it cannot work without | the order check (a missing one fails the build with both names) | 0 |
| `optional` | Zig | extensions it uses when they are present | conditional compilation inside the extension; at run time a missing one is `Unsupported` | 0 |
| `namespaces` | Zig (name, Zig table, availability) + Rust (natives) | the namespaces it adds to `api`, each by path (`net.quic`, `io.stream`, `fs`). A namespace has exactly one owner; a group (`sys`, `io`, `net`) has none and is assembled at realm build from the tables of the extensions present; its table holds native functions, handle classes and nested frozen sub-tables, nothing else | realm binding; `Op` names; `types/api/*.d.ts` check | 0 |
| `available` | Zig | whether this host has the extension or one of its namespaces (today's `needs`, `Config.runtime == null`) | binding | 0 |
| `std` | Zig | its `origine:@std/*` modules (JS source, pure natives) | the init loader, the engine and init snapshots | 0 |
| `hooks` | both | its part in the lifecycle below | the host loops | 0 |
| `flags` | Zig | the shell flags that fill its ceiling (`--net-connect`) | `origine`'s argument parser | 0 |
| state | both | its per-host state (a typed slot) and what it keeps per realm | the host | 0 |
| `errors` | Rust or Zig | the `ErrorKind`s it raises and the context type of each | the generated `Kind` enum, `format`'s table, `ErrorContext` | 1 |
| `abi` | Rust or Zig | the enums it adds to `origine:@std/abi` and `origine:@std/iana` | the generated tables and their declarations | 1 |
| `kinds` | Rust | the handle classes it defines: teardown, sync or async dispose, `owned` | the handle templates, `[Symbol.dispose]` / `[Symbol.asyncDispose]` dispatch, `api.io.handle.*` | 2 |
| `ceiling` | Zig | the type of what an embedder grants it, with its default | `Host.Config.ceiling.<name>`, isolate grants | 2 |
| `provides` / `slots` | Rust | what it plugs into another extension, and what others may plug into it | see "Extension points" | 2 |

Links (crates, C libraries) and tests are not descriptor fields: they are the dependencies of the extension's
crate and build targets, plus its entry in the manifest.

In Rust (stage 0 form; `kinds`, `errors`, `abi`, `provides` are added by the stages above):

```rust
// rust/crates/ext/tls/src/lib.rs
origine_ext::extension! {
    name: "tls",
    natives: [client, server, RootPki, Identity, ClientAuth, TlsSessions, TlsClient, TlsServer],
    hooks: { state_new: TlsState::new, state_drop: TlsState::drop_all },
}
```

`extension!` is a proc macro. Each name is a `#[native]` function or a `#[class]` type of the crate; a native
that is not listed fails to compile. The namespace of a native is the first segment of its `path`.

In Zig:

```zig
// src/ext/fs/ext.zig
pub const extension: ext.Extension = .{
    .name = "fs",
    .rust = true,                                   // `origine_ext_fs` has the async natives
    .namespaces = &.{
        .{ .name = "fs", .build = sync.build },                                   // Zig natives
        .{ .name = "fsAsync", .rust = "fsAsync", .available = asyncAvailable },   // Rust natives
    },
    .std = &.{ .{ .id = "origine:@std/fs", .source = @embedFile("std/fs.js") } },
    .available = granted,                           // `Config.fs != null`
    .hooks = .{ .host_deinit = State.deinit },
};
```

## The manifest

One file, a plain literal. It is the successor of `FEATURES` in `build/bazel/features.bzl`.

```python
# build/extensions.bzl
# The optional extensions of the default build. A set, not an order.
EXTENSIONS = ["typescript", "tls", "http", "dns"]

# Every optional extension in the tree, enabled or not: what the build needs to know about it.
KNOWN = {
    "typescript": {"doc": "...", "requires": ["graph"], "cargo": ["typescript"], "native_deps": []},
    "tls":  {"doc": "...", "requires": ["io"], "cargo": ["tls"],  "native_deps": ["//lib/aws-lc:aws_lc_crypto"]},
    "http": {"doc": "...", "requires": ["io"], "cargo": ["http"], "native_deps": ["@origine_nghttp2//:nghttp2"]},
    "dns":  {"doc": "...", "requires": ["io"], "cargo": ["dns"],  "native_deps": []},
}
```

- **Disable** an extension: delete its name from `EXTENSIONS`. If an enabled extension `requires` it, the build
  stops and names both (`quic requires tls`); nothing is disabled silently.
- **Enable** one: add its name.
- **Per build**, without editing: every `KNOWN` name is a Bazel flag whose default is "in `EXTENSIONS`"
  (`--//build/bazel/settings:tls=false`), and `build.py -F` passes an explicit set.
- **Order is not in the manifest.** The init order is the canonical order of the tree, written once in
  `src/ext/index.zig` and `rust/src/extensions.rs` and checked at compile time against `requires`. A toggle
  cannot produce a wrong order.
- An extension that is always present (`host`, `graph`, `fs`, `io`, `channel`, `isolate` in stage 0) has no
  `KNOWN` entry; it gets one in the stage that makes it optional.

What reads the manifest: the Bazel flags and dependencies (`if_ext`), `build.py`, the Zig build options
(`origine_config.<name>`), and the root crate's Cargo features. Disabling an extension removes its crate, the
engine crate and C library only it uses, and its Zig descriptor from the build, because the only edge to them
is behind that one switch.

Two files know every extension in the tree, enabled or not: `src/ext/index.zig` (one `@import` per extension,
because Zig needs literal import paths) and `rust/src/extensions.rs` (one line per Rust-backed extension). Each
line is written once, when the extension is created, never to turn it on or off.

From stage 1 a generator reads the descriptors of **every** extension in the tree and writes, complete in every
build so that a name never disappears: the `Kind` enum and `format`'s table (Rust and JS from one source),
`origine:@std/abi` and `origine:@std/iana`, the function names of every namespace (for the tables of missing
extensions, below), and `types/index.d.ts`. Stage 0 generates nothing.

## Three switches, three scopes

| Switch | Scope | Absent means |
| --- | --- | --- |
| the manifest | the binary | not compiled, not linked |
| `Host.Config.extensions` (default: all compiled) | one host | this host does not have it. An embedder adds its own extensions here, and tests add theirs |
| the extension's ceiling (default: its own) | one host | present but granted nothing; its functions throw `PermissionDenied` |

A namespace is **always present** in `api`, whatever the switches: reading `api.net.quic` or destructuring it never
throws. When its extension is not compiled or not in the host's set, the namespace is a table with the same
function names in which every function throws `Unsupported` naming the extension (`PermissionDenied` when the
extension is there but not available to this host). `api.sys.host.extensions()` reports the host's set, and an
isolate grant's `extensions` is a subset of it: the child's `api` is built from the same template with the
others as throwing tables. Enum tables and type declarations are complete in every build.

Stage 0 keeps today's behaviour instead (the namespace's getter fails with `PermissionDenied` on access); the
table form arrives with the native `api` in stage 2 and the `Unsupported` kind in stage 1.

## Lifecycle

The host runs the same loop over the enabled extensions at each phase; an extension takes part by having the hook.

```
process   1. process_init        once: process-wide registration
snapshot  2. collect std         std modules and pure natives of every extension -> engine and init snapshots
host      3. host_init           create each extension's state from its ceiling; requirements already checked
realm     4. bind                core's realm objects (`OrigineError`), then `api`: one lazy property per namespace
run       5. poll                tick the loops, settle completions, deliver events; `work` says what is still alive
realm     6. realm_release       the realm is gone: per-realm state of each extension
host      7. host_deinit         reverse order, in two phases
```

- **Order is the tree's canonical order**, a topological order of `requires` checked at compile time. Rust-backed
  extensions are contiguous in it (Zig-only ones come before or after), because the Rust side of a host is one
  state attached and detached by one call.
- **Teardown is the reverse, in two phases** on the Rust side: every extension first releases what it holds of
  V8 (`state_drop`), the core clears pending promises and completions, and only then are the loops cancelled
  and drained (`shutdown`). Draining first would run completions against promises that are already gone.
- **Nothing attaches on first use** from stage 2 on: `ensureRust`, `attachChannels` and the getter-driven
  `native.bind` go away, and a host that has an extension initialised it in phase 3. Start-up cost stays low
  because phase 4 is lazy per namespace (a table and its classes are built on first access and cached in the
  realm) and phase 3 does no I/O and creates no V8 handle. Stage 0 keeps the lazy attach.
- **What an extension puts in a snapshot is its std modules and their pure natives, nothing else.** Namespaces
  and classes are built after restore. The one core object in a snapshot is the `OrigineError` class, which
  `origine:@std/errors` re-exports: core creates it in the realm the snapshot is made from and recovers the same
  class after restore, so there is never a second one.
- **The snapshot key includes the host's enabled set.** The compiled set is already covered (the key hashes the
  executable's identity and every embedded module); the names of the host's extensions join it.
- **`poll` is an interface, not a call to one library.** `Host.settle` asks every extension that has the hook
  whether it has work and to deliver; `Stalled` is "main is pending and no extension has work".

## Extension points

An extension may open a typed slot that others fill in their `provides`. This is how features compose without
naming each other in code. Slots start in stage 2; until then an optional peer is a Cargo feature of the crate
that uses it (`origine_ext_dns` has a `tls` feature).

| Slot (owner) | Filled by | Effect | Stage |
| --- | --- | --- | --- |
| `stream::KIND` (`stream`) | `net` (TCP), `tls`, `quic`, `http` (bodies), `stdio` (pipes) | one `api.io.stream` table serves every byte stream | 2 |
| `http::PROTOCOL` (`http`) | `h2`, `h3`, `http1` | `api.net.http` speaks the versions whose extensions are present; it needs at least one (build check) | 5 |
| `dns::TRANSPORT` (`dns`) | `dns` itself (UDP, TCP), `tls` (DoT), `http` (DoH), `quic` (DoQ) | `Server.tls(...)` on a build without `tls` is `Unsupported` | 5 |
| `graph::TRANSFORMER` (`graph`) | `typescript` (`ts`, `tsx`, `jsx`) | the init loader transforms `.ts` only when `typescript` is present | 7 |
| `isolate::GRANT` (`isolate`) | every extension with a `ceiling` | each ceiling type knows how to narrow itself for a child isolate | 7 |

A provider adds no name to the owner's namespace. A namespace's natives may unwrap handle kinds of required
extensions only.

So HTTP/1.1 is not a flag inside the HTTP code: it is the `http1` extension, which provides one
`http::PROTOCOL` (its codec) and nothing else. It is off in the default manifest. With it off,
`HttpVersion.H1` in a `versions` list is `Unsupported`, an `http:` URL is spoken as prior-knowledge h2c, and no
HTTP/1 code is in the binary.

## The extensions

Stage 0 wraps what exists, at the granularity the current code allows (its modules are mutually dependent
inside `io` and inside `http`):

| Stage-0 extension | Crate | Namespaces today | Requires | Optional | Always present |
| --- | --- | --- | --- | --- | --- |
| `host` | Zig only | `env`, `threading`, `snapshot` | | | yes |
| `graph` | Zig only | `graph`, `context` | | | yes |
| `typescript` | Zig descriptor over `origine_oxc` | | `graph` | | |
| `io` | `origine_ext_io` | `io`, `net` | | `tls` | yes |
| `fs` | Zig + `origine_ext_fs` | `fs*` (sync, Zig), `fsAsync` (Rust) | `io` (Rust half) | | yes |
| `tls` | `origine_ext_tls` | `tls` | `io` | | |
| `http` | `origine_ext_http` | `http` | `io` | `tls` | |
| `dns` | `origine_ext_dns` | `dns` | `io` | `tls` | |
| `channel` | `origine_ext_channel` | `channel` | | | yes |
| `isolate` | Zig only | `isolate` | `channel`, `host` | | yes |

The end state, reached as stages 2 to 7 rewrite each feature and split `io` and `http`:

| Extension | Language | `api` | std modules | Requires | Optional | Links | Stage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| (core) | Zig | handles, errors, realm scaffolding | `abi`, `iana`, `errors`, `api`, `text`, `data`, `quansync` | | | V8 | |
| `host` | Zig | `host` | | | | | 0 |
| `stdio` | Rust | `stdio` | `console` | | `loop` | | 3 |
| `time` | Rust | `time` | | | | | 2 |
| `random` | Rust | `random` | | | | | 2 |
| `graph` | Zig | `graph`, `context` | `graph` | | | | 0 |
| `typescript` | Rust | | `transformer/oxc` | `graph` | | oxc | 0 |
| `fs` | Rust (handles, async table), Zig (sync table) | `fs` | `fs` | | `loop` | | 3 |
| `loop` | Rust | `loop`, `handle`, `timer` | `loop` | | | `src/io` | 2 |
| `stream` | Rust | `stream` | `stream` | `loop` | | | 2 |
| `net` | Rust | `tcp`, `udp` | `net` | `stream` | | | 2 |
| `tls` | Rust | `tls` | `tls` | `stream` | | rustls, AWS-LC | 3 |
| `quic` | Rust | `quic` | `quic` | `net`, `tls` | | ngtcp2 | 4 |
| `h2` | Rust | `h2` | | `stream` | | nghttp2 | 4 |
| `h3` | Rust | `h3` | | `quic` | | nghttp3 | 4 |
| `http` | Rust | `http` | `http` | `stream` | `tls`, `dns` | | 5 |
| `http1` | Rust | | | `http` | | its codec | on demand |
| `dns` | Rust | `dns` | `dns` | `net` | `tls`, `http`, `quic` | hickory-proto | 5 |
| `channel` | Rust | `channel` | | | | | 0 |
| `isolate` | Zig | `isolate`, `snapshot` | `isolate` | `channel` | | | 7 |

The core is not an extension: it is what every extension is written against (the engine, scopes, the module map,
the handle and error machinery, the pure std modules). It has no `api` namespace of its own.

## Worked changes

**Build without TLS** (today's tree, after stage 0). Remove `"tls"` from `EXTENSIONS`. `origine_ext_tls`,
`origine_tls`, rustls and AWS-LC are no longer built or linked, the `tls` paths inside `origine_ext_io` and
`origine_ext_dns` are compiled out, `api.net.tls` is refused, DoT is refused in `api.net.dns`. No other file changes.

**Build without QUIC** (after stage 4). Remove `"quic"` and `"h3"` from the manifest (the build would otherwise
say `h3 requires quic`). ngtcp2 and nghttp3 are no longer built or linked, every function of `api.net.quic` and
`api.net.h3` throws `Unsupported`, `HttpVersion.H3` is `Unsupported` in `api.net.http`, DoQ is `Unsupported` in `api.net.dns`.

**Turn HTTP/1.1 on.** Add `"http1"`. `api.net.http` accepts `HttpVersion.H1`, the server answers HTTP/1.1 on its TCP
listeners, `api.sys.host.extensions()` lists `http1`.

**Add an extension** (say `sqlite`). Create `src/ext/sqlite/` (descriptor, std module, declarations, tests) and
`rust/crates/ext/sqlite/` (natives, state); add its line to `src/ext/index.zig` and `rust/src/extensions.rs`,
its `KNOWN` entry and its name in `EXTENSIONS`. It gets `api.sqlite`, `origine:@std/sqlite`, its kinds' dispose
dispatch, its errors in `format`, its ceiling in `Host.Config.ceiling.sqlite` and its shell flags, without a
change to the host, the loader, `main.zig` or any other extension.

**Embed with less.** `Host.create(alloc, .{ .extensions = ext.only(&.{ "host", "fs", "graph" }) })` gives a host
that has three extensions, whatever the binary was built with.

## What goes away

| Stage | Goes |
| --- | --- |
| 0 | `FEATURES` / `if_feature`, the per-feature lines of `build.zig`, the `quic` flag (it gates no code), the crate `origine_api` with its feature list and every `#[cfg(feature)]` of its `lib.rs` / `registry.rs` / `host.rs`, the hand-kept `NATIVES` list and its source-scanning test, `needs` on natives, the `switch` of `bindCapability`, `std/modules.zig`, `Config.modules`, `netFlag` in `main.zig` |
| 1 | the errno tables as the error surface; `PermissionDenied` for "not compiled" |
| 2 | `ensureRust` / `attachChannels`, the fixed ceiling fields of `Host.Config`, the `tls` feature of `origine_ext_io` (through `stream::KIND`) |
| 5 | the `tls` feature of the dns crate (through `dns::TRANSPORT`) |
| 6 | `glue.zig`'s `Module` enum, `native.bind`, the `needs` / `late` / `rustNamespaces` tables of the glue |

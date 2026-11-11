# Extensions: a modular runtime init

The runtime is built from **extensions**. An extension is one feature, complete: its natives, its handle classes,
its `origine:@std/*` modules, its errors and enums, its ceiling, its state and its place in the host's lifecycle.
Which extensions a build has is decided in **one manifest**; turning one on or off is a change of a few lines in
that file and nowhere else. The host knows no feature by name.

This replaces the init described in [runtime.md](runtime.md)'s "today" columns. It is a proposal; the files named
under "today" exist, the ones under "redesign" do not.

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
native of `api.host`, capabilities bind on first property access through a JS getter, a shell flag is parsed by a
function in `main.zig`, and tests replace the module table through `Config.modules`.

## An extension

One directory per extension, in the language it is written in:

```
src/ext/<name>/        Zig extensions      ext.zig   std/*.js   types/*.d.ts   tests/
rust/crates/ext/<name>/   Rust extensions  src/lib.rs   std/*.js   types/*.d.ts   tests/
```

It exports one descriptor. Everything the runtime does with the feature it reads from there.

| Field | What it declares | Consumed by |
| --- | --- | --- |
| `name` | its name, the value of `Extension` in `origine:@std/abi` | the manifest, `api.host.extensions()`, isolate grants |
| `requires` | extensions it cannot work without | the manifest check (a missing one fails the build with both names) |
| `optional` | extensions it uses when they are present | conditional compilation inside the extension |
| `api` | the namespaces it adds to `api`: one native table each | realm binding; `Op` names; `types/api.d.ts` check |
| `kinds` | the handle classes it defines, each with its teardown | the handle templates, `[Symbol.dispose]` / `[Symbol.asyncDispose]` dispatch |
| `std` | its `origine:@std/*` modules (JS source, pure natives) | the init loader, the engine and init snapshots |
| `abi` | the enums it adds to `origine:@std/abi` and `origine:@std/iana` | the generated tables and their declarations |
| `errors` | the `ErrorKind`s it raises and the context type of each | the error mapping, `format`'s table, `ErrorContext` |
| `ceiling` | the type of what an embedder grants it, with its default | `Host.Config.ceiling.<name>`, isolate grants |
| `flags` | the shell flags that fill its ceiling (`--net-connect`) | `origine`'s argument parser |
| `state` | its per-host state | a typed slot of the host |
| `provides` / `slots` | what it plugs into another extension, and what others may plug into it | see "Extension points" |
| `hooks` | `process_init`, `host_init`, `poll`, `host_deinit` | the lifecycle below |
| `links` | native libraries and crates it needs | the build |
| `tests` | its test files | the test targets |

In Rust:

```rust
// rust/crates/ext/tls/src/lib.rs
origine_ext::extension! {
    name: "tls",
    requires: ["stream"],
    api: [namespace!("tls", [
        bundled_roots, roots_from_pem, roots_from_der, identity_from_pem, identity_from_der,
        sessions, client_config, server_config, client, server, handshake, info,
    ])],
    kinds: [Roots, Identity, Sessions, ClientConfig, ServerConfig],   // TlsStream is a `stream` kind, see below
    std: [module!("origine:@std/tls", "../std/tls.js")],
    abi: [TlsVersion, CertReason, iana::TlsAlert, iana::Alpn],
    errors: [CertificateRejected { reason: CertReason }, TlsAlert { alert: u8 }, NoApplicationProtocol],
    provides: [stream::KIND => TlsStream],
    hooks: { process_init: install_crypto_provider },
    links: [crate("origine_tls"), lib("aws_lc_crypto")],
}
```

In Zig:

```zig
// src/ext/fs/ext.zig
pub const extension: ext.Extension = .{
    .name = "fs",
    .optional = &.{"loop"},                       // `api.fs.on(loop)` exists only with it
    .api = &.{ext.namespace("fs", State, table)}, // `table` is a `binding.object` table, as natives are written today
    .kinds = &.{ ext.kind(Dir), ext.kind(File) },
    .std = &.{.{ .id = "origine:@std/fs", .source = @embedFile("std/fs.js") }},
    .abi = &.{ Access, FileKind, FsMode },
    .ceiling = Ceiling,                           // today's `FsConfig`
    .state = State,
    .hooks = .{ .host_init = State.init, .host_deinit = State.deinit },
};
```

The macro and the struct check at compile time what review checks today: every function of a namespace is in its
table, every `kind` has a teardown, every error variant has a context type and a line in `format`'s table, a std
module's natives are pure ([std.md](std.md) rule 3).

## The manifest

One file. It is the successor of `FEATURES` in `build/bazel/features.bzl`, which is already the one list the
Bazel flags, `src/BUILD.bazel` and `build.py` read, and it keeps that file's rule: a plain literal.

```python
# build/extensions.bzl: the extensions of the default build, in init order. This is the only place.
EXTENSIONS = [
    "host", "stdio", "time", "random",
    "graph", "typescript",
    "fs",
    "loop", "stream", "net",
    "tls",
    "quic",
    "h2", "h3", "http",
    # "http1",        # HTTP/1.1 for api.http: optional, off by default
    "dns",
    "channel", "isolate",
]
```

- **Disable** an extension: delete or comment its line. If another listed extension `requires` it, the build
  stops and names both (`quic requires tls`); nothing is disabled silently.
- **Enable** one: add its line.
- **Per build**, without editing: the existing `-F` option of `build.py`, which applies a delta to this list.

From the list and the descriptors a generator (next to `src/gen_contracts.zig`) writes, and the build checks:

| Generated | Replaces |
| --- | --- |
| `extensions.zig`: the enabled Zig descriptors as one comptime tuple | `std/modules.zig`, the `Module` enum, `bindCapability` |
| `extensions.rs`: `pub static EXTENSIONS: &[&Extension]` over the enabled crates | `NATIVES`, every `#[cfg(feature = …)]`, the Cargo feature lists |
| the build inputs: which crates, C libraries and std sources are compiled | `if_feature(...)` deps, `-Dhttp` and friends |
| `origine:@std/abi`, `origine:@std/iana`, `format`'s table | hand-kept enums |
| `types/index.d.ts` and the per-extension declarations it references | hand-kept index |
| the test target list | hand-kept |

A new extension is its directory plus one line in the manifest. The only other file that knows it exists is the
index of extensions in the tree (`src/ext/index.zig`, one `@import` per Zig extension, because Zig needs literal
import paths); that line is written once, when the extension is created, never to turn it on or off.

## Three switches, three scopes

| Switch | Scope | Absent means |
| --- | --- | --- |
| the manifest | the binary | not compiled, not linked; its functions throw `Unsupported` naming the extension |
| `Host.Config.extensions` (default: all compiled) | one host | this host does not have it; same `Unsupported`. An embedder adds its own extensions here, and tests add theirs |
| `Host.Config.ceiling.<name>` (default: the extension's own) | one host | present but granted nothing; its functions throw `PermissionDenied` |

`api.host.extensions()` reports the second. An isolate grant's `extensions` is a subset of it. Enum tables and
type declarations are complete in every build, so a name is never `undefined` at run time: availability is a
question for `api.host.extensions()`, and the failure of using a missing one is loud.

## Lifecycle

The host runs the same loop over the enabled extensions at each phase; an extension takes part by having the hook.

```
process   1. process_init        once: install a crypto provider, register allocators
snapshot  2. collect std         std modules and pure natives of every extension -> engine and init snapshots
host      3. host_init           create each extension's state from its ceiling; requirements already checked
realm     4. bind                `api`: one lazy property per namespace; kinds' classes made with their namespace
run       5. poll                extensions with event sources (`loop`, `channel`, `isolate`) report work and deliver
host      6. host_deinit         reverse order
```

- **Order is the manifest's**, checked to be a topological order of `requires`. Teardown is its reverse.
- **Nothing attaches on first use.** `ensureRust`, `attachChannels` and the getter-driven `native.bind` go
  away: a host that has an extension initialised it in phase 3. Start-up cost stays low because phase 4 is lazy
  per namespace (a table and its classes are built on first access) and phase 3 does no I/O.
- **The snapshot key includes the enabled set.** A snapshot made with one set of extensions is not valid for
  another; the fingerprint already covers the embedded modules, and the manifest hash joins it.
- **`poll` is an interface, not a call to one library.** `Host.settle` asks every extension that has the hook
  whether it has work (`ops`, `refs`) and to deliver; `Stalled` is "main is pending and no extension has work".

## Extension points

An extension may open a typed slot that others fill in their `provides`. This is how features compose without
naming each other in code.

| Slot (owner) | Filled by | Effect |
| --- | --- | --- |
| `stream::KIND` (`stream`) | `net` (TCP), `tls`, `quic`, `http` (bodies), `stdio` (pipes) | one `api.stream` table serves every byte stream |
| `http::PROTOCOL` (`http`) | `h2`, `h3`, `http1` | `api.http` speaks the versions whose extensions are present; it needs at least one (build check) |
| `dns::TRANSPORT` (`dns`) | `dns` itself (UDP, TCP), `tls` (DoT), `http` (DoH), `quic` (DoQ) | `Server.tls(...)` on a build without `tls` is `Unsupported` |
| `graph::TRANSFORMER` (`graph`) | `typescript` (`ts`, `tsx`, `jsx`) | the init loader transforms `.ts` only when `typescript` is present |
| `isolate::GRANT` (`isolate`) | every extension with a `ceiling` | each ceiling type knows how to narrow itself for a child isolate |

So HTTP/1.1 is not a flag inside the HTTP code: it is the `http1` extension, which provides one
`http::PROTOCOL` (its codec) and nothing else. It is off in the default manifest. With it off,
`HttpVersion.H1` in a `versions` list is `Unsupported`, an `http:` URL is spoken as prior-knowledge h2c, and no
HTTP/1 code is in the binary.

## The extensions

| Extension | Language | `api` | std modules | Requires | Optional | Links |
| --- | --- | --- | --- | --- | --- | --- |
| (core) | Zig | handles, errors, realm scaffolding | `abi`, `iana`, `errors`, `api`, `text`, `data`, `quansync` | | | V8 |
| `host` | Zig | `host` | | | | |
| `stdio` | Rust | `stdio` | `console` | | `loop` | |
| `time` | Rust | `time` | | | | |
| `random` | Rust | `random` | | | | |
| `graph` | Zig | `graph`, `context` | `graph` | | | |
| `typescript` | Rust | | `transformer/oxc` | `graph` | | oxc |
| `fs` | Rust (handles, async table), Zig (sync table) | `fs` | `fs` | | `loop` | |
| `loop` | Rust | `loop`, `handle`, `timer` | `loop` | | | `src/io` |
| `stream` | Rust | `stream` | `stream` | `loop` | | |
| `net` | Rust | `tcp`, `udp` | `net` | `stream` | | |
| `tls` | Rust | `tls` | `tls` | `stream` | | rustls, AWS-LC |
| `quic` | Rust | `quic` | `quic` | `net`, `tls` | | ngtcp2 |
| `h2` | Rust | `h2` | | `stream` | | nghttp2 |
| `h3` | Rust | `h3` | | `quic` | | nghttp3 |
| `http` | Rust | `http` | `http` | `stream` | `tls`, `dns` | |
| `http1` | Rust | | | `http` | | its codec |
| `dns` | Rust | `dns` | `dns` | `net` | `tls`, `http`, `quic` | hickory-proto |
| `channel` | Rust | `channel` | | | | |
| `isolate` | Zig | `isolate`, `snapshot` | `isolate` | `channel` | | |

The core is not an extension: it is what every extension is written against (the engine, scopes, the module map,
the handle and error machinery, the pure std modules). It has no `api` namespace of its own.

## Worked changes

**Build without QUIC.** Remove `"quic"` and `"h3"` from the manifest (two lines; the build would otherwise say
`h3 requires quic`). ngtcp2 and nghttp3 are no longer built or linked, `api.quic.*` and `api.h3.*` throw
`Unsupported`, `HttpVersion.H3` is `Unsupported` in `api.http`, DoQ is `Unsupported` in `api.dns`. No other
file changes.

**Turn HTTP/1.1 on.** Add `"http1"` after `"http"`. `api.http` accepts `HttpVersion.H1`, the server answers
HTTP/1.1 on its TCP listeners, `api.host.extensions()` lists `http1`.

**Add an extension** (say `sqlite`). Create `rust/crates/ext/sqlite/` with its descriptor, std module, declarations
and tests; add `"sqlite"` to the manifest. It gets `api.sqlite`, `origine:@std/sqlite`, its kinds' dispose
dispatch, its errors in `format`, its ceiling in `Host.Config.ceiling.sqlite` and its shell flags, without a
change to the host, the loader, `main.zig` or any other extension.

**Embed with less.** `Host.create(alloc, .{ .extensions = ext.only(&.{ "host", "fs", "graph" }) })` gives a host
that has three extensions, whatever the binary was built with.

## What goes away

`build.zig`'s per-feature options and `origine_config` fields, `FEATURES`, the Cargo feature lists and every
`#[cfg(feature)]` in `origine_api`, `registry.rs`'s `NATIVES`, `glue.zig`'s `Module` enum, `bindCapability`,
`installRustNatives`' namespace filter, `ensureRust` / `attachChannels`, the `needs` / `late` / `rustNamespaces`
tables of the glue, `std/modules.zig`, `Config.modules`, the fixed fields of `Host.Config`, and `netFlag` in
`main.zig`. `origine_api` itself is split: its shared parts (decode, encode, the class and native macros, the
host state) become the `origine_ext` support crate, and each feature's file becomes its extension's crate.

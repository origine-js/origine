# Implementation notes

For whoever implements the redesign. Every public function of `types/api.d.ts` and every std wrapper has a row
here that says **how it runs** (the way), **what to do** (the method: steps, and the existing code to reuse) and
**what to watch** (the notes: errors, edge cases, the test that proves it). The choices are made; where a row says
"decided", do not reopen it, and where it says "verify", check the named file before writing code.

Read in this order:

| File | Covers |
| --- | --- |
| [00-conventions.md](00-conventions.md) | the rules every native follows: arguments, errors, promises, handles, dispose, sinks, leases, tests |
| [01-extensions.md](01-extensions.md) | stage 0: the extension descriptor, the manifest, the lifecycle, the crate split; where today's code moves |
| [02-core.md](02-core.md) | errors, `abi` / `iana` generation, `host`, `stdio`, `time`, `random` |
| [03-loop.md](03-loop.md) | `loop`, `handle`, `timer` |
| [04-stream-net.md](04-stream-net.md) | `stream`, `tcp`, `udp` |
| [05-tls-quic.md](05-tls-quic.md) | `tls`, `quic` |
| [06-http-dns.md](06-http-dns.md) | `h2`, `h3`, `http`, `dns` |
| [07-fs.md](07-fs.md) | `fs` |
| [08-isolate-graph.md](08-isolate-graph.md) | `channel`, `isolate`, `snapshot`, `graph`, `context` |
| [09-std.md](09-std.md) | every `origine:@std/*` module |

## How to read a row

| Column | Meaning |
| --- | --- |
| **Way** | `sync`: returns or throws on the isolate thread. `sync fast`: also gets a V8 fast-call variant. `async`: returns a promise settled from the loop (an *operation*, counted in `stat.ops`). `event`: installs or removes a sink. |
| **Method** | numbered steps. A name in backticks with a path is code that exists today and is to be reused or moved, not rewritten. |
| **Notes** | the failure kinds in the order they are checked, then edge cases. "T:" names the behaviour a test must pin. |

## Ground rules

1. **Build little.** The owner is often on battery: batch edits, run the narrowest check that proves a change,
   run the full suite once per stage. Never build or test for x86_64-macos; aarch64-macos is the target and Linux
   is build-only.
2. **No `std.Io` in Zig** (see [AGENTS.md](../../../AGENTS.md)): files through `src/fs_light`, async work through
   `src/io`. No `std.debug.print`.
3. **Rust errors are enums**, one variant per cause, `Display` written once; no error text is built at a failure
   site (AGENTS.md). Section 3 of the conventions is how that reaches JS.
4. **Delete in the same change.** A stage that adds the new form removes the old one (README "Migration"); no
   alias, no deprecation period.
5. **One stage at a time**, in the order of [../README.md](../README.md) "Migration". Each stage ends with the
   tree building and its tests passing.
6. **What was not read.** These notes were written from the type files, the design documents, and the *outlines*
   (signatures and doc comments) of the sources named in each row; function bodies were read only where a row
   quotes behaviour. The loader, module-map and isolate internals were read least. Rows marked "verify" are
   where a body must be read before it is changed.

## Tasks (for delegation)

One task is one implementer's job: a few files, one crate or one module, a test that proves it. Give an
implementer **one task id**, this README, [00-conventions.md](00-conventions.md) (section 12 is how to work) and
the sections the task's "Read" column names; nothing else is needed. Tasks with the same **group** letter and all
dependencies done may run at the same time: they touch disjoint files.

Paths: Rust extension crates live in `rust/crates/ext/<name>/` (crate `origine_ext_<name>`), the support crate in
`rust/crates/origine_ext/`, Zig extensions in `src/ext/<name>/`, as stage 0 leaves them ([01-extensions.md](01-extensions.md)).
Stage 0 itself is specified and tasked in [01-extensions.md](01-extensions.md) (the extension-system design).

Decisions taken in the research report ([../research/api-shape.md](../research/api-shape.md)) are already written
into the rows; a task never reopens them. Where a row says "update / add … in `types/api.d.ts`", the declarations
are **already** changed (and the examples type-check with `deno check examples/*.ts`); the task only makes the
native match them.

| Id | Grp | Task | Depends | Files | Read | Done when |
| --- | --- | --- | --- | --- | --- | --- |
| **Stage 1: errors and enums** | | | | | | |
| E1 | a | One `Kind` enum and the `format` table generator (Zig + Rust + JS outputs) | stage 0 | `src/api/errno_codes.zig`, `src/gen_contracts.zig`, `build/errors/format.txt` (new) | 02 "Errors and enums", 00 §3 | generated Rust `Kind` and `format` exist; the Rust/JS formatter snapshot test passes |
| E1b | a | Generated namespace list over **every** extension in the tree, compiled or not: `[{ extension, path, functions[] }]` (`path` is the glue key in stage 0 and `net.quic`-style from stage 1), emitted as a Zig comptime table (for L2's stub tables and group members) | stage 0 | the same generator, reading every descriptor in `KNOWN` | research §9 "Agreed" | the table lists the `quic` namespace's functions in a build without `quic` |
| E2 | a | `abi` / `iana` generation from descriptors and IANA CSVs | stage 0 | `src/gen_contracts.zig`, `build/registries/*.csv` (new) | 02 first rows | `origine:@std/abi` and `iana` are generated; the pin test of `types/std/iana.d.ts` values passes |
| E3 | b | Native `OrigineError` / `ModuleError` classes, the realm hook, snapshot recovery, `error_value`, Zig `Call.fail` | E1 | core (`src/api/`), `origine_ext/src/error.rs` | 00 §3, 02 "realm hook" | the two T: of 02 (no import; snapshot restore `instanceof`) pass |
| E4 | c | Engine mapping tables with typed context: TLS | E3 | `rust/crates/ext/tls/` | 02 "Rust mapping tables" | one test per mapped variant over a pipe |
| E5 | c | The same: h2 / http | E3 | `rust/crates/ext/http/` | same | same |
| E6 | c | The same: dns, and `kind_of(io::Error)` | E3 | `rust/crates/ext/dns/`, `origine_ext/src/errno.rs` | same | same |
| E7 | d | Delete the errno cell, `ErrorDetail`, `IoError.check`, `settling`; glue `errors.js` re-exports the native classes | E4-E6 | `src/api/error_detail.zig`, `src/js/glue/{errors,util}.js`, `src/js/std/{errors,io}.js` | 00 §3 "Deleted" | stage 1 checklist row |
| **Stage 2: loop, stream, net** | | | | | | |
| S0 | a | The fake `api` and the std unit-test harness | types frozen | `src/tests/std/fake_api.js` (new), harness wiring | 09 "Rules" (Tests, Fake `api`) | a sample test of `writeAll` on the fake passes |
| L1 | a | Create **new** crates `ext/loop`, `ext/stream`, `ext/net` (empty tables, to be filled by L3-L7); move only the runtime table (`RuntimeEntry`, `create_runtime`, timers, `tick` / `wait` / `shutdown` hooks) from `origine_ext_io` into `ext/loop`, so `origine_ext_io` then depends on `origine_ext_loop`; `origine_ext_io` keeps the old `Io` / net surface untouched until L10 (its files are cyclic: `io.rs:22-28`, `conn.rs:29-32`, `sockstream.rs:26`, so they cannot be split by moving). Add `Owner`, `Teardown`, the dispose prototypes and `Owned` decoding to `origine_ext` | stage 1 | `rust/crates/ext/{loop,stream,net}/` (new), `rust/crates/ext/io/` (runtime table out), `rust/crates/origine_ext/` | 00 §5, §6; 04 "crates"; 01 crate table | builds; existing tests pass unchanged |
| L1b | a | Eager Rust attach: attach the Rust side at the first `Host.install` / `attach(scope)` (an isolate exists there, not in `Host.create`, `host.zig:303-307`); delete `ensureRust` / `attachChannels` (`host.zig:439-452`) | stage 1 | `src/api/host.zig`, the C entry points in `rust/src/api.rs` | 01 lifecycle, `host.zig:439-452` | every existing test passes; no native path calls `ensureRust` |
| L2 | b | Native lazy `api` builder: one frozen group object per group (`sys`, `io`, `net`) with a lazy member per known path, a lazy data property per top-level table, tables cached in the realm slot by path, sub-tables (`isolate.channel`, `graph.context`) built with their parent, stub tables (from E1b), freeze test; unmigrated namespaces served through stage 0's `bindNamespace` | L1, L1b, E1b | core bind path (`src/api/host.zig`, `src/ext/ext.zig`) | research §9 "What builds `api`" and "Agreed", 01 | `Object.isFrozen(api) && api.net.tcp === api.net.tcp`, the descriptor is a data property; a compiled-out extension's namespace exists and its functions throw |
| L3 | b | `api.io.loop`, `api.io.handle`, `api.io.timer` | L1 | `rust/crates/ext/loop/` | 03 | every T: of 03 |
| L4 | b | `ReadAhead`, `Credit`, `Chunk`, `Source`, `Prefixed`, leases (`LeaseProto`, table, recorded length), `stream::KIND` | L1 | `rust/crates/ext/stream/` (core types), `origine_ext` | 00 §8, §11; 04 "The stream core" | unit tests: credit returns on dispose after a JS `transfer()`; `Prefixed` serves queue, then in-flight, then socket; lease micro-benchmark recorded |
| L5 | c | `api.io.stream` table | L2, L4 | `rust/crates/ext/stream/` | 04 `api.io.stream` | every T: of that table; STARTTLS test of 00 §11 with the old TLS surface |
| L6 | d | `api.net.tcp` | L5 | `rust/crates/ext/net/src/tcp*` | 04 `api.net.tcp` | every T:; accept only while a reader exists |
| L7 | d | `api.net.udp` | L5 | `rust/crates/ext/net/src/udp*` | 04 `api.net.udp` | every T:; send errors surface on `send` |
| L8 | d | TLS stream kind moved into `origine_ext_tls` through `stream::KIND` (surface unchanged until stage 3) | L4 | `rust/crates/ext/{io,tls}/` | 04 "crates" | the stage-0 exception (TLS classes in io) is gone; TLS tests pass |
| L9 | a | std `loop`, `stream`, `net` on the fake api | S0 | `src/ext/{loop,stream,net}/std/*.js` | 09 `loop`, `stream`, `net` | their unit tests pass on the fake |
| L10 | e | Delete `Io`, the nine net classes, `glue/{io,net}.js`; run the examples | L3, L5-L9 | the deleted files, `types/` | README "Migration" stage 2 | stage 2 checklist row |
| **Stage 3: tls, fs, stdio** | | | | | | |
| T1 | a | `api.net.tls` | stage 2 | `rust/crates/ext/tls/` | 05 `api.net.tls` | every T:; TLS over TLS |
| F1 | a | `openBeneath` and the walk in Zig (`fs_light`), with the shared case table | stage 2 | `src/fs_light/`, `tests/confinement.txt` (new) | 07 "Confinement" | the case table and the 10k-iteration race test pass |
| F2 | a | The same walk over loop ops in Rust | stage 2 | `origine_io::fs` (`src/io` bridge) | 07 "Confinement" async row | the same case table passes |
| F3 | b | `api.fs` handles (`Dir`, `File`, `DirList`, `Rc<OwnedFd>`, owner), `sync` and `on(loop)` tables | F1, F2 | `rust/crates/ext/fs/`, `src/ext/fs/` | 07 | every T: of 07 (FIFO `metadata`, dispose with ops in flight) |
| C1 | a | `api.sys.stdio`, `api.sys.time`, `api.sys.random` | stage 2 | `rust/crates/ext/{stdio,time,random}/` (new) | 02 | every T: of 02 for them |
| T2 | c | std `tls`, `fs`, `console`; delete `origine:@std/io`, `debug`, grants | T1, F3, C1, S0 | `src/ext/{tls,fs,stdio}/std/*.js`, deletions | 09 | unit tests on the fake; stage 3 checklist row |
| **Stage 4: quic, h2, h3** | | | | | | |
| Q0 | a | `origine_quic::Connection::consume`; reading no longer extends credit | stage 3 | QUIC branch `rust/crates/origine_quic/` | 05 "prerequisite" | its engine-level T: |
| Q1 | b | Rebase QUIC onto the tables: `api.net.quic` with both read sides, push streams, number ids | Q0 | `rust/crates/ext/quic/` (new) | 05 `api.net.quic` | the branch's tests on the tables, pull and event |
| H1 | a | Reshape `api.net.h2` (one `Session` kind, `Fields`, numbers, `Prefixed` transport, no auto PING ack); move `h2.rs`, `fields.rs` **and the mappers `h2_error` / `conn_error`** (`http.rs`, used at `h2.rs:35-39`, `fields.rs:57,67`) to the new crate, and make `origine_ext_http` import them from it (so `http → h2`, never the reverse) | stage 3 | `rust/crates/ext/http/src/{h2,fields}.rs` and the two mappers → `rust/crates/ext/h2/` | 06 `api.net.h2` | `examples/h2-frames.ts` against the h2 test peer |
| H2 | c | `origine_h3` crate over nghttp3 | Q1 | `rust/crates/origine_h3/` (new) | 06 `api.net.h3` first two rows | engine tests over a QUIC pipe pair |
| H3 | d | `api.net.h3` (child of the connection, `window`, number ids) | H2 | `rust/crates/ext/h3/` (new) | 06 `api.net.h3` | a request/response round trip; disposing the connection disposes the session |
| Q2 | c | std `quic` | Q1, S0 | `src/ext/quic/std/quic.js` | 09 `quic` | unit tests on the fake |
| **Stage 5: http, dns** | | | | | | |
| P1 | a | `origine_http` client: URL parsing, pool, dial (consumes endpoint, uses resolver), redirects, push body streams, h2 provider | stage 4 | `rust/crates/ext/http/` | 06 `api.net.http` | redirect rules match today's JS client test table; pool slot T: |
| P2 | b | `origine_http` server, `drain` | P1 | same crate, `server*` files | 06 `api.net.http` server rows | `examples/http-server.ts` over h2c and TLS |
| P3 | b | h3 provider and the Alt-Svc path with `quic.fallback` | P1, H3 | same crate, `h3*` files | 06 dial row | an `Alt-Svc` origin is fetched over QUIC; with `fallback: false` a failed QUIC dial rejects |
| D1 | a | `api.net.dns`: `query`, dispose rule, `system()` doc | stage 4 | `rust/crates/ext/dns/` | 06 `api.net.dns` | every T: |
| P4 | c | std `http`, `dns`; delete `glue/http.js`, `glue/http/client.js`, the JS `lookup` hook | P2, D1, S0 | std files, deletions | 09 `http`, `dns` | stage 5 checklist row |
| **Stage 6: no glue** | | | | | | |
| G1 | a | Delete `src/js/glue/`, `glue.zig`, `native.bind`, `origine:@internal/handles`, the API template in the init snapshot | stage 5 | those files | research §9 "The init snapshot" | builds; all tests pass |
| G2 | a | Restrict std natives to `pure(table)` | stage 5 | `src/api/binding.zig`, std modules | runtime.md "Embedded modules" | a std native taking a scope fails to compile |
| G3 | b | Start-up benchmark before/after | G1 | none (measurement) | `docs/shell-performance.md` | no regression above 0.2 ms on hello world |
| **Stage 7** | | | | | | |
| R1 | a | Graph, context and isolate rows of 08, one task per table there | stage 6 | `src/ext/{graph,isolate}/` | 08 (read its "verify" notes first) | stage 7 checklist row |

## Stage checklist

| Stage | Done when |
| --- | --- |
| 0 extensions | the default manifest builds the same binary surface as today from descriptors; removing `"quic"` from the manifest builds and `origine` starts; `registry.rs`, `bindCapability` and the Cargo feature lists are gone |
| 1 errors and enums | every native failure is an `OrigineError` with `kind`, `op`, `context`; `rg "subject" rust/crates` finds no alert name or response code passed as text; the errno cell is gone |
| 2 loop, stream, net | `examples/echo-pull.ts`, `echo-event.ts` and `raw-vtable.ts` of the redesign run; a program that subscribes without `ref` exits; `Stalled` reports counts; the STARTTLS handover test passes; disposing a loop disposes its whole subtree (`stat().handles === 0`); `api` is built natively for the stage-2 namespaces |
| 3 tls, fs | TLS over TCP and TLS over TLS pass the existing managed tests rewritten on the tables; a symlink leading out of a `Dir` is `PermissionDenied` under a concurrent rename test |
| 4 quic, h2, h3 | the QUIC branch's tests pass on the tables in pull and event mode; `examples/h2-frames.ts` runs against the h2 server test peer |
| 5 http, dns | `examples/fetch.ts` and `http-server.ts` run over h2c and TLS; redirects follow the rules of the current JS client; `src/js/glue/http.js` is deleted |
| 6 no glue | `src/js/glue/` is deleted; the init snapshot has no API template; start-up time is not worse than before (`docs/shell-performance.md` method) |
| 7 graph, isolates | the `graph:` tests pass on `origine:@std/graph`; an isolate spawned with `none` cannot open a file |

# `channel`, `isolate`, `snapshot`, `graph`, `context`

These rows are the least grounded: the sources were read as outlines only. Each "verify" names what to read
first.

## `api.isolate.channel` (Rust, `rust/crates/ext/channel/`)

Starts from `channel.rs`: a process-wide registry of channel ends (`find`, `add_end`), `try_send` / `try_recv`,
parked waits settled by `service()`, and the move of ports between isolates (`check_port`, `move_out`,
`adopt_id`, `stash` / `unstash`).

The `Port` kind holds both end ids of one side (`tx`, `rx`) and replaces the JS `Port` class built by the glue
(`channel.brand`, `channel.setPortFactory` are deleted: the native makes `Port` objects itself).

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `create(capacity)` | sync | `channel_create`; return a frozen pair of `Port` handles, rooted in the host's root table. | `capacity` integer 1..=2^32-1 (`TypeError`). |
| `send(port, data, transfer)` | async | `channel_send`: serialize with `message.rs` (V8 `ValueSerializer`), move listed `ArrayBuffer`s and ports (`move_out`), `try_send`, park when full. | A value that cannot be cloned or an unlisted port: `TypeError`, synchronously, nothing moved. Peer closed: `BrokenPipe`. A port with a pending `recv` or a subscription cannot be transferred: `ResourceBusy`. |
| `recv(port)` | async | `channel_recv`; resolve frozen `{ from, data, transfer }` (`received_object`); `transfer` holds new `Port` handles and `ArrayBuffer`s. | Resolves `undefined` once the peer closed and everything was read (today it rejects `NotConnected`). Read side rules. |
| `subscribe(port, sink)` / `unsubscribe` | event | New: a hub per port in the extension slot; `service()` delivers queued messages to `sink.message` and then `sink.end()` once. | Sink `{ message, end }` required. A subscribed port does not keep the isolate alive. |
| `[Symbol.dispose]` | sync | `channel_close` / `close_handle`. | The peer's reads end after what was sent is read. |

## `api.isolate`, `api.isolate.snapshot` (Zig, `src/ext/isolate/`)

Starts from `src/api/isolate.zig` (`spawn(init, args_json, env_json, done, data, snapshot)`, `terminate`,
`outcome`, `failure`), `thread_isolate.zig` (`ThreadIsolate`, `Options`, `Outcome`) and `snapshot.zig`
(`create`, `fromFile`, `file`, `close`).

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `spawn(options)` | sync | 1 decode: every key required (`snapshot` may be `undefined`). 2 resolve `init` against `base` with the init loader's resolver (`init_loader.resolve`, giving `base` as the referrer). 3 narrow: build the child's `Host.Config` from `grant`, each part checked against this host's own ceiling by the owning extension's `narrow(parent_ceiling, requested) -> !Ceiling` (the `isolate::GRANT` slot): `fs` entries must resolve beneath the parent's root with access not above it; each `net` rule must be covered by a parent rule (add `NetRules::covers(rule)` to `origine_api_core/src/net_rules.rs`); `loops` and `isolates` not above the parent's remaining counts; `extensions` a subset of this host's. 4 serialize `data` and move `transfer` (the channel extension's stash). 5 `ThreadIsolate` start as `spawnImpl` does. The child host's `Config.extensions` is `grant.extensions`; its `api` is built from the same per-isolate templates, and every namespace of an extension it was not granted is a stub table whose functions throw (conventions: the namespace is always present). 6 return an `Isolate` handle (a Zig-owned handle, see [01-extensions.md](01-extensions.md)). | Any part above the ceiling: `PermissionDenied`, subject = the part (`fs:cache`, `net:10.0.0.0/8`). Past the isolate count: `QuotaExceeded`. `init` unresolvable: `NotFound`. Verify `spawnImpl` for how `args_json` / `env_json` are passed and keep that transport. |
| `id(isolate)` | sync | The thread isolate's id. | |
| `terminate(isolate)` | sync | `isolate.terminate`. | Idempotent. |
| `exit(isolate)` | async (not an operation) | A stored promise resolved when the thread ends (today's `done` port + `outcome`). The value: frozen `{ status, stage, error }`. | The child reports a failure as a small record `{ kind, op, subject, os, context, stage }` written by its shell path where `main`'s rejection is handled (`thread_isolate.zig` keeps only the Zig error name today: extend `ErrorInfo` capture to carry these fields); the parent rebuilds an `OrigineError` from it. A non-`OrigineError` rejection becomes kind `Unexpected` with `subject` = `String(error)` truncated to 256 bytes. Never rejects. A running isolate **is** work for `Stalled` purposes. |
| `snapshot.create(init, base)` | sync, blocks | `snapshot_api.create` with the init resolved against `base`. | `InvalidData` for an init that throws or needs I/O. |
| `snapshot.toBytes(snapshot)` | sync | `snapshot_api.file` (no compression option: the build's setting decides). | |
| `snapshot.fromBytes(bytes, init, base)` | sync | `snapshot_api.fromFile`. | `InvalidData` for another build, another init or changed sources. |

Dropped: `Snapshot.fromRaw`, `blob()`, `CreateConfig`. A `Snapshot` is a configuration value (reference
counted, collected).

## `api.graph`, `api.graph.context` (Zig, `src/ext/graph/`)

Starts from `src/api/graph.zig` and `context.zig` (the natives listed in `bindCapability`: `graph.create`,
`graph.close`, `graph.handler`, `graph.layer`, `graph.hook`, `graph.transform`, `graph.readSource`,
`graph.compileRequests`, `graph.bind`, …; `context.create`, `importSpecifier`, `evaluateSource`, `close`, …),
`src/managed/module_map.zig`, and the JS that shapes them today (`src/js/glue/graph.js`, `glue/graph/*.js`,
`src/js/std/graph/*.js`). **Verify by reading `context.zig`'s chain (`advanceResolve`, `advanceHooks`, `made`)
before changing anything here.**

The host's native plan elements stay. `origine:@std/graph` (JS, [09-std.md](09-std.md)) produces descriptors
the host already understands; the mapping is fixed:

| New descriptor | Existing native element |
| --- | --- |
| `relative()` | the `relative` resolver layer |
| `importMap(map)` | the `importMap` layer |
| `std({ include })` | the `origine` layer plus `origineProvider({ std: { include } })` |
| `files({ ops, dir, transform })` | `fsProvider` with `missing: 'skip'`, reading through the `Dir` handle's descriptor (sync table) or the loop (async table); `transform` as the maker's transformer for what it serves |
| `json({ ops, dir })` | the `json` provider, `missing: 'skip'` |
| a JS stage's `resolve` | a function resolver layer; `undefined` means "next layer" |
| a JS stage's `load` | a function hook |
| `Verdict.next()` / `source` / `link` / `exports` / `reject` | `ImportHook.next` / `source` (with the options carried as the maker result `{ import, transformer }`) / `link` / `exports` / `reject` |
| end of the list | a final native element that answers `NotFound` with the requested id as subject |
| `CodeCache.none / memory / dir` | the same code caches; `dir` takes `{ ops, dir }` and uses the `Dir`'s descriptor |
| `Retain` | the table's `retain` |

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `graph.create()` | sync | `graphCreate`; a Zig-owned `Graph` handle. | `api.graph.root` is gone: a program creates its graph. The init scope keeps its internal root graph. |
| `graph.declare(graph, recipe)` | sync | The `declare` path of `glue/graph.js` moved to Zig: validate that `recipe` is a descriptor made by `Recipe`, register a `declared` entry, return a `Module` handle. | Reads nothing. A recipe is recognised by a private brand set by a pure native of `origine:@std/graph` (as descriptors are today). |
| `graph.load(graph, ref)` | async | Today's `reference.load()`: read, transform, compile, create `declared` references for its static imports. One level; overlapping calls share one load. | `ModuleError` with `stage` = where it failed. |
| `graph.requests(graph, ref)` | sync | Frozen array of `{ specifier, reference }` once loaded. | Not loaded: `InvalidInput`. |
| `graph.evaluate(graph, ref, context)` | async | Bind and evaluate (linking included), as today. | A reference bound to another context: `InvalidInput`. |
| `graph.exports(graph, ref)` | sync | The live namespace. | Not evaluated: `InvalidInput`. |
| `graph.stage(graph, ref)` | sync | Map the reference's status to the `Stage` last completed (`declared` → `resolve`, `loaded` → `compile`, `evaluating` → `link`, `evaluated` → `evaluate`). | Decided mapping; an errored reference reports the stage that failed. |
| `[Symbol.dispose]` (Graph) | sync | `graphClose`. | Its references become `BadHandle`. |
| `[Symbol.dispose]` (Module) | sync | Today's `release(reference)`. | |
| `context.create(options)` | async | `context_api.create` with `loader` in place of `import`, `codeGeneration` in place of `security.codeGeneration`, and preloads as `{ source, values }` only (the `module` form is dropped: item 16 of the unintuitive list). | All four keys required. A failing preload: `ModuleError`, and the context is disposed. |
| `context.import(context, specifier)` | async | `importSpecifier`. | Resolves a `Module` handle. |
| `[Symbol.dispose]` (Context) | sync | `context_api.close`. | |
| per-context table | change | Remove `ImportCache` as an object: every context uses one table (table number 0 in `ModuleMap`'s key), and the cross-context "home" sharing, pins and re-homing are deleted. `Verdict.link` keeps working through the existing shared-link path. | Verify in `module_map.zig` which code exists only for shared tables (`pin`, `sweep` across contexts) before deleting; keep `retain: 'used'` within one context. |
| errors | change | `ModuleError` gains `stage`; `moduleFailure` (`glue/errors.js`) moves into the Zig failure path so the object is built natively like every other error. | `subject` = the id that failed, `referrer` = the importer. |

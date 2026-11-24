# `api.*` and `origine:@std/*`: review and redesign

Status: **proposal, nothing implemented.** It reviews the surface on `main` plus the pending QUIC branch
(worktree `agent-a8e8feac5f9855c35`, `docs/quic-design.md` and `types/quic.d.ts` there) against eight design
points, and replaces it with one design. The declarations and examples type-check (`deno check examples/*.ts`
in this directory); no native or JS runtime code was written or changed.

| File | What it holds |
| --- | --- |
| this file | the eight points as rules, the review, the redesign in one page, the decisions, migration |
| [api.md](api.md) | the vtable: rules, handles, lifetime, pull and event, flow control, errors, every namespace, implementation |
| [std.md](std.md) | `origine:@std/*`: rules, the module map, the wrapper patterns |
| [extensions.md](extensions.md) | the modular runtime init: an extension per feature, one manifest, the lifecycle |
| [runtime.md](runtime.md) | start-up, embedded modules, module map, loader, isolates, program lifetime |
| [types/api.d.ts](types/api.d.ts) | the `api` vtable: `Api` and the groups; one file per extension in [types/api/](types/api) |
| [types/std/](types/std) | one declaration file per `origine:@std/*` module |
| [examples/](examples) | eleven short programs, pull and event, high and low level |
| [impl/](impl/README.md) | implementation notes: for every function the way it runs, the method, and what to watch |

## The eight points, as rules

Each rule is written so a reviewer can answer yes or no for a given name.

1. **`api.*` is a vtable.** A namespace is a frozen table of native functions; an operation is a table function
   that takes its handle first. No getter and no JS sits between a program and a native. A handle is an instance
   of a native class, which exists for identity (`instanceof`) and release and has no other member.
2. **Wrappers are `origine:@std/*`.** Anything that exists for comfort (classes, `using`, iterators, loops over
   partial writes) is std, written in JS against the tables.
3. **std has no side effect of its own.** A std module may ship natives only if they are pure (text conversion,
   address parsing, freezing). Anything that touches the outside goes through an `api` the caller passed in.
4. **No hidden flow.** Nothing starts, closes, retries, falls back, shares or keeps alive unless the call that
   does it is written in the program.
5. **Resources are released by a statement in the program, and release has one spelling.** Every resource (a
   vtable handle, a lease, a std wrapper, a reader, a subscription) implements `[Symbol.dispose]` or
   `[Symbol.asyncDispose]` and nothing else: no `close`, `release`, `unref` or `free` exists, in the natives or
   in std. The statement is `using` / `await using`, or a call of the symbol method where no scope fits. A
   buffer is taken by `event.buffer()`. Garbage collection releases nothing. The program stays alive because it `ref`'d something
   and awaits `loop.run()`, never because an object exists.
6. **No magic values.** A failure is an enum with typed context and one formatter; no text is built at the
   failure site and nothing matches on text. A protocol number is the standard's number under the standard's
   name. Every other value has an exported alias (`Access.Read`), and limits are options the caller sets.
7. **High level and low level are both native.** `api.net.http` (with `fetch`) does pooling, protocol selection and
   redirects natively; `api.net.tcp`, `api.net.udp`, `api.net.tls`, `api.net.quic`, `api.net.h2`, `api.net.h3` expose the layers,
   flow control included.
8. **Pull and event, where both make sense.** Everything that produces a sequence can be asked (`read`,
   `accept`, `next`) or can push to a handler table (`subscribe`), over the same handle.

## Review of the current design

What exists is careful about names and costs ([api-guidelines.md](../api-guidelines.md) is kept, and extended by
rule 6). The problems are structural: where things live, who owns them and how many shapes one idea has.

| # | Finding | Evidence |
| --- | --- | --- |
| 1 | `api` is assembled by JS glue: lazy getters, a `late` set of capabilities that can only be built after binding, a `settling` wrapper per Rust namespace, an errno cell saved and restored around every access. | [src/js/glue/index.js](../../src/js/glue/index.js) |
| 1 | A function lives in one of four places depending on the subsystem: on an `Io` object (`io.tcp.connect(addr)`), on a capability taking `io` (`api.http.connect(io, …)`, `api.dns.resolver(io, …)`), on a value (`tlsClient.connect(stream, …)`), or on a grant (`grant.dirOpenFile(dir, …)`). `api.net` holds only classes "for `instanceof`". | [types/io.d.ts](../../types/io.d.ts), [types/net.d.ts](../../types/net.d.ts), [types/http.d.ts](../../types/http.d.ts) |
| 2 | The message-level HTTP client and server (sessions, pool, redirects, `fetch`) are 741 lines of JS inside `api.http`, not std and not native. std has wrappers for files only. | [src/js/glue/http.js](../../src/js/glue/http.js) |
| 2 | Files have three vocabularies: the grant's raw operations, Zig-style `origine:@std/io` and Rust-style snake_case `origine:@std/fs`; "`fs` means three things" and "`Dir.cwd()` is not the working directory" are items 21 and 22 of the unintuitive list. | [api-unintuitive.md](../api-unintuitive.md) |
| 3 | `origine:@std/debug` writes to stderr through a native with no capability. `origine:@std/io` reaches glue state (`IoError.check` reads a per-grant detail kept in the glue) through the private module `origine:@internal/handles`. | [src/js/std/debug.js](../../src/js/std/debug.js), [native-handles.md](../native-handles.md) |
| 4 | A stream closes itself once the peer finished and the write side was ended. The first `register` call starts the flow, so handlers registered a turn later miss events (items 6 and 8). | [types/net.d.ts](../../types/net.d.ts) |
| 4 | Contexts whose handlers use the same `ImportCache` object share evaluated modules by default, which crosses the realm boundary without a word at the call site. | [types/context.d.ts](../../types/context.d.ts) |
| 4 | A created isolate is not narrowed by its creator: it gets the embedder's whole ceiling. `http.connect` turns `localhost` into `127.0.0.1`. A raw sync fs operation returns `undefined` on failure and only `IoError.check` throws (item 11). | [api-design.md](../api-design.md) 4.6, [net-grant.md](../net-grant.md) |
| 5 | A `Lease` that is never released "is garbage collected like any buffer". Sockets and TLS values are owned by the cppgc heap: "close frees, collection drops". | [types/net.d.ts](../../types/net.d.ts), [http-design.md](../http-design.md) |
| 5 | Three keep-alive rules: socket handlers never keep the program alive (`await io.run()`, which tracks "every object that started flowing"); HTTP sessions, servers and pools always do; an event port does while it has a handler. A wrong guess ends the program with a bare `Stalled`. | [types/io.d.ts](../../types/io.d.ts), [types/http.d.ts](../../types/http.d.ts), [types/host.d.ts](../../types/host.d.ts) |
| 5 | One received HTTP chunk has up to three release steps: `Lease.unref()`, `consume(bytes)` and `Exchange.release()`. | [types/http.d.ts](../../types/http.d.ts) |
| 6 | Error context is text in `subject`: a TLS alert's name, a DNS response code, a certificate reason. An isolate's failure is a bare error name (`InitFailed`, item 10). Messages are concatenated in the glue. | [types/generated/errno.d.ts](../../types/generated/errno.d.ts), [src/js/glue/errors.js](../../src/js/glue/errors.js) |
| 6 | Two error domains (`IoError`, `HostError`) with origine-invented numbers; `IoError.BadHandle` does not exist (item 14); the same mistake is `InvalidInput` or `BadHandle` depending on the grant (item 13); `ImportErrorCode = 10 \| 20 \| 23 \| 30 \| 31`. | [types/std/graph.d.ts](../../types/std/graph.d.ts) |
| 6 | Protocol numbers are written by hand (`reset(code?)`: "8 is CANCEL"); frame types and modes are string literals with no exported constant; read-ahead (8 chunks), chunk size (16 KiB) and slab size are constants in the implementation. | [types/http.d.ts](../../types/http.d.ts), `rust/crates/origine_api/src/sub.rs` |
| 7 | `fetch` is JS glue, needs a pull-mode pool and a JS `lookup` callback. HTTP/3 is declared and throws. QUIC is unmerged and pull-only. (HTTP/2 only is a decision, not a finding: HTTP/1.1 is left out on purpose.) | [http-design.md](../http-design.md), QUIC worktree |
| 7 | Flow control is spelled five ways: `consume`, `submitWindowUpdate`, lease release, `pause()` and the fixed read-ahead. | [types/http.d.ts](../../types/http.d.ts), [types/net.d.ts](../../types/net.d.ts) |
| 8 | Each mode is a class, and each protocol repeats them: 32 classes for unshaped, pull and event forms of streams, listeners, datagram sockets, TLS streams, HTTP/2 sessions, exchanges, sessions, servers and ports, with `toPulling()` / `toEvented()` conversions that fail depending on state. Files, DNS and `fetch` are pull only; HTTP/3 and QUIC event mode do not exist. | [types/net.d.ts](../../types/net.d.ts), [types/tls.d.ts](../../types/tls.d.ts), [types/http.d.ts](../../types/http.d.ts) |

What the review keeps: the embedder's ceiling as the only authority, addresses instead of names in every
address slot, required options with no hidden defaults at trust boundaries, sans-io protocol engines behind
`Transport`, `event.buffer()` and leases, the graph as the only thing that can run a module, and the guidelines.

## The redesign in one page

```
  userland            node compatibility, sandboxes, test runners
  origine:@std/*      pure JS (plus pure natives): Loop, Stream, TcpListener, Client.fetch, Fs, ...
  api.*               frozen tables of native functions over opaque handles      <- the only authority
  natives             Zig (fs, graph, contexts, isolates) and Rust (loop, net, tls, quic, http, dns)
```

| Decision | In place of | Rule |
| --- | --- | --- |
| `api.<ns>.<fn>(handle, …)`: tables of natives, built natively per realm; no glue; native classes for identity and release only | getters, glue, Rust-defined classes with methods | 1 |
| One `api.io.stream` table for TCP, TLS, QUIC streams, HTTP bodies and stdio | six stream classes per transport | 1, 8 |
| The read side of a handle is free, pulled or subscribed; `subscribe` takes all handlers at once | unshaped / pull / event classes, `register` one by one | 4, 8 |
| A `Lease` is ownership and receive credit: disposing it is the flow control | `unref` + `consume` + `release`, fixed read-ahead | 5, 7 |
| Nothing is `ref`'d by default; `loop.run()` resolves when no ref is left; nothing closes itself | three keep-alive rules, self-closing streams | 4, 5 |
| An open handle is rooted by its loop; garbage collection never closes anything | cppgc-owned sockets and values, collected leases | 5 |
| `[Symbol.dispose]` / `[Symbol.asyncDispose]` are the only release, from the raw handle up to std | `close()`, `unref()`, `release()`, `end()` per class, `using` on some classes only | 5 |
| One `OrigineError`: `kind` enum, typed `context`, `op`, one `format`; thrown by sync and async alike | two domains, errno cell, `IoError.check`, text context | 4, 6 |
| `origine:@std/abi` (origine's enums) and `origine:@std/iana` (the standards' numbers), generated | string literals, hand-written codes | 6 |
| `api.net.http`: native client and server with `fetch`, HTTP/2 and HTTP/3 (HTTP/1.1 as an optional extension); bodies are streams | JS glue over HTTP/2 only | 7 |
| The runtime is built from extensions: one descriptor per feature, one manifest that enables them | a feature named in about ten files, lazy special-case init | 4 |
| A `Dir` handle is the authority for files; two tables of the same shape, `api.fs.sync` and `api.fs.on(loop)` | grants, descriptors, `plain` / `hardened`, `Dir.cwd()` | 1, 4 |
| std wrappers take `api` (through a `Loop`), so a narrowed or virtual `api` is one more table | natives reached through `import.meta.native` and glue state | 2, 3 |
| A context's module table is its own; sharing is `Verdict.link`, written out | shared `ImportCache` | 4 |
| An isolate gets the grant its creator wrote, starting from `none` | the whole ceiling | 4 |

Before and after, an echo server in event mode:

```js
// today
const io = api.io.create({});
const server = io.tcp.listen(addr).evented();
server.register('connection', unshaped => {
  const conn = unshaped.evented();
  conn.register('data', ev => { const chunk = ev.buffer(); conn.queued.put(chunk); chunk.unref(); });
  conn.register('end', () => conn.end('write'));      // the stream then closes itself
});
await io.run();                                        // waits for "what started flowing"
```

```js
// redesign (examples/echo-event.ts)
await using loop = Loop.create(api);
const listener = TcpListener.bind(loop, addr, { backlog: BACKLOG });
listener.subscribe({
  connection(conn) {
    conn.subscribe({
      data(event) { using chunk = event.buffer(); conn.write(chunk); },
      end() { void conn.shutdown(Shutdown.Write).then(() => conn[Symbol.asyncDispose]()); },
      error(error) { void conn[Symbol.asyncDispose](); },
    });
  },
  error(error) { void listener[Symbol.asyncDispose](); },
});
listener.ref();                                        // the program says what keeps it alive
await loop.run();
```

## Decisions

Settled with the project owner on 2026-11-11.

| # | Decision | Status |
| --- | --- | --- |
| 1 | **HTTP/1.1 is an optional extension (`http1`), off in the default build.** `api.net.http` speaks HTTP/2 and HTTP/3; HTTP/1.1 is treated as a legacy protocol and is left out on purpose. A build that wants it adds one line to the manifest ([extensions.md](extensions.md)). There is no `api.h1` table. | amended |
| 2 | **Native classes are fine.** Each handle kind is an instance of a native class exposed in its namespace (`api.io.stream.Stream`), for `instanceof` and release. Operations stay table functions. | added |
| 3 | **The runtime init is a set of extensions**: one descriptor per feature, one manifest that enables them ([extensions.md](extensions.md)). | added |
| 4 | **Release is the dispose symbols only**, in the natives and in std: no `close`, `release` or other name. | accepted |
| 5 | One fs wrapper, Rust vocabulary in camelCase; `origine:@std/io` (Zig style) is deleted. | accepted |
| 6 | Error kinds are names, not numbers; natives capture no stack unless `--error-stacks`. | accepted |
| 7 | Garbage collection releases nothing: an undisposed handle stays open until its loop is disposed. | accepted |
| 8 | Nothing is `ref`'d by default, servers included. | accepted |
| 9 | origine's own enums are strings; only standards' values are numbers. | accepted |
| 10 | `origine:@std/debug` is removed; the init phase has no output. | accepted |
| 11 | No implicit module sharing between contexts. | accepted |
| 12 | `grant` is required for `spawn`; `init` resolves against an explicit `base`. | accepted |
| 13 | A lease-returning read answers `undefined` at the end of a stream; a copying read answers 0. | accepted |
| 14 | The detaching fs operations (`readInto`, `*Move`) are dropped. | accepted |
| 16 | `api` is grouped: `api.sys`, `api.io` and `api.net` are groups of tables (`net.{tcp,udp,tls,quic,h2,h3,http,dns}`); `api.fs`, `api.isolate` and `api.graph` are tables that hold their sub-tables (`isolate.channel`, `isolate.snapshot`, `graph.context`). `types/api.d.ts` is split into `types/api/<extension>.d.ts`. | added |
| 15 | HTTP/3 at the low level is stream-level, in both modes (`next` and `subscribe`, as `api.net.h2` and `api.net.quic`); `api.net.h2` stays frame-level in both modes. | amended |

Taken on 2026-11-14 from the research report ([research/api-shape.md](research/api-shape.md)), and written
into [impl/](impl/README.md):

| # | Decision |
| --- | --- |
| 16 | `origine_api` is split into one crate per extension in stage 0 (owner). |
| 17 | `OrigineError` and `ModuleError` are native classes made by core in every realm (also the snapshot-building one, recovered after restore); `origine:@std/errors` re-exports them (owner). |
| 18 | One owner tree: every resource handle has one owner; three relations, *owns*, *consumes*, *uses*; accepted connections belong to the loop, leases to the loop, a body to its exchange, an `h3` session to its QUIC connection; `http.client` consumes its QUIC endpoint and uses its resolver. |
| 19 | A lease's credit is returned by its dispose from the recorded length; the program may detach the buffer itself. |
| 20 | Consuming a stream hands over its unread input (`Prefixed`): nothing is lost and nothing is refused for it. |
| 21 | QUIC, h2 and h3 bodies are push sources: the lease adopts the engine's buffer, no second copy. |
| 22 | QUIC and HTTP/3 stream ids are `number`. |
| 23 | QUIC connections have two read sides, streams and datagrams. `attach` returns a socket id used as `via`. |
| 24 | One microtask checkpoint per handle per delivery pass, not per event. |
| 25 | `fs.listDir` / `next` replace `readDir`'s shared cursor; `metadata` never opens the final component. |
| 26 | HTTP/3 to TCP fallback is the required option `quic.fallback`; the client's TLS options take `versions`. |
| 27 | `tcp.bind` checks the connect rule; UDP send errors surface on the write side; UDP has a `chunk` option. |
| 28 | `api` is built natively from stage 2 on; stage 6 only deletes the glue. |

Confirmed with decision 2: operations stay table functions (rule 1). A native class is for identity and release
only and never gains a method. Nothing in this proposal is open.

## Migration

Each stage leaves a working tree; the old surface is deleted in the stage that replaces it, not deprecated.

| Stage | Work | Deletes |
| --- | --- | --- |
| 0 | The extension system: a descriptor per extension (Zig, plus Rust for a Rust-backed one), the manifest (a set of optional extensions), generic host loops over hooks; today's features moved into extensions with their current surface and the JS glue kept; `origine_api` split into the support crate `origine_ext` and one crate per stage-0 extension (`io`, `fs`, `tls`, `http`, `dns`, `channel`) | `FEATURES` / `if_feature` and the per-feature build lines, the `quic` flag, the crate `origine_api` and its feature list, the hand-kept `NATIVES` list, `needs` on natives, the `switch` of `bindCapability`, `std/modules.zig`, `Config.modules` |
| 1 | Generate `origine:@std/abi` and `origine:@std/iana`; one native `OrigineError` class per realm with `kind`, `op`, `context`, and `format` generated into Rust and JS; Rust enums map to kinds and typed context instead of `subject` text | `IoError` / `HostError` split, `origine:@std/errno`, the errno cell |
| 2 | Split `origine_ext_io` into `loop`, `stream`, `net`; the owner tree; `api` built natively (unmigrated namespaces through `bindNamespace`); `api.io.loop`, `api.io.handle`, `api.io.timer`, `api.io.stream`, `api.net.tcp`, `api.net.udp`; `ref` / `run`, window and lease credit, `Prefixed` handover, `stream::KIND` (the TLS stream kind moves to `tls`); `origine:@std/loop`, `stream`, `net` | `Io` class and its tables, the nine net classes, `src/js/glue/{io,net}.js` |
| 3 | `api.net.tls` (two-step handshake, server tickets), `api.fs` (`Dir` authority, confinement in the open path), `origine:@std/tls`, `origine:@std/fs`, `origine:@std/console` | TLS stream classes, grants and descriptors, `origine:@std/io`, `origine:@std/debug` |
| 4 | Rebase the QUIC branch onto the tables (`api.net.quic`, event mode added), reshape `api.net.h2`, add `api.net.h3` | `protocols.h2` classes, `HeaderList` |
| 5 | Native `api.net.http` (`origine_http`: pool, redirects, server, over the `h2` and `h3` extensions), `origine:@std/http`, `origine:@std/dns`; `http1` only if and when someone wants it | `src/js/glue/http.js`, `glue/http/client.js`, the JS `lookup` hook |
| 6 | Nothing left to build (stage 2 made `api` native); std natives restricted to pure ones | `src/js/glue/`, `native.bind`, `origine:@internal/handles`, the API template in the init snapshot |
| 7 | `origine:@std/graph` (stages), per-context module tables, isolate grants and exit information | the hook / maker / layer split, shared `ImportCache`, `InitFailed` as a string |

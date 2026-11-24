# Report: api shape and glue removal (research, read-only)

> **Layout note (2026-11).** This report was written against the flat `api.<namespace>` layout. `api` is now grouped (README decision 16): `host`, `stdio`, `time`, `random` are `api.sys.*`; `loop`, `handle`, `timer`, `stream` are `api.io.*`; `tcp`, `udp`, `tls`, `quic`, `h2`, `h3`, `http`, `dns` are `api.net.*`; `channel` and `snapshot` are `api.isolate.*`; `context` is `api.graph.context`. Paths and line numbers below are the old ones.

Scope: `docs/redesign/` (README, api.md, std.md, extensions.md, types/, impl/00-09) against the code on
`docs/api-redesign` and the QUIC branch `worktree-agent-a8e8feac5f9855c35` (bf64566). Citations are
`file:line`. "Rule n" is the redesign README's eight rules.

## 0. Summary
The design is sound in its main moves: tables over handles, one stream table, leases as credit, explicit ref,
one error class. The flaws are at the seams, in five clusters:
1. **Consumption races** (tls/h2/h3/quic.attach/http.server): a sync `take()` cannot stop a receive that
   is already in the kernel, and queued *input* is neither handed over nor refused.
2. **Lease integrity**: JS can detach a lease itself (`lease.buffer.transfer()`, transfer lists), which
   leaks credit forever. Credit has to be returned by dispose from the lease's recorded length, never derived
   from the buffer.
3. **Push engines through a pull trait**: `StreamKind::fill` makes QUIC, h2 bodies and h3 copy every byte
   twice.
4. **Native `api` vs JS std**: natives create `OrigineError` from a std JS module that may not be
   evaluated in the realm. The lazy namespaces on a frozen `api` are unverified (identity may break).
5. **Ownership gaps**: `h3.client` borrows its QUIC conn, `http.body` is a second handle for one resource,
   `fs` children are both "strong" and `Weak`.

None of them needs the rules changed. Each needs one sentence in api.md and a native-side rule.

## 0.5 The design, and what each interface is responsible for

### Why a vtable over handles
- **Authority is the object you hold.** `main(api)` gets every permission the program has, as data. A
  library gets only what it is passed, and a narrowed `api` is another frozen object with tables
  replaced (`origine:@std/api`). There is no ambient global to patch.
- **The handle comes first, with no `this`.** A function can be destructured, stored, wrapped or replaced by JS
  of the same shape (a virtual fs is an `FsOps` object). That is what makes `api` composable and std testable
  against a fake.
- **A handle is an identity, not an object with behaviour.** Its native class exists for `instanceof` (the
  brand) and for the one release spelling (`[Symbol.dispose]` / `[Symbol.asyncDispose]`). All state lives in the
  native core, so V8 sees no JS between the program and the syscall, and there is nothing to monkey-patch.
- **Comfort lives in std, cost in the natives.** Classes, iterators, "write all", timeouts and `using`
  wrappers are JS in `origine:@std/*` over the tables. Natives do only what costs or needs authority, so the
  two layers can change independently.
- **Lifetime is explicit.** A loop (or a root `Dir`) roots what it owns, GC frees nothing, `ref` is the only
  keep-alive, and disposal is the only release. A leak is therefore visible (`loop.stat`), never a
  collector-timing bug.

### Shared value types
| Interface | Responsible for |
| --- | --- |
| `Handle<K>` | An unforgeable reference to host state. The brand `K` makes passing the wrong kind a `TypeError`. |
| `HandleClass<H>` | The native class of a kind, exposed in its namespace (`api.tcp.Listener`): `instanceof` only, and not constructible. |
| `AsyncResource` / `SyncResource` | The two release shapes. Async for things whose teardown needs a loop turn (sockets, sessions), sync for things that close at once (files, ports, graphs). Configuration values have neither: they are immutable and collected. |
| `Lease` | Received bytes the program owns. Disposing it frees the memory **and** returns receive credit, so "done with this chunk" is the flow control. |
| `Addr` | A socket address as plain data, so no name is ever dialed implicitly. |
| `Fields` | HTTP header fields in wire order, duplicates kept. Validated when they cross into a native. |
| `DataEvent` / `DatagramEvent` | One delivery in event mode, valid only during the handler. `buffer()` takes it as a lease with no copy. Otherwise it is recycled. |
| `StreamSink`, `ListenerSink`, `DatagramSink`, … | A handler table given whole at `subscribe`, so no event can arrive before its handler exists, and registration order does not matter. |
| `StreamLimits` | The tunable capacities (`window`, `chunk`, `send`) that used to be constants: receive window, delivery size, send queue. |

### The namespaces
| Table | Responsible for | Why it is separate |
| --- | --- | --- |
| `HostVt` | The program's inputs: init specifier, args, env, CPU count, the extensions present | Read-only facts about the process. Presence (`extensions`) is queryable, so nothing has to be probed. |
| `StdioVt` | Writing to stdout/stderr (blocking, for diagnostics) or a stdio pipe as a stream | Output is an authority. It replaces `origine:@std/debug`, which wrote with none. |
| `TimeVt`, `RandomVt` | Clocks and the CSPRNG | Both observe the outside, so they are authorities and belong in `api`, not std. |
| `LoopVt` | Creates an I/O loop (backend choice), `run` (wait until no ref'd handle is left), `stat` (counts) | The loop is the owner of every async resource and the unit of keep-alive. |
| `HandleVt` | What every loop-owned handle answers, written once: `disposed`, `cancel` (reject pending ops, keep the handle), `ref`/`unref` (keep `run` pending), `loop` | Lifecycle is the same for a socket, a timer or a session. One table stops each namespace from growing its own `close`/`ref`/`cancel` spelling (the review's 32 classes). |
| `TimerVt` | A timer handle: `wait` (pull) or `arm` with a sink (event) | Timeouts are explicit: a timer the program holds and can cancel, never a hidden option. |
| `StreamVt` (+ `StreamOps`) | Every byte stream: read by lease, copy, or subscription. `write` takes what fits. `writable`/`flush`/`shutdown`, limits. `from` adopts a JS stream | One table serves TCP, TLS, QUIC streams, HTTP bodies and pipes, so code written for streams works on all of them, and flow control is one mechanism. |
| `TcpVt` | Sockets as two-step handles (`socket` then `connect`, or `listen` then `accept`/`subscribe`), the ceiling check on bind/connect/listen | A handle exists before the slow step, so the step can be cancelled by name. |
| `UdpVt` | Datagram sockets: whole-datagram `send` (never partial), `recv` or subscribe | Datagrams have no credit. Beyond the window the kernel drops, and the type says so. |
| `TlsVt` | Immutable configs (roots, identity, sessions, client/server config), then `client`/`server` over **any** stream (consuming it), then `handshake` | Configuration is reusable data. The connection is a stream. Splitting wrap from handshake keeps "nothing is sent" until the program asks. |
| `QuicVt` | Endpoints that consume UDP sockets, connections, streams (as `api.stream` streams), datagrams, paths, CONNECTION_CLOSE | QUIC is a transport like TCP+TLS, so its streams reuse `StreamVt` and only the QUIC-specific acts (`reset`, `stop`, `end`) are here. |
| `H2Vt` | HTTP/2 at **frame** level: frames in, frames out, explicit `consume` for window credit | For proxies, tests and protocol work, where nothing may be implied. `api.http` covers the message level. |
| `H3Vt` | HTTP/3 at stream-event level over a QUIC connection (nghttp3 owns control and QPACK streams) | Frame level makes no sense once QPACK and the control streams are internal (decision 15). |
| `HttpVt` | Message-level client (pool, version selection, redirects, `fetch`) and server, all native. Bodies are `api.stream` streams | Rule 7: the high level is native too, so `fetch` needs no JS glue, and its flow control is the stream's lease credit. |
| `DnsVt` | Resolvers built from explicit options (`system()` *returns* the machine's config rather than using it implicitly), `lookup` and raw `query` | Name resolution is an authority and a cost, so it is always an object the program made. |
| `FsVt` / `FsOps<M>` | `root` gives a `Dir` (the authority), `restrict` attenuates it, and two tables of one shape do the operations: `sync` (blocking) and `on(loop)` (async) | The `Dir` handle replaces grants, ids and `cwd`. One shape for both modes lets std write each operation once (`quansync`) and lets a virtual fs be a JS object. |
| `ChannelVt` | Message ports between isolates, pull or subscribe | The only way isolates talk. Transfer is explicit. |
| `IsolateVt` | Spawn an isolate with an explicit grant (starting from nothing), terminate, await its exit | Rule 4: a child gets what its creator wrote, never the whole ceiling. |
| `SnapshotVt` | Snapshot an init graph to bytes and back | Start-up caching as an explicit, keyed value. |
| `GraphVt` / `ContextVt` | Module graphs (declare, load, evaluate, exports) and realms with a loader that decides every import | The module system as functions over handles, so sandboxes and test runners are userland (runtime.md). |
| `Api` | The frozen set of all tables: the program's whole authority | Every key is always present. A missing feature throws `Unsupported` when called, never `undefined`. |
| `Main` | The entry point. The returned promise ends the program | Program lifetime is the promise plus `ref`, never "objects still exist". |

## 0.6 Ownership, redesigned: one owner tree

The three ownership gaps (H1, P1, F1) come from one missing rule. api.md §2 names two owners (a loop, a
`Dir`) but has no general relation, and it says nothing about handles passed inside options. This section
fixes both. It replaces api.md §2's "Owners" bullet and impl/00 §5's rooting row.

### Three relations, no others
| Relation | Meaning | Where it occurs |
| --- | --- | --- |
| **owns** | The parent disposes the child before itself, and keeps the child's JS object alive while the child is open. Each handle has exactly one owner, fixed at creation. | everything in the tree below |
| **consumes** | The resource moves into a new handle at the **same place in the tree**. The old handle becomes a husk (`BadHandle`). Refused with `ResourceBusy` while it has a pending op, a sink or unsent output. Unread input moves with it (L5). | `tls.client/server(under)`, `h2.client/server(under)`, `quic.attach(socket)`, `http.server` listeners and endpoint, `http.client` endpoint |
| **uses** | The user keeps a counted reference to a shared handle and does not own it. If the program disposes the used handle, the user's next operation that needs it fails `BadHandle`, with `subject` = the option name (`'resolver'`). | `http.client`'s `resolver` (one resolver serves many clients) |

Configuration values (TLS roots, identities, configs, snapshots) are none of these: they are immutable,
reference-counted and collected.

### The tree
```
host
├─ Loop
│  ├─ Timer · TcpListener · UdpSocket · Resolver · Stream (tcp, pipe, from())
│  │    a consumer (TlsStream, H2Session) takes the slot of what it consumed
│  ├─ TcpStream accepted by a listener          owned by the loop, not the listener
│  ├─ QuicEndpoint
│  │    └─ QuicConn ─┬─ QuicStream
│  │                 └─ H3Session
│  ├─ HttpClient ─┬─ QuicEndpoint (consumed)
│  │              └─ HttpExchange ─ BodyStream (─ H2Session over a CONNECT tunnel)
│  └─ HttpServer ─┬─ listeners, QuicEndpoint (consumed)
│                 └─ HttpExchange ─ BodyStream
├─ Dir (root) ─ Dir · File
└─ Port · Graph · Context
Leases: owned by the loop of the stream they came from, never by the stream.
```

Opinions this tree states, each on purpose:
- **Accepted connections belong to the loop, not the listener.** Closing a server socket must not drop the
  connections it already handed out. That is the expected behaviour of every socket API.
- **An endpoint's connections die with it.** They cannot outlive their sockets, so here ownership is
  forced, not chosen.
- **`http.client` with HTTP/3 consumes its endpoint**, as the server already does. With a borrowed endpoint
  the QUIC connections would be owned by the endpoint but pooled by the client: two masters, and disposing
  either one would break the other in a way neither can see. One client, one endpoint.
- **`resolver` is used, not owned.** Several clients sharing one resolver and its cache is the normal case.
  It is the only "uses" edge. Keep it that way: every new option that takes a handle must pick consume or
  use in its doc, and use only when sharing is the point.
- **Leases belong to the loop.** Received bytes stay valid after their stream is disposed: `using chunk`
  outlives `await using conn` when the chunk was read in an outer scope. The stream's window is gone, so
  disposing such a lease only frees memory.

### Mechanism (native, one implementation)
- `struct Owner { children: RefCell<Slab<Child>> }` is embedded in every core that can own: loop, endpoint,
  conn, client, server, exchange, `Dir`. `Child { core: Rc<dyn Teardown>, object: Global<Object> }` is the
  strong reference that roots the child's JS object. A child keeps `owner: Weak<…>` and `slot: usize`, so
  disposing a child removes it in O(1). This replaces `IoCore.roots` (impl/00:85) and `FsHandle.children`
  (impl/07:13).
- **Order:** an owner disposes its children newest first (stack order, like nested `using`), then itself.
  A `File` goes before its `Dir`, a client before the resolver it used, a stream before its connection.
- **Async:** an owner's `[Symbol.asyncDispose]` starts every child's teardown at once, and resolves when
  all of them and its own close are done. It never rejects.
- **Counting:** `api.loop.stat(loop).handles` counts the whole subtree, so a forgotten exchange or accepted
  connection shows up there.

### H1: HTTP/3 over a QUIC connection
The session is a **child** of the connection, not its consumer. Consuming it would lock the program out of
`quic.info`, `paths`, `end` and datagrams (HTTP/3 datagrams, RFC 9297, travel on the connection).
- `h3.client(conn, …)` / `server` take the connection's **stream side**. While the session lives,
  `quic.acceptStream`, `quic.subscribe` and `quic.open` on that connection are `ResourceBusy`. Every other
  `quic.*` call keeps working.
- One session per connection. HTTP/3's control and QPACK streams cannot be opened twice, so a second
  `h3.client` on the same connection is `InvalidInput`, even after the first was disposed.
- Disposing the session resets the request streams it still has open (`H3_REQUEST_CANCELLED`) and gives the
  stream side back. After that the connection is good for `end` and datagrams only. Say this in the doc of
  `h3.client`.
- Disposing the connection disposes the session first, so a session can never outlive its connection.

### P1: HTTP bodies
The body stream is a **child** of its exchange. `body(x)` returns the same handle every call.
- Disposing the body while the HTTP stream is unfinished resets it: `NO_ERROR` when our side already
  finished (a server that sent its whole response and does not want the rest of the request, RFC 9113
  §8.1), otherwise `CANCEL` / `H3_REQUEST_CANCELLED`. `head` and `trailers` then reject `Canceled`.
- Disposing the exchange disposes the body first.
- The pool slot comes back the moment the HTTP stream is over (finished both ways, or reset), whichever
  handle caused it. A program that drained the body and forgot the exchange holds no connection slot, only a
  husk that `stat.handles` counts.

### F1: files under directories
A `Dir` is an owner like the others, and a `File` or sub-`Dir` is its child. Async operations hold an `Rc` of
the descriptor (F4), so a `Dir` disposed with operations in flight closes its fd when the last one finishes.
A root `Dir` (from `api.fs.root`) is owned by the host, because a file has nothing to do with a loop.

## 1. Loop and stream

### Flaws
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| L1 | api.md:41-43, impl/00:117-119 | A lease is a `Uint8Array` over a carved `BackingStore` (`pinned.rs:266-274`). The program can call `lease.buffer.transfer()` or put it in a transfer list (`api.channel.send`). That detaches the buffer outside native control. Dispose then sees "detached, idempotent" (impl/00:118) and does not return credit, so the stream's window never reopens and the stream stalls for good. | Allow it, and stop deriving credit from the buffer. The lease table entry (impl/00:119) records the length and a `disposed` flag. Dispose returns that length as credit whether or not JS already detached the buffer, and uses the flag, not `buffer.detached`, for idempotency. This is memory-safe: a carved store holds the slab alive (`pinned.rs:257-274`), and the pump never writes into a slab window it already carved, so a transferred buffer keeps its bytes. Bonus: `transfer` becomes a zero-copy hand-off to another isolate. Cost: a transferred chunk pins its slab (up to 64 KiB) until every buffer over it is gone. Conventions 8 says: "a lease's credit is returned by its dispose, never by its buffer". |
| L2 | impl/00:117 | The plan is to `SetPrototype(LeaseProto)` on every new typed array. That costs a prototype transition per lease, and V8 typed-array fast paths assume the intrinsic prototype map. The cost is unmeasured. | Make the lease map once per realm: create the first lease, set its prototype, then reuse that map. V8 caches the prototype transition, so measure it (benchmark: 1M `read` → dispose). Fallback: a plain `Uint8Array`, with dispose on `api.stream.dispose(lease)`. That breaks rule 5, so it is a decision for the owner (Q3). |
| L3 | api.md:113, impl/00:106 | A microtask checkpoint after **every** event. At 16 KiB chunks and 1 GB/s that is about 60k checkpoints a second, and an empty checkpoint is not free. That undercuts event mode's "no promise per item" claim (api.md:103). | Checkpoint once per delivered batch per hub (all ready events of one handle in one turn), and document "microtasks run between batches, not between events". The order inside a handle stays the same. |
| L4 | impl/04:13 | `StreamKind::fill(GuestBuf)` is pull-shaped. QUIC (`origine_quic` buffers stream data from ngtcp2's callback), h2 bodies (nghttp2's `on_data_chunk`) and h3 already hold the bytes, so `fill` adds a second copy into the slab. | Add `enum Source { Fill(…), Push }`. A push kind calls `ReadAhead::push(Chunk::Owned(Vec<u8>))`, and the lease wraps that `Vec` with `new_backing_store_from_vec` (no copy). The credit maths does not change. Only TCP, TLS and pipes use `Fill`. |
| L5 | impl/00:87, impl/05:23 | Consuming a stream (`StreamArg::take`, `Conn::idle` at `conn.rs:145-157`) refuses only on pending reads, a hub, queued output and ended sides. In the redesign the pump starts on the first read (impl/04:14), and a cancelled read leaves the pump running with **bytes queued** and possibly **a receive in flight** (io_uring cannot cancel synchronously). `take()` then either drops those bytes or loses them to a late completion. STARTTLS-style code (read a banner, then `tls.client`) hits this. | The consumer reads through a native transport interface over the old stream's read side, not the bare socket. `take()` stops the pump from arming new receives and returns `Prefixed { queue, inflight, kind }` as the consumer's `StreamKind`. Its `fill` serves queued chunks first, then waits for the receive already in flight, then passes straight through to the socket (no cost once the prefix is drained). Everything stays native chunks and never becomes leases. Bytes the program already holds as leases stay the program's. `ResourceBusy` only for a pending op, a sink, or unsent output. |
| L6 | api.md:80-86, impl/03:22 | `run(loop)` resolves when `refs == 0`. A ref'd handle whose resource failed (a listener with EMFILE in a loop, a stream after `error`) keeps `run` pending forever, which is silent. | That is acceptable by rule 4, but make `Stalled` reachable: count a ref'd handle in the `failed` state separately in `Stalled`'s context (`failed`). The stall report can then name it. No behaviour change. |
| L7 | types/api.d.ts:274-284 | `HandleVt` takes `Owned` only. `Dir`, `File`, `Port`, `Graph` and `Context` have no `disposed` query, but api.md:66-67 promises `api.handle.disposed(h)` for every husk. | Widen `disposed(handle: Handle<string>)`. Keep `cancel`/`ref`/`unref`/`loop` on `Owned`. |
| L8 | types/api.d.ts:352 | `stream.from(loop, ops, limits)` calls JS from the loop. A re-entrant call (`ops.read` calling `api.stream.read` on the same handle) is not specified. | That call is `ResourceBusy` (the read side is `Pull` while `fill` runs). Say it in the row. |

### Revised signatures
```ts
interface HandleVt { disposed(handle: Handle<string>): boolean; cancel(h: Owned): number; ref(h: Owned): void; unref(h: Owned): void; loop(h: Owned): Loop; }
// LoopStat gains the count that explains a stall
interface LoopStat { readonly handles: number; readonly refs: number; readonly ops: number; readonly leases: number; readonly failed: number }
```

## 2. TCP and UDP
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| T1 | impl/04:49 | The listener pump keeps up to `backlog` connections accepted but not delivered. A paused or unsubscribed listener then accepts on the kernel's behalf, which defeats the kernel backlog's backpressure. | Accept only while the read side is `Event`, not paused, or a pull is pending. Otherwise leave connections in the kernel queue. |
| T2 | types/api.d.ts:416, impl/04:61 | `udp.bind` requires `{ send, window }`, but `UdpOptions` has no `chunk`. Event mode fixes it at 65535 (impl/00:132), so one subscribed socket pins 64 KiB slabs for small datagrams. | Add `chunk` (max receive size per datagram) to `UdpOptions` and use it for the event-mode receive size and `truncated`. |
| T3 | impl/04:63 | A send error on a queued datagram "is reported to the error sink or the next recv". In pull mode that turns a *send* failure into a *receive* rejection, which is a hidden flow (rule 4). | Report it on the next `send`/`writable` instead (the write side), never on the read side. |
| T4 | types/api.d.ts:380 | `tcp.bind(stream, local)` checks the **listen** rule for a socket that will only connect, so a client that pins its source port needs a listen grant. | Check the connect rule plus the local address being one the host owns. Or keep the listen rule but document it. Owner decides (Q6). |

Signature change: `interface UdpOptions { readonly send: number; readonly window: number; readonly chunk: number }`.

## 3. fs
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| F1 | impl/07:13 vs :15 | `children: Vec<Weak<FsHandle>>` (line 13) contradicts "rooted through its ancestor's `children` (strong while open)" (line 15). Removal is also O(n), and a long-lived root `Dir` collects every file ever opened. | A `Dir` is an `Owner` (§0.6): a slab of strong children, removal in O(1), the JS object rooted from the slab entry. |
| F2 | impl/07:50 | `metadata` opens the final component "read-only" on non-Linux. `open(O_RDONLY)` on a FIFO **blocks** (sync) or holds a loop worker (async). On macOS it also needs read permission that `stat` does not need. | Darwin: resolve the parent with the walk, then `fstatat(parentfd, last, 0)` with the walk's own symlink follow (the target is resolved by the walk, never by the kernel). Linux: `O_PATH`. Never open the final component just to stat it. |
| F3 | impl/07:23 | "Other systems: the walk." Darwin may now have a kernel beneath-only flag (FreeBSD has `O_RESOLVE_BENEATH`). Not verified in this repo. | Check the Darwin SDK headers at stage 3. If the flag exists, use it like `openat2`. Otherwise keep the walk. Either way the shared `tests/confinement.txt` table applies. |
| F4 | types/api.d.ts:937, :974 | `Dir`/`File` are `SyncResource`, but `fs.on(loop)` runs ops on loops. A `Dir` disposed while ops on two loops are in flight needs a refcounted fd. "Close when the op completes" (impl/07:61) handles one op, not several. | The fd lives in an `Rc<OwnedFd>`, and each async op holds a clone. Dispose marks the handle and drops the handle's clone. The descriptor closes when the last op finishes. |
| F5 | types/api.d.ts:948-949 | `readDir(dir, max)` uses the `Dir` descriptor's own position, so a `Dir` used for `openFile` and also listed shares the cursor with any copy (`restrict` dups the fd, and dup'd fds share the offset). | Have `readDir` take a separate handle: `listDir(dir, path) → DirList` (a `SyncResource` with its own fd), then `next(list, max)`. That also gives listing one release. |
| F6 | impl/07:54 | Async `read(file, buffer)` reads into host memory and copies at completion: one extra copy for every async file read. | Accept it, and say it in the type comment (guidelines checklist 2). The detaching variant was dropped on purpose (decision 14). |

```ts
interface FsVt { /* … */ listDir(dir: Dir, path: string): DirList }      // DirList = SyncResource<'fs.list'>
interface FsOps<M> { next(list: DirList, max: number): Result<M, readonly DirEntry[]> }   // replaces readDir
```

## 4. QUIC
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| Q1 | types/api.d.ts:577, :687-691, impl/05:77 | `streamId` is a `bigint`, and `H3Sink.data(streamId: bigint, …)` allocates a BigInt **per event**. Stream ids are < 2^62, and reaching 2^53 needs 2^51 streams on one connection, which is impossible under any stream limit. | Use `number` for every QUIC and H3 stream id, and document the bound as "ids above 2^53 are a `ProtocolError`". |
| Q2 | impl/05:75, branch `docs/quic-design.md:91-95` | The branch returns stream credit "when bytes are read". The redesign wants credit at lease dispose. The two conflict unless `origine_quic` gets an explicit `consume(id, n)` and stops extending MAX_STREAM_DATA on read. | Make it a stage-4 prerequisite: `Connection::consume(id, n)` (ngtcp2 `extend_max_stream_offset` + `extend_max_offset`), and nothing implicit in `read`. Use a push source (L4). |
| Q3 | types/api.d.ts:528 | `connect(…, { via: Addr })` picks a socket by address. Two attached sockets on the same address (dual-stack wildcard, or `SO_REUSEPORT`) are ambiguous. | `attach` returns an index or a `QuicPath` id. `via` takes that id. Or forbid attaching two sockets with equal `local`. |
| Q4 | types/api.d.ts:589 | `recvDatagram` is pull, and `QuicConnSink.datagram` is the event form. A subscription takes the conn's read side, so streams and datagrams cannot be read in different modes (pull streams while datagrams are events). Both share one `ReadSide`. | Give each producer its own read side: `acceptStream` / `subscribe` for streams, `recvDatagram` / `subscribeDatagrams` for datagrams. This matches rule 8 per sequence. |
| Q5 | impl/05:57 | "Drop the oldest beyond 64 queued" datagrams is a hidden constant (rule 6). | Make it `QuicLimits.datagrams` (count). |

```ts
interface QuicVt {
  attach(endpoint: QuicEndpoint, socket: UdpSocket): number;            // the socket's id on this endpoint
  connect(endpoint: QuicEndpoint, config: QuicClientConfig, options: { to: Addr; servername: string; via: number; limits: QuicLimits }): QuicConn;
  streamId(stream: QuicStream): number;
  subscribe(conn: QuicConn, sink: { stream(s: QuicStream): void; closed(info: QuicCloseInfo): void }): void;
  subscribeDatagrams(conn: QuicConn, sink: { datagram(e: DataEvent): void }): void;
  unsubscribeDatagrams(conn: QuicConn): void;
}
interface QuicLimits { /* … */ readonly datagrams: number }   // datagrams queued for the program before the oldest is dropped
```

## 5. h2 and h3
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| H1 | types/api.d.ts:699, impl/06:43 | `h3.client(conn, …)` does **not** consume the conn ("stays the caller's to dispose"). `h2.client(under)` does consume. If the program disposes the conn, the session dangles. This breaks api.md:69-72 ("consuming is disposing"). | Make the session a child of the conn (§0.6): it takes the conn's stream read side, and disposing the conn disposes the session first. The conn stays usable for `info`, `paths`, `end` and datagrams. |
| H2 | types/api.d.ts:685-694 | H3 was event-only when this was written (decision 15, since amended: both modes, `client` takes no sink and `subscribe` does), but `H3Sink.data` hands out `DataEvent` leases with no stated credit rule. impl/06:42 says credit returns at lease dispose. The `DataEvent` type comment does not say so. | Say it in the type: "credit returns to the QUIC stream when the lease is disposed". `H3Options` needs a `window` (per-stream receive credit), otherwise the QUIC limits apply silently. |
| H3 | types/api.d.ts:627-629 | An h2 DATA frame's lease is "memory only", with credit through `consume`. A program that disposes the lease and forgets `consume` stalls, which is by design. But the pull `next()` lease is created through the lease table with a dead `Weak` (impl/00:121), so `stat.leases` counts it. Good. | No change. Note in api.md §5 that `stat.leases` counts them too. |
| H4 | impl/06:19 | Settings ACK: "verify nghttp2 acknowledges SETTINGS itself". It does, unless `NGHTTP2_OPT_NO_AUTO_PING_ACK`-like options are set. The frame-level contract (types/api.d.ts:648: "PINGs are not answered") requires `nghttp2_option_set_no_auto_ping_ack(1)`. There is no equivalent option for SETTINGS ACK. | State it: SETTINGS are acknowledged by the engine (RFC-required) and PINGs are not. Drop `ack` from `settings()`. Keep it on `ping()`. |

```ts
interface H3Options { readonly headers: number; readonly qpack: number; readonly window: number }
interface H3Vt { client(conn: QuicConn, options: H3Options): H3Session /* amended: the sink moved to `subscribe`, `next` added */ ; /* was: client(conn, options, sink) */ /* a child of conn; takes its stream read side */ }
// all H3 stream ids: number
```

## 6. http (native)
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| P1 | types/api.d.ts:826-827, impl/06:79 | `body(exchange)` returns a second `AsyncResource` for the same resource. Disposing the body vs disposing the exchange is unspecified: does disposing the body reset the stream, and is the exchange then a husk? | The body is a **child** of the exchange (§0.6). Disposing it unfinished resets the HTTP stream. Disposing the exchange disposes the body. The pool slot returns when the HTTP stream is over. |
| P2 | impl/06:77 | `fetch` is sync, and pool-queue overflow (`WouldBlock`, types/api.d.ts:750) is detected "later". It is not stated whether it throws or rejects `head`. | Queue-full is known at call time, so throw synchronously (sync-function rule, impl/00:73). Everything else rejects `head`. |
| P3 | types/api.d.ts:767 | A 307/308 with `Body.Stream` is `Unsupported` (impl/06:70), surfaced only when the redirect arrives. | Keep it, but document it in the `HttpRequest.body` comment and in `redirect`. std `Client.fetch` can offer `{ body: bytes }` to make redirects work. |
| P4 | impl/06:68 | H3 fallback: "on failure remove the entry and fall back to the TCP path once". That is a hidden retry (rule 4: "nothing retries or falls back"). | Make it an option, `alt: { fallback: boolean }`, required when `versions` has `H3`. Or have the H3 dial failure reject `head` with the cause and let std retry. Recommend the option (Q7). |
| P5 | types/api.d.ts:737 | The client TLS options take `roots/identity/sessions` but no `versions`, so TLS versions are fixed implicitly. | Add `versions: readonly TlsVersion[]` (required, as in `TlsClientOptions`). |
| P6 | impl/06:65 | `trait HttpStream::next()` is pull. Bodies should be push sources (L4). | Implement h2/h3 body chunks as `ReadAhead::push`. `consume` is called from the credit hook. |

## 7. dns
| # | Where | Flaw | Fix |
| --- | --- | --- | --- |
| D1 | impl/06:99 | `system()` reads `/etc/resolv.conf` and `/etc/hosts` synchronously on the isolate thread, which is not in the "never block" list (impl/00:77). | Add it to the list, or make it async on a loop: `system(loop)`. Recommend adding it to the list (small files, called once). |
| D2 | types/api.d.ts:892 | macOS resolution does not come from `/etc/resolv.conf` (scoped resolvers live in configd), so `system()` is wrong on the dev platform. | Document "resolv.conf view only". On Darwin, read `scutil --dns`-equivalent data through `SCDynamicStore` later. Owner decides whether that is in scope (Q8). |
| D3 | types/api.d.ts:897 | `query` returns raw RDATA and `lookup` returns addresses, but there is no way to get the resolved CNAME chain or TTL for `lookup`. That is fine for now. | No change. |

## 8. std
Patterns that are actually pure and testable:
1. **A fake `api` is the test harness.** Every std wrapper takes `api` (through `Loop`), so std unit tests run
   against a JS object of `Api`'s shape (`origine:@std/api`'s `override` on a stub). Ship
   `tests/std/fake-api.ts`, with an in-memory loop, streams as queues and leases as `Uint8Array` with a dispose
   counter. Tests then assert the native call sequence: `writeAll` loops on `write`, waits on `writable`, and
   leaks no lease. No host, no sockets.
2. **No module state** (impl/09:12) plus **no handle at evaluation**: assert it with a snapshot test that
   evaluates every std module with `api` undefined.
3. **`quansync` for `Fs`**: one body, two tables. The fake `FsOps<'sync'>` and `FsOps<'async'>` test both paths
   with one test table.
4. **`deadline(resource, ms, op)`** must cancel *and* dispose the timer it created, or every timeout leaks a
   `Timer` handle (std.md:133 creates one implicitly). Make `deadline` take a `Timer` the caller owns, or
   document that it creates and disposes one per call.
5. **`Reader` and `Subscription` are `Disposable`**, and disposing them gives the read side back
   (`unsubscribe`, or `cancel` for a pending pull). This is std's job, not native. Test it on the fake.
6. **`for await (using chunk of reader)`**: an early `break` must also cancel a pending read. Test: break, then
   `readState === 'idle'`.

Flaw S1: std.md:17-20 says "std is snapshot-safe … `api` is bound after restore". But `OrigineError` is std JS
that natives instantiate (impl/00:56). See G3.

## 9. Glue removal, mechanically

### What builds `api` after restore
1. **Phase 3 (host_init)**: each extension's state is created from its ceiling (extensions.md:164).
2. **Per isolate, once**: core builds one `FunctionTemplate` per native of every enabled namespace and one class
   template per kind, all lazily per namespace and cached in isolate data. Templates hold no authority. They
   *can* be in the engine snapshot (their callbacks are external references), which removes template creation
   from start-up. Recommend that, with a measurement.
3. **Per realm (bind)**: `api` comes from an `ObjectTemplate` with one `SetLazyDataProperty` per *known*
   namespace (impl/01:57). The getter builds the frozen null-prototype table plus classes and **caches it in
   the realm's extension slot**, and every later call returns the cached object. That makes identity
   (`api.tcp === api.tcp`) independent of whether V8 replaces the lazy property on a frozen object (impl/01:57
   leaves that unverified; G2).
4. Absent or denied extensions get a table of the same keys whose functions throw `Unsupported` or
   `PermissionDenied`, from one shared native, so `api` always has every key (api.md:22-24).
5. `main(api, data)` is called with that object. No JS runs between restore and `main` except core std
   (`errors`, `abi`) if they are not in the snapshot.

### The init snapshot
- **Removed**: the glue module graph (`src/api/glue.zig` whole: `factory`, `initialize`, `ensure`,
  `retainHandles`, `adoptRestored`), the bundle in `context_slot`/`glue_handles` slots (`glue.zig:9-20`), the
  errno cell (`glue.zig:96-106`), `origine:@internal/handles`, and every glue module listed in
  `glue.zig:21`.
- **Kept**: the init graph and the std modules it imports, plus **always** `origine:@std/errors` and
  `origine:@std/abi` (G3).
- **Key**: the fingerprint gains the manifest hash (extensions.md:173), and drops the glue sources.

### Gaps
| # | Where | Gap | Fix |
| --- | --- | --- | --- |
| G1 | api.md:242, extensions.md:164 | "Lazy per namespace" and "templates made on first use" (api.md:249) need isolate data that survives across realms. Today Rust classes are made per realm late (`index.js:53-56`). | Cache templates per isolate in `HostState`. Make functions per realm. |
| G2 | impl/01:57 | It is unverified whether a lazy data property survives `SetIntegrityLevel(kFrozen)`. If V8 does not replace it on access, each access re-runs the getter. | Cache in the getter (above), plus a test: `Object.isFrozen(api) && api.tcp === api.tcp && Object.getOwnPropertyDescriptor(api,'tcp').value === api.tcp`. If the descriptor shows an accessor, rule 1 ("no getter") is visibly broken, and the fallback is to build all namespaces eagerly (measure, G4). |
| G3 | impl/00:56 | Natives fetch `OrigineError` "from the `origine:@std/errors` module namespace". If the init graph never imports it, it is not in the realm, and a native failure has no class. The same goes for a realm made by `api.context.create`: natives bound there run in their creation realm, so only realms that hold an `api` matter. | Core evaluates `origine:@std/errors` (pure, no natives) into **every realm it binds `api` in**, in the engine snapshot, and stores the constructor's prototype in the realm slot. Nothing else is forced. |
| G4 | (risk) | Start-up cost. Today the API template is snapshot memory, so restore pays nothing until a getter fires. Afterwards: namespace build = k × `GetFunction` (about 1 µs each) plus class templates. Hello world touching `host`, `stdio` and `loop` is about 30 functions, so well under 0.1 ms. The risk is eager fallback (G2): about 250 functions, about 0.3 ms. | Benchmark hello world before/after (`hyperfine`, 200 runs, warm cache) at stage 6, and in stage 2 for the first native tables. Budget: no regression above 0.2 ms. |
| G5 | index.js:59-80 | Today the getter saves and restores the errno cell around binding (a sync fs error must survive a capability access). After stage 1 there is no cell, so nothing replaces it. | None. Note it so nobody ports it. |

### Recommendation: do not wait for stage 6
Build `api` natively from **stage 2**: the new namespaces (`loop`, `handle`, `timer`, `stream`, `tcp`, `udp`)
go straight onto the native lazy `api`. Glue keeps serving only the namespaces not yet migrated, through the
same lazy-property mechanism (a namespace whose builder calls the old glue factory). Each stage then deletes
its glue module, and stage 6 only removes the snapshot template and the last factories. That avoids writing
new tables against `native.bind` and then porting them again.

### Agreed with the extension session (ext-design-2), 2026-11-14
**Status: agreed, no open disagreement.** The extension session records the same contract in
`docs/redesign/research/extension-system.md` §5. The "conflict" rows in the table below are resolved this way:
- **Missing extension**: the namespace is always present and its functions throw `Unsupported`
  (`PermissionDenied` when `available` is false). Reading `api.quic` never throws. *Condition*: the stub's
  function names come from a list generated over every extension in the tree (the generator that makes
  `Kind`/abi, stage 1), not from compiled crates. Stage 0 keeps today's getter behaviour (no surface change).
- **Lazy mechanism**: a lazy data property, the table cached in the per-realm slot, plus the freeze test.
  Fallback: eager build. No accessor.
- **Timing**: stage 0 makes the binding generic (`bindNamespace`) and splits no crates. Stage 2 adds the native
  lazy builder with eager Rust attach and `realm_release`. Unmigrated namespaces are served through
  `bindNamespace` behind the same property. Stage 6 only deletes. *Consequence*: from stage 2 the glue no
  longer returns the frozen `full`/`basic` objects (`src/js/glue/index.js:96`), only per-capability
  builders, and `basic` vs `full` becomes each namespace's `available`.
- **Core at bind** (*superseded by Q13, which the owner approved; sent to the extension session, reply
  pending*: core makes one native `OrigineError` per realm, and nothing is forced into the snapshot). Original
  terms: from stage 1, `errors` and `abi` are forced into the init snapshot's module set, so restore evaluates
  nothing. Only realms made without a snapshot (`api.context`) evaluate them at bind. A child
  isolate gets the same template, with stub tables for extensions it was not granted.
- **Descriptor**: the extension session owns the spec. In stage 0 the Rust descriptor is a flat `natives` list
  (namespace taken from `path`). In stage 2 it becomes `Namespace { name, functions, kinds }`, and `kinds`
  carries `owned` and the dispose shape. `optional` is a runtime `Unsupported` naming the extension.
- **Side effect** (accepted): `origine:@std/net` and `dns/presets`, embedded in every build today
  (`src/api/std/modules.zig:7-17`), disappear from builds without their extension.
- **Owner decision (2026-11-14): split `origine_api` into one crate per extension.** This overrides both
  reports' recommendation to defer the split to stages 2-5. Consequence: stage 0 must first break the module
  cycles the extension report lists (its G1: `io.rs` ↔ `net`/`stream`/`conn`/`sub`, `net.rs`'s TLS
  endpoint, `stream.rs` → `fs`/`tls`, `h2.rs`/`fields.rs` → `http`, `dns.rs` → `tls`). How the extension
  report does it (its §2.9, edges E1-E9, and §3 steps 10-16), at the granularity of one crate per stage-0
  extension:
  - The crates are `origine_ext` (support), `origine_ext_io` (io, conn, sub, net, stream, udp, sockstream
    and the runtime table; owns `io` and `net`), `origine_ext_fs`, `origine_ext_tls`, `origine_ext_http`
    (h2, http, fields), `origine_ext_dns` and `origine_ext_channel`. The registry and C entry points move
    to the root crate.
  - `stream::KIND` is **not** built in stage 0. The three TLS stream classes move into `origine_ext_io` behind
    its `tls` feature (their paths stay `tls.*`), so the edge `tls → io` is one-way. This is the one
    temporary exception to "a namespace belongs to one extension".
  - The finer split (`loop`/`stream`/`net`, `h2`/`http`) stays with stages 2-5.

  Consequence for §10: stage 2's spine (c) also introduces `stream::KIND` and moves the TLS stream kind out
  of `origine_ext_io` into `tls`, which removes the exception. §10's per-crate parallel tracks hold from
  stage 2 on.

The comparison as it stood before the replies:

| Topic | Extension report | This report | Status |
| --- | --- | --- | --- |
| One extension owns each namespace; namespace dependency = `requires` | §5.1 | §9.1 | **same** |
| Table holds natives, classes and nested frozen sub-tables, no constants | §5.2 | (implied) | **same**; adopt theirs |
| One namespace built from Zig + Rust halves, keys disjoint (`fs`) | §5.3 | not covered | **adopt theirs** |
| Nothing of `api` in a snapshot; templates per isolate, functions per realm | §2.7, §5.5 | §9 steps 2-3 | **same**; their note that templates are per isolate (`class.rs:158-209`) confirms G1 |
| One generated `Kind` over every known extension; an extension raises only its own kinds plus core kinds | §5.6 | §9.3 | **same**; adopt their "only declared plus core" rule |
| Per-namespace availability is a host-time predicate (`Needs` → `Namespace.available`) | §2.2, G2 | not covered | **adopt theirs**. It decides which stub table a namespace gets (`PermissionDenied` vs `Unsupported`). |
| **A namespace of a missing extension** | throwing *on access* (`api.quic` itself throws), open | present table whose functions throw | **conflict**. Recommend the table: api.md:22-24 says "a namespace is always present", so `const { connect } = api.quic` must not throw, and `api.host.extensions()` is the probe. |
| **Lazy mechanism** | "lazy accessor per namespace" | lazy data property, value cached in the per-realm slot | **wording conflict**: an accessor breaks rule 1 ("no getter"). Agree on a lazy data property with cached identity, plus the G2 test. Fallback: eager build. |
| **When `api` becomes native** | stage 6 (stage 0 keeps the glue, `bindCapability` becomes a generic `bindNamespace`) | from stage 2 for new namespaces | **sequencing conflict, compatible**. Stage 0 does their generic `bindNamespace`. Stage 2 (which also brings their eager Rust attach) adds the native lazy `api` builder for `loop/handle/timer/stream/tcp/udp`, with old namespaces served through `bindNamespace`. Stage 6 only deletes. |
| Per-realm cache needs a realm-release hook into Rust | G8: `origine_api_realm_release(key)` | needs a per-realm slot | **dependency**: §9 step 3 requires their `realm_release` hook (stage 0, step 5). |
| `OrigineError` and `abi` always evaluated where `api` is bound | not covered | §9.3, G3 | **to agree**: add it to core's lifecycle ("realm: bind"). |
| Isolate grant: child `api` from the same template, other extensions as stub tables | not covered | §9.5 | **to agree**. |
| Std natives contribute external references in extension order; 32-module cap | §2.7 | `pure(table)` only | **same**; the cap still applies. |
| Crate split per feature in stages 2-5 | Q1 | §10 parallel tracks by crate | **same**, but the owner since decided to split in stage 0 (see above). |

The six points as sent (all agreed):
1. Descriptor `api` = `Namespace { name, functions, kinds }`. A namespace belongs to one extension, and `Op` =
   `ns.fn`. Slot providers (`stream::KIND`, `http::PROTOCOL`) add no names to another extension's namespace.
2. `api` is built natively after restore as above (lazy, cached per realm). All *known* namespaces are present,
   and absent ones get `Unsupported` tables. Nothing of `api` goes into the snapshot.
3. Core owns `OrigineError`, and `errors`/`abi` are always evaluated where `api` is bound. Extensions declare
   `errors: [Kind { context type }]`, and the generator unions them. Kinds are names.
4. A namespace's natives may unwrap kinds only from `requires` extensions. An `optional` dependency is a
   runtime `Unsupported` naming the missing extension (`fs.on`, `stdio.stream`).
5. An isolate grant's `extensions` is a subset of the creator's. The child's `api` comes from the same template,
   with the rest as `Unsupported` tables.
6. Std modules are per extension, with pure natives only (`pure(table)`), embedded only when the extension is
   compiled. `abi`/`iana` are generated for every known extension.

## 10. Order of work in stages 2-6
| Stage | Serial spine | Parallel once the spine lands |
| --- | --- | --- |
| 2 | (a) handle core: `Owned`, roots, dispose prototypes, `live`, native lazy `api` (G1-G3). (b) `loop`/`handle`/`timer`. (c) `ReadAhead` + `Credit` + leases with a detach key (L1, L2), and `StreamKind` with `Fill`/`Push` (L4), registered through the new `stream::KIND` slot. The TLS stream kind moves from `origine_ext_io` to `tls`. | `stream` table; `tcp` and `udp` (separate files); std `loop`/`stream`/`net` against the fake api (§8.1), starting as soon as `types/api.d.ts` for these namespaces is frozen. That can start on day 1. |
| 3 | consumption with queue handover (L5), shared by tls/h2/quic/http | `tls` ∥ `fs` (different crates, no shared code). `fs` confinement Zig ∥ Rust walk (one shared case table). std `tls` ∥ std `fs` ∥ `console` |
| 4 | `origine_quic::consume` (Q2), then the QUIC rebase onto the tables | `h2` reshape ∥ QUIC rebase; `h3` (crate `origine_h3`) after the QUIC rebase |
| 5 | `origine_http` core (pool, dial, redirects) with the h2 provider | `dns` (`query`, dispose rule) ∥ http; the h3 provider after stage 4's h3; std `http`/`dns` on the fake api; DoH onto `origine_http` last |
| 6 | remove the snapshot template, `glue.zig`, `native.bind`, `handles.js`; benchmark G4 | std natives restricted to `pure(table)` ∥ deleting glue modules one by one |

Up to three writers can run at once in stages 3 to 5 without touching the same files: one per crate plus std JS.

## 11. Open questions for the owner (with recommendation)
| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | Does consuming a stream hand over queued input (L5), or refuse with `ResourceBusy`? | Hand it over. Refusing makes STARTTLS and protocol sniffing impossible without a copy. |
| Q2 | QUIC and H3 stream ids as `number` instead of `bigint` (Q1)? | `number`. No reachable id exceeds 2^53. |
| Q3 | If a custom lease prototype costs measurably (L2), keep `[Symbol.dispose]` on the lease, or move to `api.stream.dispose(lease)`? | Keep the symbol and set the map once per realm. Decide on the benchmark. |
| Q4 | `h3` session as a child of its QUIC conn rather than a consumer (H1, §0.6)? | Child: the conn keeps `info`, `paths`, `end` and datagrams. |
| Q5 | One owner tree for every kind, with `http.body` a child of its exchange (P1, §0.6)? | Yes. |
| Q6 | `tcp.bind` before connect: listen rule or connect rule (T4)? | The connect rule, plus a local-address check. |
| Q7 | H3 fallback to TCP: an option, or no fallback (P4)? | A required option, `alt.fallback`. |
| Q8 | `dns.system()` on macOS: resolv.conf only, or configd (D2)? | resolv.conf now, documented. configd as a later extension. |
| Q9 | Native `api` from stage 2 rather than stage 6 (§9)? | Yes. |
| Q10 | Microtask checkpoint per batch instead of per event (L3)? | Per batch. |
| Q11 | Separate datagram read side on QUIC (Q4)? | Yes. |
| Q12 | `listDir` handle instead of a cursor on `Dir` (F5)? | Yes. |
| Q13 | `OrigineError`: a JS class in `origine:@std/errors` (agreed with the extension session, forced into the snapshot), or one native class made by core per realm? | One native class. Core builds it from a `FunctionTemplate` whose prototype chains to `Error.prototype`, and natives create errors from it directly, so no std module has to be loaded first. `std/errors` re-exports that class through a pure native and adds JS helpers (`is`, `of`, `transient`, `format`). No second error class. `format`'s text table is generated into Rust (for `message`) and JS from one source. If adopted, the extension session's "force `errors`/`abi` into the snapshot" condition is no longer needed, so it should be told. |

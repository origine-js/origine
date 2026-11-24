# The `api` vtable

The reference is [types/api.d.ts](types/api.d.ts). This page gives the rules it follows, the semantics that a
signature cannot show, and how the host implements them. Rule numbers are those of [README.md](README.md).

## 1. Shape

`main(api, data)` receives a frozen, null-prototype object. Each property is a namespace: a frozen,
null-prototype table whose entries are native functions, the native class of each handle kind the namespace
defines, and nested tables (`api.fs.sync`, `api.isolate.channel`, `api.graph.context`). That is all. Three
properties are groups, with no function of their own: `api.sys` (`host`, `stdio`, `time`, `random`), `api.io`
(`loop`, `handle`, `timer`, `stream`) and `api.net` (`tcp`, `udp`, `tls`, `quic`, `h2`, `h3`, `http`, `dns`); the
other three are tables: `api.fs`, `api.isolate` and `api.graph`. A namespace is addressed by its path
(`net.quic`, `io.stream`, `fs`), which is what `deny` takes.

```js
const loop = api.io.loop.create();
const conn = api.net.tcp.socket(loop);
await api.net.tcp.connect(conn, addr);
api.io.stream.write(conn, bytes);
await conn[Symbol.asyncDispose]();     // or: await using conn = api.net.tcp.socket(loop)
```

- **Every function names its receiver.** The handle is the first argument. There is no `this`, so a function
  can be destructured, stored and passed (`const { read, write } = api.io.stream`).
- **A namespace is always present.** A function of a feature the build lacks throws `Unsupported`; one above the
  embedder's ceiling throws `PermissionDenied`. `api.sys.host.extensions()` lists what exists, so nothing has to be
  probed by calling it. No weaker object is ever returned.
- **`api` is data, so it composes in userland.** A narrowed `api` is another frozen object with some tables
  replaced; a virtual file system is an object of `FsOps`' shape written in JS. `origine:@std/api` has the three
  helpers (`override`, `deny`, `denied`); nothing native is involved. This replaces the request / grant /
  `narrow` vocabulary: the host still enforces its ceiling inside every native, and everything finer is a table.

### What crosses the vtable

| Value | Is |
| --- | --- |
| primitives, plain frozen records, arrays of them | data; options are read once from own data properties |
| `Uint8Array` / `ArrayBuffer` in | copied at the call unless the function says otherwise; never detached |
| a handle | an opaque frozen instance of its kind's native class (`api.io.stream.Stream`), branded natively; a resource handle's only member is `[Symbol.dispose]` or `[Symbol.asyncDispose]` |
| a `Lease` | a `Uint8Array` the program owns until it is disposed; its only extra member is `[Symbol.dispose]` |
| an event record (`DataEvent`, `DatagramEvent`, an `H2Frame`) | valid while the handler runs, or until the next pull |
| an `OrigineError` | the one failure class; a `TypeError` is a programming error |

A handle has a kind, and a function takes one kind: passing a `TcpListener` to `api.io.stream.read` is a
`TypeError`. Kinds that are streams share `api.io.stream`, whatever made them.

## 2. Ownership

Three kinds of thing, three rules, no exceptions.

| Thing | Released by | If the program forgets |
| --- | --- | --- |
| **Resource handle** (a socket, timer, session, exchange, resolver, file) | its dispose method (`using` / `await using`), or its owner being disposed | it stays open; `api.io.loop.stat(loop).handles` counts it; disposing the loop disposes it |
| **Lease** (received bytes) | its dispose method (`using`) | it holds its bytes of the stream's window, so the peer is held back; `stat.leases` counts it |
| **Configuration value** (TLS roots, identity, a client config, a snapshot) | nothing: it is immutable memory | it is collected like any object |

- **Release has one spelling: the dispose symbols.** JS explicit resource management is the release API of the
  natives, and the only one. Loops and loop-owned handles carry `[Symbol.asyncDispose]`
  (`await using conn = api.net.tcp.socket(loop)`); files, directories, ports, contexts, graphs, module references
  and leases carry `[Symbol.dispose]` (`using dir = api.fs.root(...)`). No table has a `close`, `release`, `free`
  or `destroy`, so there is never a second name to look for and nothing kind-specific to remember. Where no
  scope fits (an event handler), the program calls the method: `void conn[Symbol.asyncDispose]()`. Both are
  idempotent. Configuration values carry neither.
- **What is not release keeps its protocol name.** `shutdown` (a side of a stream), `api.net.quic.end`
  (CONNECTION_CLOSE), `api.net.http.drain` (GOAWAY), `unsubscribe`, `disarm` and `cancel` act on a resource and leave
  it allocated; it is still to be disposed.
- **Owners.** Every resource handle has exactly one owner, fixed at creation, and an owner disposes what it
  owns (newest first) before itself, in one call: that is the only bulk release. A loop owns what is made on
  it, including connections a listener accepted and the leases read on it; a QUIC endpoint owns its
  connections, a connection its streams and its `h3` session; an HTTP client or server owns its exchanges, an
  exchange its body; a `Dir` owns what was opened under it. A handle passed as an option is either
  **consumed** (it takes the old handle's place in the tree) or **used** (shared, not owned: only
  `http.client`'s `resolver`); its doc says which. The full rule is impl/00-conventions.md section 5.
- **Garbage collection releases nothing.** While a resource is open its handle object is rooted by its owner, so
  it cannot be collected; after disposal the object is an inert husk that answers `BadHandle`
  (`api.io.handle.disposed(h)` is `true`).
- **Consuming is disposing.** A function that takes over a handle (`api.net.tls.client(config, under, …)`,
  `api.net.h2.client(under, …)`, `api.net.quic.attach(endpoint, socket)`, `listeners` of `api.net.http.server`) leaves the
  old handle disposed for the program (`BadHandle`); the new object owns the resource and frees it when it is disposed.
  It refuses first (`ResourceBusy`, nothing touched) when the handle has a read pending or a subscription.
- **Nothing closes itself.** A peer's FIN is the `end` event or an `undefined` read; a failure is the `error`
  event or a rejection. The handle stays until the program disposes it.

## 3. Lifetime of the program

The program ends when the promise `main` returned settles. While it is pending the host drives every loop.

- **`api.io.handle.ref(h)`** marks a handle as something to wait for. Nothing is ref'd unless the program says so;
  disposing a handle clears its mark.
- **`api.io.loop.run(loop)`** is a promise that resolves when the loop has no ref'd handle. It does nothing else:
  the loop already runs. `await loop.run()` is how a program that only has subscriptions says "keep serving".
- **`Stalled`** is raised when `main` is pending and nothing can ever settle it: no operation in flight, no
  ref'd handle, no isolate running, no platform task. It is an `OrigineError` whose context counts what is left
  (`ops`, `refs`, `subscriptions`), so a subscription that was never ref'd is named instead of guessed.

| The program | Is alive because |
| --- | --- |
| awaits `stream.read`, `tcp.accept`, `timer.wait` | an operation is in flight |
| awaits `loop.run()` with a ref'd listener | a handle is ref'd |
| subscribed and returned from `main` | it is not: the program ends |
| subscribed, never ref'd, awaits `loop.run()` | it is not: `run` resolves at once |

## 4. Reading: pull and event

Every handle that produces a sequence (bytes, connections, datagrams, frames, requests, messages) has a read
side in one of three states (`ReadState`): idle, pulled, subscribed.

| | Pull | Event |
| --- | --- | --- |
| Call | `api.io.stream.read(s, max)`, `api.net.tcp.accept(l)`, `api.net.udp.recv(u, max)`, `api.net.h2.next(s)`, `api.net.http.accept(srv)` | `api.<ns>.subscribe(handle, sink)` |
| Cost | a promise per item | a call per item, no promise |
| Order | the program's | one event at a time, in arrival order |
| Stop | `api.io.handle.cancel(h)` | `unsubscribe`, or `pause` / `resume` on streams |

- **One reader at a time.** A pull while subscribed, a second pull, or a subscribe while a pull is pending is
  `ResourceBusy`. There is no conversion and no consuming transfer: the state is the mode.
- **Nothing is lost between modes.** What arrived and was not delivered stays queued on the handle (bounded by
  its window) and goes to the next reader, pull or event.
- **A sink is a table given whole.** `subscribe` takes every handler at once and delivery starts with that call,
  so no event can arrive before a handler exists. The handlers are read once and held natively.
- **Handler rules.** Handlers run from the loop on the isolate thread; microtasks run after each batch of one
  handle's events (one checkpoint per handle per turn, not per event). A
  returned promise is not awaited. A handler that throws is an uncaught exception of the program; `error` is
  called for I/O failures only.
- **A subscription keeps nothing alive** (section 3).

## 5. Flow control

One mechanism on every stream, whatever is underneath.

**Receiving: the window is credit, a lease holds it.**

```
  window = bytes queued (received, not delivered) + bytes leased (delivered, not yet disposed)
```

- The runtime reads from the peer while `queued + leased < limits.window` and stops at the limit. For TCP that is
  the kernel's backpressure; for a QUIC stream it is MAX_STREAM_DATA; for an HTTP body it is WINDOW_UPDATE
  (HTTP/2) or the QUIC stream's credit (HTTP/3).
- Disposing the lease returns the bytes. So "I am done with this chunk" and "the peer may send more" are one
  statement, and a slow consumer slows the peer by doing nothing. The credit is the length recorded when the
  lease was made, so a program that detached the buffer itself (`transfer()`, to keep the bytes) still returns
  it by disposing the lease.
- Consuming a stream (`tls.client`, `h2.client`, ...) hands its unread input to the new owner first: bytes
  already received are never lost by a handover.
- A chunk a handler did not take with `event.buffer()` is recycled when the handler returns, and its bytes are
  returned then. A copying read (`readInto`) returns them at once.
- `limits.window`, `limits.chunk` and `limits.send` are readable and settable per stream
  (`api.io.stream.limits` / `setLimits`). There is no constant in the implementation.

**Sending: `write` takes what fits.**

| Function | Does |
| --- | --- |
| `write(s, bytes) → number` | accepts up to the room under `limits.send`, returns the count, never blocks |
| `writable(s) → Promise` | resolves when `write` can take at least one byte (event mode: the sink's `writable`) |
| `flush(s) → Promise` | resolves when everything accepted was handed down |
| `shutdown(s, Shutdown.Write)` | flushes, then ends the side |

`write` tries the kernel first when nothing is queued and copies only what it keeps, which is what the old
`direct` lane did; there is one lane, so there is no priority rule to learn. "Write all" is a loop in std.

**Exceptions, stated where they are.** `api.net.h2` is frame level: received DATA is acknowledged only by
`api.net.h2.consume`, and a DATA frame's lease is memory only. `api.net.udp` and QUIC datagrams have no credit: beyond
the window the kernel (or QUIC) drops, which is what a datagram is.

## 6. Starting and cancelling

Anything that can take time has a handle before it starts, so it can be cancelled by name.

| Operation | Steps |
| --- | --- |
| TCP connect | `socket(loop)`, optional `bind` / `configure`, `await connect(s, addr)` |
| TLS | `client(config, under, name)` (nothing sent), `await handshake(s)` |
| QUIC | `connect(endpoint, config, options)`, `await handshake(conn)` |
| HTTP request | `fetch(client, request)` returns the exchange, `await head(x)` |

`api.io.handle.cancel(h)` rejects the handle's pending operations with `Canceled` and leaves it usable;
disposing it does the same and frees it. A timeout is a timer that does one of the two: there is no
hidden timeout except the ones a config names (`connectTimeout`, a resolver's `timeout`).

## 7. Errors

One class, `OrigineError` ([types/std/errors.d.ts](types/std/errors.d.ts)), thrown by sync functions and
rejected by async ones. There is no out-of-band error state and no check to forget.

| Field | Holds |
| --- | --- |
| `kind` | an `ErrorKind`: one meaning each; Rust's `io::ErrorKind` names where it has one |
| `op` | the vtable function, `'tcp.connect'` (an `Op` constant, generated from the tables) |
| `subject` | what it was about, as the caller named it: a relative path, an address, a host name |
| `os` | the OS's own error number when there is one |
| `context` | typed per kind: `{ alert }` for `TlsAlert`, `{ reason }` for `CertificateRejected`, `{ protocol, code }` for `ProtocolError` and `StreamReset`, `{ rcode }` for `ServerFailure` |
| `message` | `format(error)`, computed when read |

- **Text is written once.** `format` in `origine:@std/errors` is a table keyed by kind. A native never builds a
  message, and nothing reads one: a program switches on `kind` and reads `context`.
- **Numbers come from standards.** `context.alert` is the TLS registry's number, `context.code` the HTTP/2,
  HTTP/3 or QUIC registry's, `context.rcode` DNS's, `os` the platform's. origine's own kinds have no number in
  the public surface; their value is their name.
- **`TypeError` is not a runtime failure.** A wrong type, arity, or handle kind is a bug and is thrown
  synchronously, also by functions that return promises.
- **Merged.** `IoError` and `HostError` are one table; `StaleHandle` is `BadHandle`; "a handle of another grant"
  cannot happen (a handle is its own authority), which removes the `InvalidInput` / `BadHandle` double answer.
- **Stacks.** A native error has no stack unless the embedder turned them on (`Config.errors.stacks`,
  `origine --error-stacks`): a failed `open` then costs an object and a throw, not a stack walk.

## 8. The namespaces

| Namespace | Level | Summary | Replaces |
| --- | --- | --- | --- |
| `host` | | `init`, `args` (user arguments only), `env`, `parallelism`, `extensions` | `api.host.env`, `threading.parallelism` |
| `stdio` | | blocking `write`, or a stream on a loop | `origine:@std/debug` |
| `time`, `random` | | monotonic and wall clocks, CSPRNG: authorities, so they are here | `io.timer.now`; (new) |
| `loop`, `handle`, `timer` | | sections 2, 3 and 6 | `api.io`, `Io`, `io.timer` |
| `stream` | low | every byte stream: sections 4 and 5; `from` adopts a JS implementation | stream classes, `SendQueue`, `Direct`, `DuckStream` |
| `tcp`, `udp` | low | sockets; addresses are `Addr` records; the network ceiling is checked in `bind`, `connect`, `listen` and per datagram destination | `io.tcp`, `io.udp`, the old `api.net` classes |
| `tls` | low | values, then `client` / `server` + `handshake` over any stream; `tickets` makes resumption real | `api.tls`, `TlsStream*` |
| `quic` | low | endpoints consume UDP sockets; connections carry `api.io.stream` streams, datagrams and paths; both modes | the QUIC draft (pull only) |
| `h2` | low | frames in, frames out, nothing implied; frame types are registry numbers | `api.http.protocols.h2` |
| `h3` | low | stream-level events over a QUIC connection; both modes | (declared, unsupported) |
| `http` | high | native client (pool, HTTP/2, HTTP/3, redirects, `fetch`) and server; bodies are streams; HTTP/1.1 only with the optional `http1` extension | `session`, `connect`, `serve`, `pool`, `fetch` in glue |
| `dns` | high | resolver over UDP, TCP, TLS, HTTPS, QUIC; `system()` returns options to pass on; `query` for raw records | `api.dns` |
| `fs` | | `root` gives a `Dir`; `sync` and `on(loop)` are two tables of one shape | `requestSync`, `requestAsync`, grants |
| `channel`, `isolate`, `snapshot` | | ports in both modes; isolates with a grant; snapshots as bytes | `host.threading.Channel`, `api.isolate`, `host.Snapshot` |
| `graph`, `context` | | realms and modules, as functions over handles ([runtime.md](runtime.md)) | `api.graph`, `api.context` |

Notes that the signatures do not carry:

- **`api.net.http` versions.** `versions` is a preference list, and each version is an extension that plugs into
  `api.net.http` ([extensions.md](extensions.md)): `h2` and `h3` in the default build. Over TLS the client offers the
  listed TCP protocols by ALPN; cleartext is prior-knowledge h2c. `H3` is used for an origin only after that
  origin advertised it to this client with `Alt-Svc`; no request is ever raced over two transports. HTTP/1.1 is
  left out on purpose as a legacy protocol: it exists only in a build that enables the `http1` extension, and
  naming `HttpVersion.H1` without it is `Unsupported`. A server that speaks nothing but HTTP/1.1 is then
  `NoApplicationProtocol`.
- **`api.net.http` names.** A host name needs `resolver`; without one only IP literals are accepted. Every address
  dialed, redirect hops included, passes the network ceiling, so redirects cannot leave it.
- **`api.fs` confinement.** A path cannot leave its `Dir`: `..`, an absolute path and a symlink that leads out
  are `PermissionDenied`, enforced inside the open, not by a check before it.
- **`api.fs.restrict`** is the attenuation primitive: the same directory with less access, as its own handle.
- **`api.net.dns.system()`** reads the machine's resolver configuration and returns it as options. A resolver is
  always built from options the program can read.

## 9. Implementation

Proposed; the crates and files named exist today and are where the work lands.

### Building `api`

- A namespace is one comptime table (Zig `binding.object`, Rust `#[native]`), as natives are written today. The
  same table generates the V8 function templates (with fast-call variants where the signature allows:
  `stream.write`, `stream.queued`, a lease's dispose, `time.monotonic`), the `Op` constants of
  `origine:@std/abi`, and a check that `types/api/*.d.ts` lists the same names.
- `api` is created natively after the init snapshot is restored. Each namespace is a lazy data property: the
  table is built on first access, so an unused protocol costs nothing at start.
- There is no JS between the program and a native, so `src/js/glue/` goes away, with `native.bind`, the `late`
  set, `settling`, and the API template kept in the init snapshot.

### Handles

- One native class per handle kind (a `FunctionTemplate`, made on first use of its namespace and exposed there,
  `api.net.tcp.Listener`), as `#[class]` does today. An instance has one internal field: a cppgc-traced wrapper
  holding the kind (a Rust `TypeId`, the brand) and the resource. Unwrapping is the brand check.
- Every class's prototype inherits from one of two frozen prototypes shared by the realm: one whose only
  property is keyed by `v8::Symbol::GetAsyncDispose(isolate)`, one keyed by `v8::Symbol::GetDispose(isolate)`.
  Each holds one native
  that unwraps the receiver and dispatches on its kind to that kind's teardown, so "release" is one entry point
  per protocol, not one function per namespace. A `Lease` is a `Uint8Array` whose prototype adds the same
  `GetDispose` key. Configuration values use a third, empty prototype. Nothing is installed under a string key.
- The owner keeps a strong reference to the handle object of every open resource it owns, so an open
  resource is a GC root. Disposal drops that reference and the resource; the object stays as a husk.
- The `#[class]` machinery stays for exactly this: a class per kind with a throwing constructor and no members
  but the dispose symbol. A native class cannot be in a snapshot, which costs nothing here: classes are made
  with their namespace, after restore, and std never touches one while a module is evaluated.

### Read side

One structure per reading handle, in `origine_api`:

```
  ReadAhead { queue: VecDeque<Chunk>, queued: usize, leased: usize, window: usize, state: Idle | Pull(waker) | Event(sink) }
```

- The pump task re-arms the receive while `queued + leased < window`, receiving into slabs as today
  (`sub.rs`); a chunk is carved out of its slab when it is taken as a lease.
- A pull takes the front chunk or parks its waker. A subscription drains the queue into `sink.data` from
  `host::poll` on the isolate thread. Both drain the same queue, which is why switching modes loses nothing.
- Disposing a lease subtracts from `leased` and wakes the pump; for HTTP/2 bodies it calls the session's
  `consume`, for QUIC streams the connection's stream-credit call, when at least half a window came back.
- The fixed `MAX_QUEUED` and `CHUNK` constants become `limits.window` and `limits.chunk`.

### Keep-alive

- Each loop has `refs: usize` and one optional `run` resolver. `ref`, `unref` and disposal adjust the count; at
  zero the resolver fires.
- `Host.settle` (Zig) asks each loop for `(ops, refs)`. `main` pending with every loop at `(0, 0)`, no isolate
  running and no platform task is `Stalled`, with the counts in its context.

### Errors

- Rust keeps its enums (`TlsError`, `H2Error`, `DnsError`, ...), as [AGENTS.md](../../AGENTS.md) requires. The
  mapping at the native boundary becomes `(ErrorKind, Context)` instead of `(errno, subject text)`: the alert
  number, the response code and the certificate reason are passed as values.
- The error object is an instance of the realm's `OrigineError` (the class is std JS, in the snapshot; the host
  keeps its prototype per realm) with `kind`, `op`, `subject`, `os` and `context` as own properties. `message`
  is a getter on the prototype that calls `format`.
- The shared errno cell, `ErrorDetail`, `IoError.check` and `settled` are deleted.

### Native HTTP

A new crate, `origine_http`, over the existing engines:

```
  api.net.http      origine_http   pool · origin keys · redirects · Alt-Svc table · server accept loop
                origine_h1     HTTP/1.1 codec (sans-io): the optional `http1` extension, not in the default build
                origine_h2     nghttp2 (exists)         origine_quic::h3   nghttp3 (QUIC branch)
                origine_tls · origine_dns · origine_transport
```

- The pool is keyed by `(scheme, authority, client)`; one dial per key at a time; idle and limit rules as the
  JS pool has them. A body is a `Stream` whose `ReadAhead` is fed by the protocol engine and whose credit goes
  back through it.
- Redirect rules are the ones `fetch` documents today, moved to Rust; every hop is dialed through the same
  ceiling check as `api.net.tcp.connect`.
- DoH in `origine_dns` already speaks HTTP/2 directly; it can move onto `origine_http`'s connection code.

### Files

- `api.fs.root` opens a directory descriptor; every operation is `*at` relative to a descriptor. Rights are a
  field of the handle (`Access`), checked in the native, narrowed by `restrict`.
- Confinement is done in the open path: component-wise resolution that refuses a symlink leading out, using the
  kernel's beneath-only resolution where it has one. This replaces the lexical check and the `symlinks:
  'confined'` pre-check, which the type's own comment says can be raced.
- `api.fs.sync` calls `src/fs_light`; `api.fs.on(loop)` submits the same operations to the loop
  (`origine_io::fs`). One handle type serves both tables.

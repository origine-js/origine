# `origine:@std/*`

The declarations are in [types/std/](types/std), one file per module. This page gives the rules, the module
map and the patterns every wrapper follows. The vtable they wrap is in [api.md](api.md).

## Rules

1. **std is JS.** A wrapper is a class or function written against the tables of `api`. It adds comfort
   (`using`, iterators, "write all", timeouts) and no capability.
2. **std has no authority.** A module may ship natives only when they are pure: same input, same output,
   nothing read from or written to the outside. Today's pure natives stay (`text`: V8 string conversion and
   simdutf; `data`: freezing and copying; `net`: address parsing). Everything else reaches the outside through
   an `api` the caller passed in.
3. **The rule is enforced by the type of the binding, not by review.** A std module's natives are declared with
   a `pure(table)` binding whose functions receive an arena and their arguments and nothing else: no
   `*ScopeState`, no host, no loop. A native that needs the host does not compile as a std native
   ([runtime.md](runtime.md), "Embedded modules").
4. **std is snapshot-safe as a whole.** With no host state, and no native class touched while a module is
   evaluated, every std module can be
   evaluated in the init snapshot. `api` is bound after restore and is the only late thing.
5. **Everything that holds a resource is disposable.** A wrapper around a loop-owned handle is `AsyncDisposable`
   (`await using`); a `Reader`, a `Subscription`, a `Port`, a sync `Fs` or `File` is `Disposable` (`using`); the
   async `Fs` and `File` are `AsyncDisposable`. The symbol method is the only release: no wrapper has `close()`.
6. **A wrapper never hides the handle.** Every wrapper has `handle` (and `loop.api`), so a program can drop to
   the vtable for one call without unwrapping anything.
7. **One wrapper per idea.** No second vocabulary for the same operations, no promise and callback twins.

## How a wrapper gets `api`

A `Loop` remembers the `api` it was created with; everything made on a loop takes the loop. Things that need no
loop take `api` itself.

```ts
await using loop = Loop.create(api);                       // loop.api === api
const listener = TcpListener.bind(loop, addr, { backlog }); // calls loop.api.net.tcp
const fs = Fs.sync(api, api.fs.root('data', Access.Read)); // no loop: takes api
const console = Console.create(api);
```

So handing a library a narrowed `api` (`deny(api, ['net.udp', 'net.quic'])`) or a virtual one narrows everything the
library builds from it, with no global to patch and nothing bound at import time.

## Module map

Each module belongs to the extension that owns its `api` namespace ([extensions.md](extensions.md)) and is
embedded only when that extension is built; the modules with no namespace (`abi`, `iana`, `errors`, `api`,
`text`, `data`, `quansync`) are the core's.

| Module | Contents | Natives | Replaces |
| --- | --- | --- | --- |
| `abi` | origine's enums as aliases: `Access`, `Shutdown`, `Backend`, `ErrorKind`, `Stage`, `Op`, ... | none (generated data) | `origine:@std/errno`, string literals in types |
| `iana` | standards' numbers: `H2Error`, `H2FrameType`, `H2Setting`, `H3Error`, `QuicError`, `TlsAlert`, `Rcode`, `RecordType`, `Status`, `Method`, `Port`, `Alpn` | none (generated data) | hand-written codes |
| `errors` | `OrigineError`, `ModuleError`, `format`, `transient` | none | `IoError`, `HostError`, `ImportError`, `origine:@std/errors` |
| `api` | `override`, `deny`, `denied` | none | request / grant / narrow |
| `loop` | `Loop`, `Resource`, `Subscription`, `Timer`, `sleep`, `deadline` | none | `Io`, `io.timer`, `Registration` |
| `stream` | `Stream`, `Reader` | none | nine stream classes, `SendQueue`, `Direct` |
| `net` | `IpAddr`, `SocketAddr`, `TcpStream`, `TcpListener`, `UdpSocket` | address parsing (pure) | `origine:@std/net`, the old `api.net` classes |
| `tls` | `TlsConnector`, `TlsAcceptor`, `TlsStream` | none | `TlsClient`, `TlsServer`, `TlsStream*` |
| `quic` | `QuicEndpoint`, `QuicConnection`, `QuicStream` | none | the draft's `Pull*` classes |
| `h2` | `H2Session`, `H2Frames` (`session.frames()`, async iterable) | none | `protocols.h2` classes |
| `h3` | `H3Session`, `H3Events` (`session.events()`, async iterable) | none | none (declared, unsupported) |
| `http` | `Client` (`fetch`), `Response`, `Server`, `Exchange`, `Headers` | none | the old `api.http` sessions, pool, `fetch`, `HeaderList` |
| `dns` | `Server` (builders), `presets`, `Resolver` | none | `DnsServer`, `origine:@std/dns/presets` |
| `fs` | `Fs`, `File` | none | `origine:@std/io`, `origine:@std/fs` |
| `console` | `Console` | none | `origine:@std/debug` |
| `isolate` | `Isolate`, `channel`, `Port`, `none` | none | `api.isolate` objects, `Channel` |
| `graph` | `Loader`, stages, `Verdict`, `Recipe`, `CodeCache`, `Retain` | none | six `origine:@std/graph/*` modules |
| `transformer/oxc` | `ts`, `tsx`, `jsx` descriptors | none | unchanged |
| `text` | `encodeUtf8`, `decodeUtf8`, `tryDecodeUtf8` | string conversion (pure) | unchanged |
| `data` | `deepFreeze`, `snapshot` | freezing, copying (pure) | unchanged but for `snapshot`'s option |
| `quansync` | `quansync`, `run` | none | unchanged |

`h2` and `h3` wrap a session so its read side can be iterated (`for await (const frame of session.frames())`: one
active `frames()` at a time, `ResourceBusy` otherwise); the operations stay the table's, called with `session.handle` ([examples/h2-frames.ts](examples/h2-frames.ts)). Their numbers are in `iana`.

## Patterns

### `Resource`: lifecycle of everything a loop owns

```ts
abstract class Resource<H> implements AsyncDisposable {
  readonly loop: Loop;
  readonly handle: H;
  readonly disposed: boolean;
  ref(): this;            // loop.run() waits for it
  unref(): this;
  cancel(): number;       // pending operations reject Canceled; the resource stays usable
  [Symbol.asyncDispose](): Promise<void>;   // the only release: `await using`, or called by name in a handler
}
```

`TcpStream`, `TcpListener`, `UdpSocket`, `Timer`, `QuicEndpoint`, `QuicConnection`, `Client`, `Response`,
`Server`, `Exchange` and `Resolver` are all `Resource`s, so `await using`, `ref` and `cancel` mean the same
thing everywhere. Nothing is ref'd on creation and nothing is released on collection.

### The read side: `Reader` or `Subscription`

A stream (and every other producer) has one read side, taken explicitly.

```ts
// pull
using reader = stream.reader();
for await (using chunk of reader) use(chunk);     // each lease is disposed at the end of its iteration

// event
using subscription = stream.subscribe({ data(event) { ... }, end() { ... }, error(error) { ... } });
subscription.pause();
```

- Taking it twice is `ResourceBusy`. Disposing the `Reader` or the `Subscription` gives it back, and what was
  queued goes to whoever takes it next. This replaces the `Unshaped` / `Pull` / `Event` class triples and their
  `toPulling()` / `toEvented()` conversions.
- The mode is still a type: `Reader` has `read`, `Subscription` has `pause`. The stream itself has only what both
  modes share (writing and lifecycle), so no method is ever "not available in this mode".
- Listeners, endpoints, connections, servers and ports follow the same split with their own item:
  `accept()` (and `for await`) or `subscribe({ connection, error })`.

### Leases

```ts
using chunk = await reader.read(CHUNK);   // Lease | undefined: undefined is the end of the stream
if (chunk === undefined) return;
```

A lease is released by `using` (its `[Symbol.dispose]`) or by its loop being disposed. A live one holds back the peer
(section 5 of [api.md](api.md)); that is the design, and `loop.stat().leases` shows it.

### Timeouts

```ts
const stream = await TcpStream.connect(loop, addr, { timeout: CONNECT_TIMEOUT });   // an option where it is common
const chunk = await deadline(stream, READ_TIMEOUT, reader.read(CHUNK));             // explicit everywhere else
```

`deadline(resource, ms, operation)` races a timer against `operation`; when the timer wins it calls
`resource.cancel()` and rejects `TimedOut`. The cancellation is the same call the program could write.

### Sync and async with one source

`Fs.sync(api, dir)` and `Fs.on(loop, dir)` are one class over two tables of one shape (`FsOps<'sync'>`,
`FsOps<'async'>`). Its methods are written once with `quansync`; the result type follows the table
(`Fs<'sync'>` returns values, `Fs<'async'>` promises). `Fs.over(ops, dir)` takes any table of that shape, which
is how a memory or overlay file system plugs in.

## Per module

- **`errors`.** `OrigineError.is(error, ErrorKind.X)` narrows `kind` and `context` together. `format` is the
  only source of text. `OrigineError.of` exists so a userland table (a virtual fs) can fail the way a native
  does.
- **`net`.** Rust's names: `TcpStream.connect`, `TcpListener.bind`, `UdpSocket.bind`. A `SocketAddr` is the
  vtable's `Addr` record plus methods, so it is passed to the tables as it is. A name is never an address:
  resolve it with `Resolver` and pass the result.
- **`tls`.** `TlsConnector.connect(under, servername)` does `client` + `handshake` and disposes `under` if the
  handshake fails. Roots and identities are made with `api.net.tls` directly.
- **`quic`.** A `QuicStream` is a `Stream`, so everything written for streams works on it.
- **`http`.** `client.fetch(url, init)` resolves a `Response` whose `body` is a `Stream`; `bytes(limit)` and
  `text(limit)` take a required limit. A response holds a connection slot until it is disposed, so it is a
  `Resource` and the idiom is `await using`. On the server an `Exchange` reads the request and writes the
  response through one `body` stream. `Headers` is plain JS over the `Fields` list the vtable takes.
- **`dns`.** `Server.udp(...)` and friends build the plain `DnsServer` record; a preset is such data. There is
  no default server.
- **`fs`.** Rust's `std::fs` names in camelCase. Every read that returns a buffer takes a `limit`.
- **`console`.** `log` writes a line to stdout, `error` to stderr, through `api.sys.stdio.write`.
- **`graph`.** See [runtime.md](runtime.md).

## Deleted

`origine:@std/io` (Zig-style `Dir` / `File`, `IoError.check`, `Limit`, `ops`), the snake_case `origine:@std/fs`,
`origine:@std/errno`, `origine:@std/debug`, `origine:@std/dns/presets` (folded into `dns`),
`origine:@std/graph/{module,resolve,resolve/layers,import,providers,cache}` (folded into `graph`), and the
private `origine:@internal/handles`.

# Conventions every native follows

Paths are relative to the repository root. "Today" names code that exists; it moves into extension crates in
stage 0 ([01-extensions.md](01-extensions.md)) but keeps its content unless a row says otherwise.

## 1. Declaring a native

| Topic | Decided |
| --- | --- |
| Rust | Keep `#[native(path = "ns.fn", side_effect = …)]` (`rust/crates/origine_api_macros/src/native.rs`). The `needs` argument moves from the native to its namespace (`Namespace.available(host)` in the extension descriptor, stage 0; see [01-extensions.md](01-extensions.md)). `#[native]` is sync-only: an async function is written `#[runtime::promise]` **above** `#[native(...)]` (the `promise` option and `#[method(promise)]` are gone; [01-extensions.md](01-extensions.md) §5 "Async natives"). `#[runtime::promise]` adds the marker `rejects_decode` to the `#[native(...)]` below it (a `#[class]` member gets it from the attribute on the member): the callback then decodes its arguments, and checks a member's receiver, inside the promise, so a decode failure **rejects** the promise and never throws. Write the marker only through `#[runtime::promise]`; `#[native]` alone rejects it nowhere. The attribute is defined in `origine_api_macros` (`#[class]` expands it on members and shares the parameter parsing with `#[native]`) and re-exported as `origine_ext_runtime::promise`; its expansion names `::origine_ext_runtime::{promise, rejecting, IntoOp}`. The path is the function's `Op` name; the macro passes it to the error path so no function names itself. |
| Zig | Keep typed functions wrapped by `binding.func` in a `binding.object` table (`src/api/binding.zig`). The first parameter is the extension's state (`*State`), not `*ScopeState`. |
| Names | The JS name is the camelCase of the Rust/Zig name (`roots_from_pem` is `rootsFromPem`); the macro already does this. |
| Table entry | Every function is listed in its extension's `api` table. The `extension!` macro fails to compile if a `#[native]` of the crate is not listed (replace the source-scanning test in `registry.rs` with this). |
| Side effects | `side_effect = "none"` only for pure queries (`backend`, `local`, `limits`, `queued`, `disposed`); everything else `"any"`. This is what V8's debugger uses, as today. |
| Fast calls | Only where the rows say `sync fast`. Follow `src/api/docs/fast-calls.md`; a fast variant must not allocate a handle scope or throw: on any failure it returns the fallback signal and the slow path throws. |

## 2. Arguments

Decode with `FromJs` (Rust, `rust/crates/origine_api/src/decode.rs`) or `decode` (Zig, `binding.zig`). Every
argument is read once, before anything is done.

| Argument | Decoding | On a bad value |
| --- | --- | --- |
| a handle | `&Kind` parameter: the cppgc unwrap of that kind's class (`class.rs`, `ClassError::Receiver` pattern) | `TypeError` `argument N: expected a <Kind>` |
| a handle that may be disposed | unwrap succeeds, then `kind.live(host)?` | `BadHandle` (an `OrigineError`), subject none |
| an enum of `origine:@std/abi` | a Rust enum with `#[derive(FromJs)]` and `#[js = "read"]` per variant (extend `origine_api_macros/src/derive.rs`); compares against the interned strings of the realm | `TypeError` naming the enum |
| a number | `f64`, then the row's range check (integer, `0..=u32::MAX`, …) through one helper `int_in(value, lo, hi, index)` | `TypeError` for a non-number or non-integer; `RangeError` is not used |
| bytes in | `ArrayBufferArg` (exists): `ArrayBuffer` or any view; copied at the call unless the row says otherwise | `TypeError`; a detached buffer is `TypeError` |
| an options record | a struct with `#[derive(FromJs)]`: own data properties only, each key listed once. A getter, a Proxy or an inherited property is not read. | missing required key: `TypeError` naming it. **An unknown own key is a `TypeError`** (decided: a misspelt option must not be ignored) |
| an `Addr` | own data properties `octets` (`Uint8Array` of 4 or 16 bytes, copied), `port` (integer 0..=65535), `scope` (integer 0..=2^32-1, must be 0 for 4 octets). Replace `SockAddr::from_js` in `net.rs`, which today reads private fields of the std class. | `TypeError` |
| `Fields` | an array of 2-element arrays of strings; converted to `origine_h2::FieldList` (or the HTTP/3 equivalent) by pushing each pair, which validates | not an array of pairs: `TypeError`; a field the list refuses: `InvalidInput` with `subject` = the field name |
| a sink | section 7 | `TypeError` |

Results: a record a function returns is a **frozen plain object with a null prototype**, its keys always in the
order of the type declaration and always all present (`undefined` when unset), so V8 sees one shape. An `Addr`
result is `{ octets, port, scope }` with a fresh `Uint8Array`. Arrays returned are frozen.

## 3. Errors

Replace `NativeError::{Errno, Detailed}` (`rust/crates/origine_api_core/src/error.rs`) with one variant.

```rust
pub enum NativeError {
    Arg(ArgError),          // TypeError: "argument N: expected X"   (unchanged)
    Type(TypeFault),        // TypeError, from an enum of faults with Display, not a String
    Fail(Box<Failure>),     // OrigineError
}
pub struct Failure { pub kind: Kind, pub subject: Option<Box<str>>, pub os: Option<i32>, pub context: Context }
pub enum Context { None, Cert(CertReason), Alert(u8), Protocol { protocol: Protocol, code: u64 }, Rcode(u16), Stalled { ops: u32, refs: u32, subscriptions: u32, failed: u32 } }
```

| Topic | Decided |
| --- | --- |
| `Kind` | One Rust enum, generated from the single Zig enum that replaces `IoErrno` + `HostErrno` in `src/api/errno_codes.zig` (same generator, `src/gen_contracts.zig`; contracts surface D). Its numeric values are private to Zig and Rust. The JS value is the variant's name. |
| `op` | Not in `Failure`. The `#[native]` wrapper adds the function's path when it turns a `Failure` into a JS value; a promise's `Pending` stores the path at creation (`Pending::new` in `origine_ext_runtime` gets one more field). |
| The class | **Native, one per realm, made by core** (decided 2026-11-14, research Q13). A `FunctionTemplate` named `OrigineError` per isolate (cached), whose constructor throws `TypeError` when called from JS. At bind, core instantiates the function for the realm, sets `Object.setPrototypeOf(OrigineError.prototype, Error.prototype)` once, installs `message` as a native accessor on the prototype (it calls the generated `format`, see 02-core), freezes the class and the prototype, and keeps both in the realm slot. No std module has to be loaded for a native to fail, and nothing is forced into a snapshot. `origine:@std/errors` re-exports this class, delivered as a value on its `import.meta.native` object. The class is made in the snapshot-building realm too and recovered after restore, so there is one per realm (02-core, "realm hook"). |
| Building the JS value | `error_value` in `native.rs`: build the instance with the class template's `InstanceTemplate()->NewInstance(context)` (its prototype is the realm's `OrigineError.prototype`; one map for every error), then set own properties `kind`, `op`, `subject`, `os`, `context` in that order, all always present (`undefined` when unset). No message string is stored and no stack is captured. With `Config.errors.stacks` on, call `Error.captureStackTrace(error)` after. Never `SetPrototype` per error. |
| `context` value | `undefined` for `Context::None`; otherwise a frozen plain object with the keys of `ErrorContext` in `types/std/errors.d.ts` (`{ reason }`, `{ alert }`, `{ protocol, code }`, `{ rcode }`, `{ ops, refs, subscriptions, failed }`). |
| From `io::Error` | Keep `errno_of` (`origine_api_core/src/errno.rs`) as `kind_of(&io::Error) -> Kind`; `os` = `raw_os_error()`. |
| From crate enums | Each engine's mapping function (`tls_error` in `tls.rs`, `h2_error` / `conn_error` in `h2.rs`, `dns_error` in `dns.rs`, the QUIC one) returns a `Failure` with a typed `Context` instead of a `subject` string. The tables are in the rows of those extensions. |
| `subject` | Only what the caller supplied: a relative path, `addr.to_string()`, a host name, a module id. Never a host path, never a rendered error. |
| Zig | `Call.fail` (`src/api/call.zig`) stops writing an errno cell: it throws the same `OrigineError` value, built by one shared function exported from Rust (`origine_ext_error(isolate, kind, op, subject, os)`), so both languages produce identical objects. |
| Deleted | the errno cell (`native.errno`), `ErrorDetail` (`src/api/error_detail.zig`), `IoError.check`, `settling` / `failure` in `glue/util.js`. |

## 4. Asynchronous functions

Reuse the promise machinery of the `runtime` extension (`origine_ext_runtime`, [01-extensions.md](01-extensions.md)
§5): `Op`, `promise`, `Pending`, `start`, `finish`. An async native is `#[runtime::promise]` above
`#[native(...)]` and returns `Op::new(loop_id, future)`; `#[runtime::promise]` renames the fn to
`<name>__future` and emits the sync native that makes the promise, parks the `Pending`, spawns the future on
the loop's `origine_io::rt::Runtime`; `runtime`'s `tick` hook settles it on the isolate thread. Core and
`#[native]` know nothing of async.

| Topic | Decided |
| --- | --- |
| Type errors | Argument decoding happens before the promise exists, so a `TypeError` is thrown synchronously. A `Failure` found synchronously (a disposed handle, a busy read side) **also throws synchronously** when the function is `sync`, and **rejects** when it is `async`: an async function never throws an `OrigineError`. |
| `stat.ops` | The number of live `Pending`s whose loop is this one. `HostState.pending` is a slab; add the loop id to `Pending` and count on demand in `loop.stat`. |
| Cancelling | Every async native that acts on a handle records `(pending id, AbortHandle)` in the handle core's `ops` list and removes it when it settles. `api.io.handle.cancel` aborts each task and settles each `Pending` with `Canceled` (`take_pending` + `finish`). Disposing a handle does the same first. **A pull that takes an item from a queue must not lose it to a cancel:** the task finishes before its completion runs, and a cancel in between takes the `Pending`, so the completion finds none and drops the result (`host.rs` `start` / `take_pending`). Such a task therefore only waits for readiness, and the pop happens inside the completion, after it found its `Pending` still present; `Canceled` then means nothing was taken. Applies to `h2.next`, `h3.next`, `stream.read`, `accept`, `recv` and every `next` / `read` that returns a queued item or a lease. |
| Dropping a future | An aborted task drops its future, which cancels its loop op (`origine_io` does this). A buffer the kernel may still write to is kept alive by the op, as today. |
| Never block | No native blocks the isolate thread except `api.fs.sync.*`, `api.fs.root`, `api.sys.stdio.write`, `api.net.dns.system` and `api.isolate.snapshot.create`, whose rows say so. |

## 5. Handles

| Topic | Decided |
| --- | --- |
| Class | One `#[class]` per kind (`class.rs`, `gc.rs`), constructor throws, **no members** except the dispose symbol. The class object is installed in the kind's namespace under the name the type file gives (`api.net.tcp.Listener`). |
| Core | The Rust value in the cppgc object is `Rc<Core>` for that kind (`Rc<Conn>` for sockets, as `Front` holds today). All state is in the core; the JS object is only a key to it. |
| Ownership | **One owner tree** (research §0.6). Every resource handle has exactly one owner, fixed at creation, from this table. The owner keeps the child's JS object alive while the child is open, and disposes it before itself. |
| Owner table | `Loop` owns: `Timer`, `Stream` (tcp, pipe, `from`), `TcpListener`, **accepted TCP streams** (not the listener), `UdpSocket`, `Resolver`, `QuicEndpoint`, `HttpClient`, `HttpServer`, every live `Lease` read on it. `QuicEndpoint` owns its `QuicConn`s. `QuicConn` owns its `QuicStream`s and its `H3Session`. `HttpClient` / `HttpServer` own their `HttpExchange`s (and what they consumed). `HttpExchange` owns its body `Stream`. The host owns `Loop`s, root `Dir`s, `Port`s, `Graph`s, `Context`s, `Module`s. `Dir` owns the `Dir`s and `File`s opened under it. |
| `Owner` | `struct Owner { children: RefCell<Slab<Child>> }` in `origine_ext` (the support crate), embedded in every core that owns. `Child { core: Rc<dyn Teardown>, object: v8::Global<v8::Object> }`: the `Global` is the GC root. The creating native calls `owner.adopt(core, object) -> usize`. The child core stores `owner: Weak<dyn OwnerRef>` and `slot: Cell<usize>`, and its teardown calls `owner.release(slot)` (O(1)). Replaces `IoCore.roots`, the weak `conns` / `closers` lists and `FsHandle.children`. |
| Owner teardown | Take the slab out (so a child's own `release` during teardown is a no-op), dispose the children **newest first** (reverse slot creation order: keep a monotonic `seq` per child), then the owner's own teardown. Async owners start every child's teardown and resolve after all of them and their own close resolved. |
| `live(host)` | Each core has `disposed: Cell<bool>`; `live` fails `BadHandle` when it or any owner up the chain is disposed (a child of a disposed owner is disposed by teardown anyway; the walk is a debug assertion). Every function calls it first. |
| Consumed | A function that takes over a handle (`tls.client/server`, `h2.client/server`, `quic.attach`, `http.server` listeners and endpoint, `http.client` endpoint) refuses first, touching nothing, with `ResourceBusy` if the old handle has a pending operation, a sink, or unsent output. Then: set the old core's `disposed`, move its resource to the new core, and put the new core **in the old one's slot of the same owner** (`owner.replace(slot, core, object)`). For a stream, the resource handed over is `Prefixed` (conventions 11): unread input moves with it, nothing is lost. |
| Used | A handle passed as an option that is neither consumed nor owned is **used**: the user holds an `Rc` of its core. Only `http.client`'s `resolver` is used. When the program disposes a used handle, the user's next operation that needs it fails `BadHandle` with `subject` = the option name (`'resolver'`). Any new option that takes a handle must say in its doc comment whether it consumes or uses. |
| Configuration values | `Rc`-shared immutable data in a cppgc object, not rooted, no dispose symbol, collected normally (as `RootPki` and friends are today, minus `release()`; delete `Releasable`). |

## 6. Dispose

| Topic | Decided |
| --- | --- |
| Where | Two per-realm prototype objects, made by the core when `api` is bound: `AsyncDisposeProto` with one property keyed by `v8::Symbol::get_async_dispose(isolate)` and `DisposeProto` keyed by `v8::Symbol::get_dispose(isolate)`. Each class's prototype template inherits the right one (`FunctionTemplate::Inherit` from a hidden base template that carries the symbol method). Frozen. |
| Dispatch | The one native behind each symbol unwraps `this` to `&dyn Dispose` (a trait every kind's core implements) through the kind's `TypeId`; a receiver that is not a handle is a `TypeError`. |
| `[Symbol.asyncDispose]` | Returns a promise. First call: run the kind's teardown (cancel ops, drop the sink, free the descriptor, clear `ref`, remove the root), store the promise in the core (`closing: RefCell<Option<Global<Promise>>>`), resolve it when the descriptor is really closed. Every later call returns the stored promise. Model: `Io::close` and `HostState::closings` (`io.rs`, `host.rs`). It never rejects. |
| `[Symbol.dispose]` | Synchronous, returns `undefined`, idempotent, never throws for an already disposed handle. |
| Order inside teardown | 1 mark `disposed`; 2 dispose the children it owns (conventions 5, newest first); 3 reject pending operations `Canceled`; 4 drop the sink without calling it; 5 release the resource; 6 clear `ref` (which may resolve `loop.run`); 7 `owner.release(slot)`. |
| No other name | Do not add `close`, `release`, `free` or `destroy` to any table or prototype. `rg "\"close\"\|\"release\"" rust/crates/ext` must find nothing in native tables. |

## 7. Sinks (event mode)

| Topic | Decided |
| --- | --- |
| Decoding | A sink is an object; read each **own data property** named in the sink's type, once, at `subscribe`. Required handlers missing or not functions: `TypeError`. Unknown keys: `TypeError`. Optional handlers (`writable`) may be absent. Store each as `v8::Global<v8::Function>` in the handle's `Hub` (`sub.rs`). |
| Calling | From `sub::deliver` in `host::poll`, inside the context that subscribed, with `undefined` as receiver. One event at a time, in arrival order, per handle. **One microtask checkpoint per handle per delivery pass** (all events ready for that handle in this turn, then the checkpoint), not one per event (decided, research L3). Document it in api.md: "microtasks run between batches of one handle's events". |
| A handler throws | Report it as an uncaught exception of the program (`unhandled` in `sub.rs`, which exists) and continue with the next event. **Do not** route it to the sink's `error` (today's `fail` does; delete that path). |
| A handler returns a promise | Ignore the value. |
| Starting | `subscribe` sets the read side to `Event`, starts the pump if it is not running, and delivery begins on the next turn of the loop (never inside `subscribe`). |
| One reader | `ReadSide { Idle, Pull, Event }` in the core. `subscribe` when not `Idle`: `ResourceBusy`. A pull when not `Idle`: `ResourceBusy` (a second pull while one is pending included). `unsubscribe` when not `Event`: no-op. |
| Lifetime | A hub never counts as work (as today: pumps are excluded from `live_items` through `Idle`). Only `ref` does. |

## 8. Leases

| Topic | Decided |
| --- | --- |
| The object | A `Uint8Array` over an `ArrayBuffer` whose backing store is one of two kinds, invisible to JS: **slab** (a window carved from a receive slab, `pinned::carve`, `pinned.rs:266`, for `Fill` kinds) or **owned** (an engine's `Vec<u8>` adopted with `v8::ArrayBuffer::new_backing_store_from_vec`, for `Push` kinds, conventions 11). Its prototype is the realm's `LeaseProto` (prototype `Uint8Array.prototype`, one own property keyed by `v8::Symbol::get_dispose`). Set it with `SetPrototype` on the **first** lease of the realm only, then make every later lease from that lease's map (`v8::Object::New` is not usable for typed arrays: create with `Uint8Array::new`, then `SetPrototype`; V8 caches the transition, so verify with a micro-benchmark of 1M read → dispose that the cost is under 5% of a read; if not, raise it with the owner). `api.io.stream.Lease` is a function template (throwing constructor) whose `prototype` is `LeaseProto`. All native: delete the JS `lease` factory that `http_link` / `net_link` receive today. |
| Dispose | Look the lease up in the loop's table by its `ArrayBuffer`'s identity (the table holds the `Global<ArrayBuffer>`; compare with `StrictEquals`; keep a `HashMap` keyed by the backing store data pointer for O(1), falling back to a scan only for a zero-length store). If the entry is already `disposed`: return. Otherwise set `disposed`, return the **recorded length** as credit (below), detach the buffer if it is not already detached, drop the entry. |
| JS detached it first | Allowed (decided, research L1). `lease.buffer.transfer()` or a transfer list detaches the buffer outside native control. The entry still holds the length, so dispose returns the credit as above. Memory is safe: a carved store keeps its slab alive (`pinned.rs:257-274`), and the pump never writes into a slab window it already carved, so the transferred bytes stay valid. A transferred chunk pins its slab until every buffer over it is gone: say so in the `Lease` doc comment. Never derive credit or idempotency from `buffer.detached`. |
| Credit | Each reading core has `Rc<Credit { queued: Cell<usize>, leased: Cell<usize>, window: Cell<usize>, waker, on_return: Option<Box<dyn Fn(usize)>> }>`. Creating a lease adds its length to `leased`; disposing subtracts and wakes the pump, and calls `on_return(n)` (h2 body: `consume`; QUIC: `Connection::consume`; batched: call when at least half a window came back, or the stream's queue is empty). The loop's table: `leases: HashMap<*const u8, LeaseEntry { credit: Weak<Credit>, len: usize, disposed: bool, buffer: Global<ArrayBuffer> }>`; the `Global` is the root that keeps a live lease from being collected. |
| Owner | A lease is owned by the **loop** of the stream it came from, never by the stream: it stays valid after its stream is disposed (its credit then goes nowhere). |
| Loop disposed | Detach every lease in the table that is not detached, then clear it. |
| No credit | Leases of `api.net.h2` DATA frames, datagrams and `api.net.quic.recvDatagram` are in the table with a dead `Weak`: memory only. |

## 9. Limits

Every capacity is a field the caller sets, stored in the core, read on each use. The former constants and where
they go:

| Today | Becomes |
| --- | --- |
| `MAX_QUEUED = 8` chunks, `CHUNK = 16 KiB` (`sub.rs`) | `limits.window` (bytes) and `limits.chunk` |
| `QUEUE_LIMIT = 1 MiB` (`conn.rs`) | `limits.send` |
| `DATAGRAM = 65535` (`sub.rs`) | the `max` argument of `udp.recv`; in event mode the socket's `UdpOptions.chunk` (1..=65535). `UDP_MAX_PAYLOAD = 65535` stays only as the upper bound of that check |
| "drop the oldest beyond 64" QUIC datagrams (impl/05) | `QuicLimits.datagrams` |
| `SLAB`, `SLAB_TARGET` (`sub.rs`) | stay internal: `SLAB = max(4 * chunk, 64 KiB)`; they are memory strategy, not behaviour |
| 100 ms cap on a blocking wait (`host.zig` `platform_poll_ns`) | stays internal, unchanged |

Defaults when a creating function takes no limits (TCP streams): `window = 1 MiB`, `chunk = 16 KiB`,
`send = 1 MiB`, the values of today. They are named constants in the `stream` extension and are what
`api.io.stream.limits` reports.

## 10. Tests

| Topic | Decided |
| --- | --- |
| Where | The existing managed tests (`src/tests/managed/*.zig`: a Host runs a JS program) are the model. Each extension owns `tests/<name>.zig` listed in its descriptor. |
| What | One test per "T:" in the rows, plus for every namespace: wrong handle kind is `TypeError`; disposed handle is `BadHandle`; dispose twice is fine; an unknown option key is `TypeError`. |
| Engines | Protocol engines keep their own pipe-based tests (`origine_h2`, `origine_tls`, `origine_quic`); the native rows are tested over loopback sockets. |
| Types | `types/tests/*.ts` are replaced by the examples of `docs/redesign/examples`, moved to `examples/` and checked by the same job. |
| Ownership | For every kind that owns: disposing the owner disposes each child (the child answers `disposed === true`); disposing a child leaves the owner usable; `loop.stat().handles` drops by the subtree's size. |

## 11. Stream sources and handover

Every byte stream's read side is one `ReadAhead` (api.md §9 "Read side") fed by one of two kinds of source.

```rust
// origine_ext::stream (stage 2; the `stream` extension owns it, other extensions register through `stream::KIND`)
pub enum Source {
    /// The pump receives into a slab window: TCP, TLS, pipes. One copy (kernel or rustls into the slab).
    Fill(Rc<dyn FillKind>),
    /// The engine owns the bytes already and pushes them: QUIC streams, h2/h3 bodies. Zero extra copies.
    Push(Rc<dyn PushKind>),
}
pub trait FillKind { fn fill(&self, buf: GuestBuf) -> LocalBoxFuture<'_, (io::Result<usize>, GuestBuf)>; /* + the write side */ }
pub trait PushKind { /* the engine calls ReadAhead::push(Chunk::Owned(vec)) and ReadAhead::end / fail; the kind only exposes the write side and `credit_returned(n)` */ }
```

| Topic | Decided |
| --- | --- |
| `Chunk` | `enum Chunk { Slab { slab, offset, len }, Owned(Vec<u8>) }`. A lease of a `Slab` chunk is `pinned::carve`; of an `Owned` chunk, `new_backing_store_from_vec` (no copy). Splitting a chunk for a smaller `max` keeps the rest queued with its offset advanced (an `Owned` chunk is split by copying the smaller part only: take `min(max, len)` from the front with `Vec::drain` when `max < len / 2`, else `split_off`). |
| Push credit | A push kind does not consult the window itself: `ReadAhead::push` always accepts (the engine's own flow control, MAX_STREAM_DATA or WINDOW_UPDATE, is what bounds it), and the engine extends the peer's credit only from `Credit::on_return`. |
| Handover (`Prefixed`) | Consuming a `Fill` stream: `take()` 1 refuses per conventions 5; 2 tells the pump to stop arming new receives; 3 returns `Prefixed { queue: VecDeque<Chunk>, inflight: Option<RecvFuture>, kind: Rc<dyn FillKind> }`, which implements `FillKind` (and the transport traits the engines read through: `origine_transport`'s, verify the name in `sockstream.rs`). Its `fill` copies from `queue` first, then awaits `inflight` and serves its bytes, then calls `kind.fill` directly (pass-through, no cost once drained). Leases the program holds stay the program's. T: read 5 bytes of a 20-byte banner, `tls.client` on the stream, the TLS engine's first bytes are bytes 6-20 followed by the server's records. |
| Re-entrancy | A `stream.from` JS stream whose `ops.read` calls `api.io.stream.read` on its own handle gets `ResourceBusy` (the read side is `Pull` while `fill` runs). |

## 12. Delegating a task

Written for an implementer that has not read the design discussion.

1. Read [README.md](README.md) "Tasks" for your task's id, its inputs, its files and its "done when". Read only
   the sections it names, plus this file.
2. Before changing a function, read its current body in full. A row's "verify" means: read the named code and
   stop to ask if it contradicts the row.
3. Write the test named by the row's "T:" first when it can be written against the current surface; otherwise
   right after.
4. Keep to the files of your task. If a fix needs another task's file, stop and report instead of editing it.
5. Build the narrowest target that compiles your change (`bazel build` of the crate or `zig build` step named in
   the task); run your task's tests; run the full suite only at the end of a stage.
6. Report: what changed (files), what was verified (tests run, their output), what was not done.

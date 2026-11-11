# Conventions every native follows

Paths are relative to the repository root. "Today" names code that exists; it moves into extension crates in
stage 0 ([01-extensions.md](01-extensions.md)) but keeps its content unless a row says otherwise.

## 1. Declaring a native

| Topic | Decided |
| --- | --- |
| Rust | Keep `#[native(path = "ns.fn", side_effect = …)]` (`rust/crates/origine_api_macros/src/native.rs`). Drop the `needs` argument (an extension is present or it is not) and the `promise` form stays for async functions. The path is the function's `Op` name; the macro passes it to the error path so no function names itself. |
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
pub enum Context { None, Cert(CertReason), Alert(u8), Protocol { protocol: Protocol, code: u64 }, Rcode(u16), Stalled { ops: u32, refs: u32, subscriptions: u32 } }
```

| Topic | Decided |
| --- | --- |
| `Kind` | One Rust enum, generated from the single Zig enum that replaces `IoErrno` + `HostErrno` in `src/api/errno_codes.zig` (same generator, `src/gen_contracts.zig`; contracts surface D). Its numeric values are private to Zig and Rust. The JS value is the variant's name. |
| `op` | Not in `Failure`. The `#[native]` wrapper adds the function's path when it turns a `Failure` into a JS value; a promise's `Pending` stores the path at creation (`host.rs` `Pending::new` gets one more field). |
| Building the JS value | `error_value` in `native.rs`: instantiate the realm's `OrigineError` (its constructor function is fetched once per realm from the `origine:@std/errors` module namespace and kept in the extension state), then define own properties `kind`, `op`, `subject`, `os`, `context` in that order, all always present. No message string, no stack: create the object with `Object::New` + `SetPrototype(OrigineError.prototype)`, not by calling the constructor. With `Config.errors.stacks` on, call `Error.captureStackTrace(error)` after. |
| `context` value | `undefined` for `Context::None`; otherwise a frozen plain object with the keys of `ErrorContext` in `types/std/errors.d.ts` (`{ reason }`, `{ alert }`, `{ protocol, code }`, `{ rcode }`, `{ ops, refs, subscriptions }`). |
| From `io::Error` | Keep `errno_of` (`origine_api_core/src/errno.rs`) as `kind_of(&io::Error) -> Kind`; `os` = `raw_os_error()`. |
| From crate enums | Each engine's mapping function (`tls_error` in `tls.rs`, `h2_error` / `conn_error` in `h2.rs`, `dns_error` in `dns.rs`, the QUIC one) returns a `Failure` with a typed `Context` instead of a `subject` string. The tables are in the rows of those extensions. |
| `subject` | Only what the caller supplied: a relative path, `addr.to_string()`, a host name, a module id. Never a host path, never a rendered error. |
| Zig | `Call.fail` (`src/api/call.zig`) stops writing an errno cell: it throws the same `OrigineError` value, built by one shared function exported from Rust (`origine_ext_error(isolate, kind, op, subject, os)`), so both languages produce identical objects. |
| Deleted | the errno cell (`native.errno`), `ErrorDetail` (`src/api/error_detail.zig`), `IoError.check`, `settling` / `failure` in `glue/util.js`. |

## 4. Asynchronous functions

Reuse the promise machinery as it is: `Op`, `promise`, `Pending`, `HostState::start`, `finish`
(`native.rs`, `host.rs`). An async native returns `Op::new(loop_id, future)`; the wrapper makes the promise,
parks the `Pending`, spawns the future on the loop's `origine_io::rt::Runtime`, and `turn` settles it on the
isolate thread.

| Topic | Decided |
| --- | --- |
| Type errors | Argument decoding happens before the promise exists, so a `TypeError` is thrown synchronously. A `Failure` found synchronously (a disposed handle, a busy read side) **also throws synchronously** when the function is `sync`, and **rejects** when it is `async`: an async function never throws an `OrigineError`. |
| `stat.ops` | The number of live `Pending`s whose loop is this one. `HostState.pending` is a slab; add the loop id to `Pending` and count on demand in `loop.stat`. |
| Cancelling | Every async native that acts on a handle records `(pending id, AbortHandle)` in the handle core's `ops` list and removes it when it settles. `api.handle.cancel` aborts each task and settles each `Pending` with `Canceled` (`take_pending` + `finish`). Disposing a handle does the same first. |
| Dropping a future | An aborted task drops its future, which cancels its loop op (`origine_io` does this). A buffer the kernel may still write to is kept alive by the op, as today. |
| Never block | No native blocks the isolate thread except `api.fs.sync.*`, `api.stdio.write` and `api.snapshot.create`, whose rows say so. |

## 5. Handles

| Topic | Decided |
| --- | --- |
| Class | One `#[class]` per kind (`class.rs`, `gc.rs`), constructor throws, **no members** except the dispose symbol. The class object is installed in the kind's namespace under the name the type file gives (`api.tcp.Listener`). |
| Core | The Rust value in the cppgc object is `Rc<Core>` for that kind (`Rc<Conn>` for sockets, as `Front` holds today). All state is in the core; the JS object is only a key to it. |
| Rooting | `IoCore` (`io.rs`) gains `roots: RefCell<HashMap<usize, v8::Global<v8::Object>>>`, keyed by the core's address. The function that creates a handle inserts it (every creating native has a scope); disposal removes it. This is what makes an open handle a GC root. Replace the weak `conns` and `closers` lists with iteration over `roots` when the loop is disposed. |
| `live(host)` | Each core has `disposed: Cell<bool>` and a reference to its loop's core; `live` fails `BadHandle` when either is disposed. Every function calls it first. |
| Consumed | A function that takes over a handle sets the old core's `disposed` (after taking its resource), removes its root, and gives the resource to the new core. It refuses first, touching nothing, with `ResourceBusy` if the old handle has a pending operation, a sink, queued output or an ended side (today's `Conn::idle`, `conn.rs`). |
| Configuration values | `Rc`-shared immutable data in a cppgc object, not rooted, no dispose symbol, collected normally (as `RootPki` and friends are today, minus `release()`; delete `Releasable`). |

## 6. Dispose

| Topic | Decided |
| --- | --- |
| Where | Two per-realm prototype objects, made by the core when `api` is bound: `AsyncDisposeProto` with one property keyed by `v8::Symbol::get_async_dispose(isolate)` and `DisposeProto` keyed by `v8::Symbol::get_dispose(isolate)`. Each class's prototype template inherits the right one (`FunctionTemplate::Inherit` from a hidden base template that carries the symbol method). Frozen. |
| Dispatch | The one native behind each symbol unwraps `this` to `&dyn Dispose` (a trait every kind's core implements) through the kind's `TypeId`; a receiver that is not a handle is a `TypeError`. |
| `[Symbol.asyncDispose]` | Returns a promise. First call: run the kind's teardown (cancel ops, drop the sink, free the descriptor, clear `ref`, remove the root), store the promise in the core (`closing: RefCell<Option<Global<Promise>>>`), resolve it when the descriptor is really closed. Every later call returns the stored promise. Model: `Io::close` and `HostState::closings` (`io.rs`, `host.rs`). It never rejects. |
| `[Symbol.dispose]` | Synchronous, returns `undefined`, idempotent, never throws for an already disposed handle. |
| Order inside teardown | 1 mark `disposed`; 2 reject pending operations `Canceled`; 3 drop the sink without calling it; 4 release the resource; 5 clear `ref` (which may resolve `loop.run`); 6 remove the root. |
| No other name | Do not add `close`, `release`, `free` or `destroy` to any table or prototype. `rg "\"close\"\|\"release\"" rust/crates/ext` must find nothing in native tables. |

## 7. Sinks (event mode)

| Topic | Decided |
| --- | --- |
| Decoding | A sink is an object; read each **own data property** named in the sink's type, once, at `subscribe`. Required handlers missing or not functions: `TypeError`. Unknown keys: `TypeError`. Optional handlers (`writable`) may be absent. Store each as `v8::Global<v8::Function>` in the handle's `Hub` (`sub.rs`). |
| Calling | From `sub::deliver` in `host::poll`, inside the context that subscribed, with `undefined` as receiver, then a microtask checkpoint (as today). One event at a time, in arrival order, per handle. |
| A handler throws | Report it as an uncaught exception of the program (`unhandled` in `sub.rs`, which exists) and continue with the next event. **Do not** route it to the sink's `error` (today's `fail` does; delete that path). |
| A handler returns a promise | Ignore the value. |
| Starting | `subscribe` sets the read side to `Event`, starts the pump if it is not running, and delivery begins on the next turn of the loop (never inside `subscribe`). |
| One reader | `ReadSide { Idle, Pull, Event }` in the core. `subscribe` when not `Idle`: `ResourceBusy`. A pull when not `Idle`: `ResourceBusy` (a second pull while one is pending included). `unsubscribe` when not `Event`: no-op. |
| Lifetime | A hub never counts as work (as today: pumps are excluded from `live_items` through `Idle`). Only `ref` does. |

## 8. Leases

| Topic | Decided |
| --- | --- |
| The object | A `Uint8Array` over an `ArrayBuffer` carved from a slab (`pinned::carve`, `pinned.rs`) or allocated for the purpose (`pinned::alloc_for_read`). After creating it, set its prototype to the realm's `LeaseProto`: an object whose prototype is `Uint8Array.prototype` and whose only own property is keyed by `v8::Symbol::get_dispose`. `api.stream.Lease` is a function template (throwing constructor) whose `prototype` property is `LeaseProto`, so `instanceof` works. All native: delete the JS `lease` factory that `http_link` / `net_link` receive today. |
| Dispose | The body of `net_release` (`stream.rs`): detach the buffer; idempotent for a detached one. Then return credit (below) and drop the lease's root. |
| Credit | Each reading core has `Rc<Credit { queued: Cell<usize>, leased: Cell<usize>, window: Cell<usize>, waker }>`. Creating a lease adds its length to `leased`; disposing subtracts and wakes the pump. Keep a `Weak<Credit>` and the length in a side table of the loop keyed by the backing store's data pointer (`leases: HashMap<*const u8, (Weak<Credit>, usize, Global<Uint8Array>)>`); the `Global` is the root that keeps a live lease from being collected. |
| Loop disposed | Detach every lease in the table, then clear it. |
| No credit | Leases of `api.h2` DATA frames, datagrams and `api.quic.recvDatagram` are in the table with a dead `Weak`: memory only. |

## 9. Limits

Every capacity is a field the caller sets, stored in the core, read on each use. The former constants and where
they go:

| Today | Becomes |
| --- | --- |
| `MAX_QUEUED = 8` chunks, `CHUNK = 16 KiB` (`sub.rs`) | `limits.window` (bytes) and `limits.chunk` |
| `QUEUE_LIMIT = 1 MiB` (`conn.rs`) | `limits.send` |
| `DATAGRAM = 65535` (`sub.rs`) | the `max` argument of `udp.recv`; in event mode the socket's `chunk` = 65535, fixed by the protocol, the one constant that stays, named `UDP_MAX_PAYLOAD` |
| `SLAB`, `SLAB_TARGET` (`sub.rs`) | stay internal: `SLAB = max(4 * chunk, 64 KiB)`; they are memory strategy, not behaviour |
| 100 ms cap on a blocking wait (`host.zig` `platform_poll_ns`) | stays internal, unchanged |

Defaults when a creating function takes no limits (TCP streams): `window = 1 MiB`, `chunk = 16 KiB`,
`send = 1 MiB`, the values of today. They are named constants in the `stream` extension and are what
`api.stream.limits` reports.

## 10. Tests

| Topic | Decided |
| --- | --- |
| Where | The existing managed tests (`src/tests/managed/*.zig`: a Host runs a JS program) are the model. Each extension owns `tests/<name>.zig` listed in its descriptor. |
| What | One test per "T:" in the rows, plus for every namespace: wrong handle kind is `TypeError`; disposed handle is `BadHandle`; dispose twice is fine; an unknown option key is `TypeError`. |
| Engines | Protocol engines keep their own pipe-based tests (`origine_h2`, `origine_tls`, `origine_quic`); the native rows are tested over loopback sockets. |
| Types | `types/tests/*.ts` are replaced by the examples of `docs/redesign/examples`, moved to `examples/` and checked by the same job. |

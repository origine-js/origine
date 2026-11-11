# `stream`, `tcp`, `udp` (Rust, `rust/crates/ext/stream/`, `ext/net/`)

Starts from `conn.rs` (the `Conn` core, the `Outbox`, the write pump), `sub.rs` (hubs, pumps, slabs, delivery),
`stream.rs` (the natives), `net.rs` (sockets, the ceiling check), `udp.rs`, `sockstream.rs` (the transport
bridge and JS streams).

## The stream core

`Conn` stays the core of every socket-backed stream. Generalise it so other extensions can provide streams.

| Item | Method | Notes |
| --- | --- | --- |
| `trait StreamKind` | In the `stream` extension: `fn fill(&self, buf: GuestBuf) -> impl Future<Output = (io::Result<usize>, GuestBuf)>` (one receive into a slab window; 0 = end), `fn try_write(&self, bytes: &[u8]) -> io::Result<usize>`, `fn send(&self, buf: Vec<u8>) -> impl Future<…>`, `fn finish_write(&self)`, `fn shutdown_read(&self)`, `fn close(&self)`, `fn protocol(&self) -> &'static str`. `Socket` (`net.rs`) implements it for TCP, TLS and pipes (its `recv`, `send`, `try_write`, `finish_write`, `shutdown_write`, `shutdown` are exactly these). | `Conn.socket` becomes `RefCell<Option<Rc<dyn StreamKind>>>`. QUIC streams and HTTP bodies implement the trait in their own extensions and register through the `stream::KIND` slot (a `TypeId` → constructor is not needed: they just build a `Conn` with their kind). |
| read-ahead | Replace `Flow`'s chunk counting with `Credit { queued, leased, window }` (conventions 8) and a `VecDeque<Chunk>` on the core, where `Chunk { slab, offset, len }`. `read_pump` (`sub.rs`) is **the only reader** in both modes: it loops `while queued + leased < window { fill(next slab window of at most limits.chunk) }`, pushes the chunk, and wakes the reader. | Start the pump on the first `read`, `readInto` or `subscribe`, not at creation (an unread stream consumes nothing). `Flow::room` becomes the `queued + leased < window` wait. |
| end and failure | The pump stores `ended: Cell<bool>` (a 0-byte fill) or `failed: RefCell<Option<Failure>>` after the queued chunks, then stops. | A pull drains queued chunks first, then reports end or the failure. The failure is reported once to a sink (`error`), and to every later pull. |
| no self-close | Delete `Conn::settle` and the `peer_ended` / `write_ended` close rule (`conn.rs`: "A stream closes itself once both are"). The core is closed only by dispose. | `end` in event mode is delivered once. |
| protocol tag | The handle's `protocol` brand is only a TypeScript type; natively `tcp.local(stream)` checks `kind.protocol() == "tcp"` and is a `TypeError` otherwise. | |

## `api.stream`

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `read(s, max)` | async | 1 `live`; read side must be `Idle` (`ResourceBusy`), set `Pull`. 2 `max`: integer 1..=2^28 (`TypeError`). 3 start the pump if needed. 4 wait for a chunk, the end or a failure. 5 take `min(max, chunk.len)` bytes from the front chunk (split the chunk if `max` is smaller: the rest stays queued with its offset advanced), carve them (`pinned::carve`), build the lease (conventions 8), move the bytes from `queued` to `leased`. 6 set `Idle`, resolve the lease; at the end resolve `undefined`. | A stream not yet connected or still handshaking: `NotConnected`. T: two reads in a row get consecutive bytes; a read after the peer's FIN resolves `undefined` every time. |
| `readInto(s, buffer)` | async | As `read` up to step 4, then copy up to `buffer.byteLength` bytes from the front chunk into `buffer` at completion with `copy_into` (`native.rs`), subtract them from `queued` (they are never leased), resolve the count; 0 at the end. | `buffer` empty: `TypeError`. `buffer` detached meanwhile: reject `BadHandle`, and the bytes stay queued. Replaces `read_copy`; the detaching `read_into` (`stream.rs`) is deleted. |
| `subscribe(s, sink)` | event | 1 `live`; read side `Idle` else `ResourceBusy`; set `Event`. 2 decode the sink: `data`, `end`, `error` required, `writable` optional. 3 create the hub (`ensure_hub`, `sub.rs`), start the pump. 4 each queued chunk becomes a `data` event: the reused `DataEvent` object answers `length`, and `buffer()` carves and returns the lease (the body of `sub::take`). When the handler returns without calling `buffer()`, subtract the chunk from `queued`. | `DataEvent` keeps its class with exactly two members (`length`, `buffer`); calling either after the handler returned is a `TypeError` (today's rule). `end` and `error` are delivered after the chunks before them. |
| `unsubscribe(s)` | sync | `sub::unsubscribe`: drop the hub and its handlers, set `Idle`. The pump keeps its queue. | No-op when not subscribed. A `data` event being delivered completes. |
| `pause(s)` / `resume(s)` | sync | `sub::set_paused` as today: parked events stay in order; the pump stops at the window. | On a stream that is not subscribed both are no-ops. |
| `readState(s)` | sync fast | The `ReadSide` as the `ReadState` string. | |
| `write(s, bytes)` | sync fast (slow path when it must queue) | 1 `live`; write side ended: `BrokenPipe`. 2 if the outbox is empty, `kind.try_write(bytes)` (the body of `Conn::direct_write`); `WouldBlock` counts as 0. 3 copy as much of the rest as fits under `limits.send - out.bytes` into the outbox (`Conn::accept_bytes`) and wake the write pump. 4 return taken-by-kernel + copied. | Never detaches, never blocks. A previous write failure: throw that failure. TLS has no direct lane: its `try_write` always returns 0, so everything is queued. If it returned less than `bytes.byteLength`, set `want_writable`. Replaces `SendQueue::put` and `Direct::write`. |
| `writable(s)` | async | Resolve when `out.bytes < limits.send` (`Conn::turn` with that predicate). Already true: resolve on the next turn. | Rejects with the stream's failure, or `Canceled`. In event mode the write pump pushes a `Writable` event when `want_writable` is set and room appears, then clears it. |
| `flush(s)` | async | `Conn::drained`. | Resolves when the outbox is empty and the kind's `send` returned (kernel took it; TLS: records handed down). |
| `queued(s)` | sync fast | `out.bytes`. | |
| `shutdown(s, how)` | async | `Write`: `Conn::end_write` (flush, then `finish_write`: FIN, `close_notify`, QUIC FIN, end of an HTTP body). `Read`: `Conn::end_read` (stop the pump, drop the queue, `shutdown_read`). `Both`: both, write first. | Idempotent per side. After `Write`, `write` is `BrokenPipe`. `how` not a `Shutdown`: `TypeError`. |
| `limits(s)` | sync | Frozen `{ window, chunk, send }`. | |
| `setLimits(s, limits)` | sync | Each present key: positive integer (`TypeError`); `chunk <= window`. Store; wake the pump (a larger window may let it read) and writers. | Shrinking below what is queued discards nothing: reading simply stays stopped until it drains. |
| `from(loop, ops, limits)` | sync | Generalise `JsStream::adopt` (`sockstream.rs`): read the own function properties `read`, `write`, `writable`, `shutdown` and the method keyed by `Symbol.asyncDispose`; keep the object as a `Global` in the extension state; build a `Conn` whose kind is the JS stream (its `fill` calls `ops.read(len)` and copies the result, its `send` loops `ops.write` / `await ops.writable()` as `put_more` does today). | Every call into `ops` runs on the isolate thread from the completion queue. A rejection that is an `OrigineError` fails the stream with that kind; any other value with `Unexpected`; a value of the wrong type with `InvalidData`; `subject` is the method name. Disposing the handle calls `ops[Symbol.asyncDispose]()` once, without awaiting. |
| `[Symbol.asyncDispose]` | async | Teardown (conventions 6): abort both pumps, drop the outbox (pending `flush` / `writable` reject `Canceled`), `kind.close()`, resolve when the descriptor's close op completed. | Queued unsent bytes are discarded: say so in the std doc comment (it is `shutdown(Write)` then dispose for a clean end). |

## `api.tcp`

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `socket(loop)` | sync | A `Conn` of kind TCP with no socket yet (`Conn::unconnected(io)`: `socket: None`, `local: None`). Rooted. | Stream functions on it: `NotConnected`. |
| `bind(s, local)` | sync | 1 must be unconnected and unbound (`InvalidInput` otherwise). 2 `net::allowed(host, addr, Use::Listen)`. 3 `net::new_stream(&addr)`'s socket creation (`new_socket`), then `bind(2)` (declare it `extern "C"` next to `socket`). 4 keep the descriptor in the core. | `AddressInUse`, `PermissionDenied` (subject = the address). |
| `connect(s, remote)` | async | 1 `live`; already connected or connecting: `InvalidInput`. 2 `net::allowed(host, addr, Use::Connect)`. 3 if unbound create the socket for the address family. 4 `lp.connect(fd, net::sockaddr_bytes(&addr))` (the tail of `net::connect_stream`). 5 `net::prepare` (non-blocking, no SIGPIPE), wrap as `Socket::stream`, install into the core, fill `local` / `peer`. | `PermissionDenied` (subject `ip:port`), `ConnectionRefused`, `TimedOut` (the OS's), `Canceled`. A failed connect leaves the handle unconnected and reusable. Family mismatch with a bound local address: `InvalidInput`. |
| `configure(s, config)` | sync | `nodelay`: `TcpStream::set_nodelay`. `keepalive`: `SO_KEEPALIVE` plus the idle time (`TCP_KEEPIDLE` on Linux, `TCP_KEEPALIVE` on macOS) through `setsockopt` (same extern as `no_sigpipe`). Before `connect`: store and apply when the socket exists. | Unknown key: `TypeError`. `keepalive` 0 turns it off. |
| `listen(loop, local, options)` | sync | 1 `net::allowed(…, Use::Listen)`. 2 socket, `SO_REUSEADDR`, `bind`, `listen(fd, backlog)` (not `std::net::TcpListener::bind`, which fixes the backlog), non-blocking. 3 `Socket::listener`, `Conn` of kind `Listener`, rooted. | `backlog`: integer 1..=65535. `AddressInUse`, `PermissionDenied`. Port 0 needs a rule that allows every port (today's rule). |
| `accept(l)` | async | Read side `Idle` else `ResourceBusy`. `sub::accept_one(listener, lp)`; wrap the stream as a new connected `Conn` (`net::prepare`), rooted; resolve its handle. | Rejects `Canceled` on cancel or dispose. Transient accept errors (`ECONNABORTED`): retry inside, do not surface. |
| `subscribe(l, sink)` | event | `accept_pump` (`sub.rs`) with a sink `{ connection, error }`. Each accepted connection is a `connection` event carrying a new handle. | The pump holds at most `backlog` accepted-but-undelivered connections (replaces `MAX_QUEUED`). A connection delivered to a handler that does nothing with it stays open until the loop is disposed: that is the leak rule, not a special case. |
| `unsubscribe(l)` | sync | Stop the pump; connections already accepted and undelivered stay queued for the next reader. | |
| `local(h)` | sync | `Front::local_addr` → an `Addr` record. | `BadHandle` when disposed; `NotConnected` for an unbound stream. |
| `peer(s)` | sync | `Front::peer_addr`. | `NotConnected` before `connect` resolved. |

## `api.udp`

Core: a `Conn` of kind `Datagram` plus `out: VecDeque<(Vec<u8>, Option<SocketAddr>)>` with a byte count, and
its own `Credit`.

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `bind(loop, local, options)` | sync | `net::allowed(…, Use::Listen)`, `net::bind_datagram(addr)`, `Socket::datagram`. Options `{ send, window }` required, positive integers. | As `IoUdp::bind` today plus the options. |
| `connect(u, remote)` | sync | The body of `udp::connect`: `allowed(…, Use::Connect)`, `connect(2)`, record the peer. | Idempotent re-connect to another peer is allowed (UDP semantics). |
| `send(u, bytes, to?)` | sync | 1 `live`; empty `bytes`: `InvalidInput`; longer than 65507 (IPv4) or 65527 (IPv6): `MessageTooLong`. 2 destination: `to`, else the connected peer, else `NotConnected`; `to` on a connected socket: `InvalidInput`. 3 `allowed(…, Use::Connect)` for `to`. 4 if the queue is empty try one non-blocking `send_to`; success returns the length. 5 else if `queued + len <= options.send` copy and enqueue, wake the send task, return the length. 6 else return 0. | Never partial. The send task drains the queue with `sub::send_to`. A send error on a queued datagram is reported to the `error` sink or the next `recv`; it does not fail the socket (`ConnectionRefused` from ICMP is common). |
| `writable(u)` | async | Resolve when the queue has room for at least one maximum datagram or is empty. | |
| `recv(u, max)` | async | Read side `Idle` else `ResourceBusy`. `sub::recv_from(socket, lp, max)`; allocate with `pinned::alloc_for_read`, build a lease with no credit; resolve frozen `{ data, from, truncated }`. | `max` 1..=65535. `truncated` is true when the datagram was longer than `max` (use `MSG_TRUNC`'s reported length; verify the loop's `recvmsg` returns it, else read with `max + 1` and compare). |
| `subscribe(u, sink)` | event | `datagram_pump` with `{ datagram, error }`. The `DatagramEvent` answers `length`, `from`, `truncated`, `buffer()`. | When `queued + leased >= options.window` the pump stops reading and the kernel drops: documented behaviour. |
| `unsubscribe(u)` | sync | As for streams. | |
| `local(u)` | sync | The bound address. | |

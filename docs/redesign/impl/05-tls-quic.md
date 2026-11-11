# `tls`, `quic` (Rust, `rust/crates/ext/tls/`, `ext/quic/`)

## `api.tls`

Starts from `tls.rs` (natives and classes) over `origine_tls` (`config.rs`: `ClientOptions`, `ServerOptions`,
`TlsClient`, `TlsServer`; `stream.rs`: `TlsStream::connect` / `accept` / `read` / `write` / `shutdown` / `info`)
and `sockstream.rs` (`StreamArg`, `Under`: the transport a native or JS stream becomes).

Kinds (all configuration values: no dispose, collected): `Roots`, `Identity`, `Sessions`, `ClientConfig`,
`ServerConfig`. Delete `ClientAuth`, `Releasable`, every `release()`, and the three `TlsStream*` classes: a TLS
stream is a stream core whose kind is `Socket::over_tls`.

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `bundledRoots()` | sync | `RootPki::bundled` (`tls.rs`). | The same value each call is fine (it is `Arc`-backed); a new handle object each call. |
| `rootsFromPem(pem)` | sync | `RootPki::from_pem`. | No certificate, or one that does not parse: `InvalidData`. |
| `rootsFromDer(certs)` | sync | `RootPki::from_der`. `certs` is an array of `Uint8Array`. | Empty array: `InvalidData`. |
| `identityFromPem(chain, key)` | sync | `Identity::from_pem`. | Key does not match the leaf: `InvalidData`. |
| `identityFromDer(chain, key)` | sync | `Identity::from_der`, with positional arguments instead of today's options record (`DerIdentity`). | |
| `sessions(limit)` | sync | `TlsSessions::create`. `limit` integer >= 1. | |
| `clientConfig(options)` | sync | `tls_client` (`tls.rs`) → `origine_tls::TlsClient::new`. Keys: `roots`, `alpn`, `versions` required; `identity`, `sessions` optional. Add `versions: Vec<Version>` to `origine_tls::ClientOptions` and pass it to rustls' `builder_with_protocol_versions`. | `versions` empty: `TypeError`. `alpn` entries: non-empty strings of at most 255 bytes (`TypeError`). |
| `serverConfig(options)` | sync | `tls_server` → `TlsServer::new`. Keys all required: `identities` (>= 1), `alpn`, `versions`, `clientRoots` (a `Roots` or `undefined`; maps to `ClientAuth::require` / `none`), `tickets` (integer 0..=16). | New in `origine_tls::ServerOptions`: `tickets`. For TLS 1.3 set rustls' `send_tls13_tickets = tickets` and install a ticketer (`rustls::crypto::aws_lc_rs::Ticketer::new()`) when `tickets > 0`; with 0 install neither, so nothing resumes. This closes item 4 of `docs/api-unintuitive.md`. T: with `tickets: 1` and a client `sessions`, the second handshake has `resumed === true`. |
| `client(config, under, servername)` | sync | 1 decode `under` with `StreamArg` (`sockstream.rs`): a native stream or a `stream.from` stream. 2 `StreamArg::take()`: refuses with `ResourceBusy` unless the stream is idle (no pending read, no sink, empty outbox, no side ended); on success the old core is consumed. 3 create a new stream core of kind TLS in state `Handshake::Pending { under, config, servername }`, rooted on the same loop. | `servername` empty or not a valid DNS name or IP literal: `InvalidInput`. Nothing is sent. Reads and writes on the new handle: `NotConnected`. Disposing it disposes `under`. |
| `server(config, under)` | sync | The same with a server config. | |
| `handshake(s)` | async | 1 state must be `Pending` (`InvalidInput` if already done or running). 2 run `TlsStream::connect(&client, transport, &servername)` or `accept` (the existing `handshake` helper in `tls.rs`). 3 on success `Socket::over_tls(stream, under)` becomes the core's kind, state `Done`. 4 resolve the `TlsInfo` record (`info`, `tls.rs`). | On failure the core is failed (every later call reports the same failure) and `under` is closed. Kinds: `CertificateRejected` (+reason), `TlsAlert` (+alert), `NoApplicationProtocol`, `ProtocolError`, `UnexpectedEof`, the transport's own, `Canceled`. The operation is in the handle's `ops`, so `cancel` and dispose abort it. |
| `info(s)` | sync | The `info` function of `tls.rs`: a new frozen `{ alpn, version, servername, resumed, peer }`; `peer` is a frozen array of fresh `Uint8Array`s. | `NotConnected` before the handshake; `TypeError` for a stream that is not TLS. `version` is a `TlsVersion` string. |

Stream behaviour of the TLS kind (in `Socket`, `net.rs`, unchanged): `fill` is `TlsStream::read`; a cut without
`close_notify` is `UnexpectedEof`; `try_write` returns 0; `finish_write` sends `close_notify` then ends the
transport's write side. Backpressure is rustls' buffers plus the stream's window.

## `api.quic`

Starts from the branch `worktree-agent-a8e8feac5f9855c35` (commit `bf64566`): `origine_quic` (sans-io
`Connection`, `Endpoint`, and `driver::Handle` with `listen`, `connect`, `accept_connected`, `accept`, `event`,
`with`, `peek`, `remove`, `stop`, and `driver::run(handle, transport)`), `origine_api/src/quic.rs` (pull-mode
natives), and the QUIC TLS configs (`TlsClient::quic`, `TlsServer::quic`). Rebase it onto the stage-2 tables
first; `src/js/glue/quic.js` is not carried over.

Cores:

- `EndpointCore { io, handle: driver::Handle, sockets: Vec<SocketAddr>, accepting: Cell<bool>, read: ReadSide, hub }`
- `ConnCore { endpoint, id: u64, state, streams: HashMap<i64, Rc<Conn>>, incoming: VecDeque<i64>, datagrams: VecDeque<Vec<u8>>, read: ReadSide, hub, ended: Option<CloseInfo> }`
- One task per connection loops `handle.event(id)` and routes each `Event` (table below). It is a pump: excluded
  from work.

| `origine_quic::Event` | Routed to |
| --- | --- |
| `Connected` | resolves `handshake` |
| `StreamOpened(id)` | make a stream core of kind QUIC for `id`, push to `incoming` (or the `stream` sink) |
| `Readable(id)` | wake that stream's pump |
| `Acked(id)` | wake that stream's writers (`writable`) |
| `Reset { stream, code }` | fail the stream's read side: `StreamReset { Quic, code }` |
| `StopSending { stream, code }` | fail the stream's write side: `StreamStopped { Quic, code }` |
| `StreamClosed(id)` | forget the stream in the map once its core has reported its end |
| `StreamsAvailable` | wake waiters of `open` |
| `Datagram(bytes)` | push to `datagrams` (or the `datagram` sink); drop the oldest beyond 64 queued |
| `Closed(reason)` | set `ended`, fail every stream, resolve `ended()`, deliver `closed`, end the task |

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `clientConfig(options)` | sync | `TlsClient::quic(ClientOptions)` (branch). | `alpn` empty: `TypeError`. No `versions` key (TLS 1.3 only). |
| `serverConfig(options)` | sync | `TlsServer::quic`. | |
| `endpoint(loop)` | sync | `driver::new(Endpoint::client())`; no task until a socket is attached. | |
| `attach(ep, socket)` | sync | 1 take the UDP core's socket: it must be unconnected and idle (`ResourceBusy` otherwise); consume the handle. 2 add it to the endpoint's `Datagrams` transport (the branch's multi-socket transport in `quic.rs`). 3 on the first attach spawn `driver::run(handle, transport)` on the loop (a pump). 4 return the socket's local `Addr`. | A connected UDP socket: `InvalidInput`. |
| `serve(ep, config, limits)` | sync | `handle.listen(tls, limits)`; false (already serving): `ResourceBusy`. | `limits` → `origine_quic::Limits { bidi, uni, stream_window, connection_window, idle, datagrams }`; `limits.send` is kept in the endpoint for its streams. |
| `accept(ep)` | async | `handle.accept_connected()`; wrap the id as a `ConnCore`, start its event task, resolve the handle. | `Canceled`. `None` (stopped): `Canceled`. |
| `subscribeEndpoint` / `unsubscribeEndpoint` | event | A task that loops `accept_connected` and delivers `connection`. | Sink `{ connection, error }`. |
| `connect(ep, config, options)` | sync | `net::allowed(…, Use::Connect)` on `options.to`; `via` must be one of `sockets` (`InvalidInput`); `handle.connect(...)` → id; make the `ConnCore`, start its task. | Decided: nothing is sent before `handshake`. The driver would start the handshake as soon as it has the connection, so `connect` keeps the `Connection` in the core and registers it with the driver only when `handshake` is called. `PermissionDenied` (subject = the address) for a destination outside the ceiling. |
| `handshake(conn)` | async | Register with the driver, wait for `Connected` or `Closed`. Resolve `info`. | `Closed` first: reject with the mapped failure (`TimedOut` for handshake timeout, `TlsAlert`, `CertificateRejected`, `NoApplicationProtocol`). |
| `info(conn)` | sync | `handle.peek(id, \|c\| (c.alpn(), c.peer_certificates()))` → frozen `{ alpn, peer, resumed }`. | `NotConnected` before the handshake. |
| `open(conn, direction)` | async | Loop: `handle.with(id, \|c\| c.open(bidi))`; on the stream-limit error wait for `StreamsAvailable` and retry. Make the stream core. | A uni stream we opened: its read side reports end at once. |
| `acceptStream(conn)` | async | Pop `incoming` or wait. | Read side rules as everywhere. |
| `subscribe(conn, sink)` / `unsubscribe` | event | Sink `{ stream, datagram, closed }`. Queued streams and datagrams are delivered first. | |
| stream `fill` | (kind) | Wait for `Readable`, then `c.read(id, buf)` → `(n, fin)`. | Credit: `origine_quic` extends the stream's window when bytes are **read**; move that to lease disposal by reading into the slab and calling the connection's consume only from `Credit` (verify how `Connection::read` returns credit; if it is implicit, add an explicit `consume(id, n)` beside it, as `origine_h2::Session::consume`). |
| stream `try_write` / `send` | (kind) | `try_write`: if `c.queued(id) < limits.send`, `c.write(id, bytes.to_vec())` and return the length, else 0. | `finish_write`: `c.finish(id)`. |
| `streamId(s)` | sync | The id as a `BigInt`. | `TypeError` for a non-QUIC stream. |
| `direction(s)` | sync | From the id's low bits (RFC 9000 section 2.1): bit 1 set is unidirectional. | |
| `reset(s, code)` | sync | `c.reset(id, code)`. `code`: integer 0..=2^62-1. | |
| `stop(s, code)` | sync | `c.stop(id, code)`. | |
| `datagramLimit(conn)` | sync | `c.max_datagram()`. | |
| `sendDatagram(conn, bytes)` | sync | Longer than the limit: `MessageTooLong`; limit 0: `Unsupported`; else `c.send_datagram(vec)` and return the length. | |
| `recvDatagram(conn)` | async | Pop `datagrams` or wait; a lease with no credit. | |
| `paths(conn)` | sync | One entry from `c.local()` / `c.remote()`, `active: true`, `rtt` from the connection's stats when it has a sample. | Migration (`paths.open` / `use`) is not in this surface. |
| `end(conn, code, reason)` | async | `c.close(code, reason.as_bytes())`; resolves when the close packet was handed to the transport (the driver's next send). | Does not dispose. |
| `ended(conn)` | async (not an operation) | A stored promise resolved with the frozen `QuicCloseInfo` on `Closed`. | Never rejects; does not count as work. |
| dispose (endpoint) | async | `handle.close_all(0, b"")`, `handle.stop()`, close the sockets. | Disposes its connections' cores. |
| dispose (connection) | async | If not ended, `c.close(QuicError.NO_ERROR, "")`; `handle.remove(id)`; end the task. | |

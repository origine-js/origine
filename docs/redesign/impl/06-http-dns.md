# `h2`, `h3`, `http`, `dns`

## `api.h2` (Rust, `rust/crates/ext/h2/`)

Starts from `h2.rs`, which already has every operation as a method of `PullH2Session` / `EventH2Session` over
`H2Core` and `origine_h2::FrameConn` (`frame_driver.rs`: `with`, `try_next`, `next`, `data`, `close`). The work
is mechanical: methods become table functions taking the session, the three classes become one `Session` kind,
`HeaderList` is replaced by `Fields` arrays, and names of frames and settings become registry numbers.

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `client(under, options)` | sync | `h2_client` → `session(...)` (`h2.rs`): `take()` consumes `under` and returns `Prefixed` (conventions 11), which is what nghttp2 reads first; the session takes `under`'s owner slot; `frame_connect` builds the `FrameConn`, `H2Core::start` spawns the driver. Options: all five keys required (`settings`, `window`, `batch`, `extensions`, `validate`). | `settings` is a record keyed by `H2Setting` **numbers**; all eight ids required (`SettingsArg` today uses names: rekey it). `validate: true` is today's `frames: 'parsed'`. `padding` is gone from the options (it is per call in `H2Flags`). `window` < 65535: `TypeError`. |
| `server(under, options)` | sync | `h2_server`. | |
| `next(session)` | async | `PullH2Session::next`: `FrameConn::next()`; convert with `JsFrame::into_js` rewritten: `type` is the frame type number; `headers` becomes `fields` (a frozen array of frozen pairs); DATA carries `data` (a lease without credit, made as `lease()` does today but natively). A stream's end becomes a call of the sink's `closed` in event mode and, in pull mode, a record `{ type: H2FrameType.RST_STREAM, streamId, code }` only for a reset; a clean end is visible as `endStream`. | Resolves `undefined` when the session is over; rejects once with the session's failure. Frames nghttp2 refused (`invalid` today) are not delivered: they are answered by nghttp2 as the RFC says; count them in a debug counter only. |
| `subscribe` / `unsubscribe` | event | The `EventH2Session::register` path with one sink `{ frame, closed, error }` instead of one handler per frame type. | Hubs live in the extension's slot (`h2_hubs` today in `HostState`). |
| `headers(session, streamId, fields, flags)` | sync | `submit_headers` (`h2.rs`). `fields` → `FieldList`. `flags`: `{ endStream, padding }` both required. Returns the stream id (a new one for `streamId === 0` on a client). | `InvalidInput` naming the offending field. `BadHandle` once disposed. |
| `data(session, streamId, bytes, flags)` | async | `submit_data` → `FrameConn::data`. | Resolves when packed into frames; rejects `StreamReset { H2, code }` or the session's failure. |
| `rst(session, streamId, code)` | sync | `submit_rst`. | |
| `settings(session, entries)` | sync | `submit_settings` with ids as numbers; an empty record sends an empty SETTINGS. `ack` is not exposed: nghttp2 acknowledges SETTINGS itself, as the RFC requires. PINGs are **not** answered automatically: create the session with `nghttp2_option_set_no_auto_ping_ack(option, 1)` (verify `origine_h2::FrameSession` sets it; add it if not). | Decided (research H4). Drop any "ack SETTINGS by hand" line from `examples/h2-frames.ts`; keep the PING ack. |
| `ping(session, opaque, ack)` | sync | `submit_ping`; `opaque` exactly 8 bytes (`TypeError` otherwise). | |
| `goaway(session, lastStreamId, code, debug)` | sync | `submit_goaway`. | |
| `windowUpdate(session, streamId, increment)` | sync | `submit_window_update`; `increment` 1..=2^31-1. | |
| `consume(session, streamId, bytes)` | sync | `consume`. | The only way received DATA is acknowledged at this level. |
| `priority(session, streamId, value)` | sync | `submit_priority` (PRIORITY_UPDATE). | `InvalidInput` until the peer set `NO_RFC7540_PRIORITIES`. |
| `push(session, streamId, fields)` | sync | `submit_push`. | |
| `extension(session, frameType, flags, streamId, payload)` | sync | `submit_extension`. | |
| `localSettings` / `remoteSettings` | sync | `settings_value`, keyed by number. | |
| `windows(session, streamId)` | sync | `windows`. | |
| dispose | async | `H2Core::close`; no GOAWAY is sent. | Disposes the consumed transport. |

Dropped from the surface: `submitAltsvc`, `submitOrigin` as functions (use `extension` with `H2FrameType.ALTSVC`
/ `ORIGIN`; receiving them still yields typed frames), `streamState`, `nextStreamId`.

## `api.h3` (Rust, `rust/crates/ext/h3/`)

Nothing exists yet beyond the Zig build of nghttp3 in the QUIC branch (`lib/nghttp3`). Build it as
`origine_h2` is built over nghttp2.

| Item | Way | Method | Notes |
| --- | --- | --- | --- |
| crate `origine_h3` | new | Mirror `origine_h2`: `sys.rs` (bindgen output, committed), `session.rs` (sans-io `Session` owning the `nghttp3_conn`), `event.rs`. The session is driven by QUIC stream bytes: `recv(stream, bytes, fin) -> consumed`, `poll_send() -> Option<(stream, Vec<slices>, fin)>` then `sent(stream, n)`, `acked(stream, n)`. | Function names in nghttp3: read with `nghttp3_conn_read_stream`, write with `nghttp3_conn_writev_stream` + `nghttp3_conn_add_write_offset`, acknowledge with `nghttp3_conn_add_ack_offset`, set up with `nghttp3_conn_bind_control_stream` and `nghttp3_conn_bind_qpack_streams`. **Verify each against the vendored `nghttp3.h`** before use. |
| callbacks → events | data | `recv_header` (collect into the current block), `end_headers` → `Headers { stream, fields, fin }`, `recv_data` → `Data { stream, bytes }`, `end_stream` → `End`, `reset_stream` / `stop_sending` → `Reset { stream, code }`, `shutdown` (GOAWAY) → `Goaway { id }`, `deferred_consume` / `recv_data` → give credit back to the QUIC stream only when the `Data` lease is disposed. | Header blocks are bounded by `options.headers`: beyond it reset the stream with `H3_EXCESSIVE_LOAD`. |
| `client(conn, options, sink)` / `server` | event | 1 the connection must be handshaken with ALPN `h3` (`InvalidInput` otherwise) and must never have had an h3 session (`InvalidInput`: HTTP/3's control and QPACK streams cannot be opened twice). 2 take the connection's **stream read side** (`ResourceBusy` if it is not `Idle`); while the session lives, `quic.acceptStream`, `quic.subscribe` and `quic.open` on the connection are `ResourceBusy`. 3 open the three unidirectional streams (control, QPACK encoder, QPACK decoder) and bind them. 4 run a task that feeds stream bytes to the session and writes what it produces. 5 the session is a **child of the connection** (conventions 5). | Decided (research §0.6): the session is owned by the connection, not a consumer of it, so `quic.info`, `paths`, `end` and datagrams keep working. Disposing the connection disposes the session first. Sink: `{ headers, data, end, reset, goaway, error }`, all required. Event mode only. Stream ids are `number` (research Q2); update `H3Sink` and `H3Vt` in `types/api.d.ts`. `options.window` (new, required): per request stream receive credit, given back through `Credit::on_return` → the QUIC connection's `consume(stream, n)` (the stage-4 prerequisite in 05). nghttp3 itself does not extend QUIC credit: the body bytes it reports through `recv_data`, plus the framing bytes it reports through `deferred_consume`, are consumed at the QUIC layer by the session (framing at once, body at lease dispose). |
| `request(session, fields, endStream)` | async | Open a bidi QUIC stream (waits for stream credit), `nghttp3_conn_submit_request`; resolve the stream id as a `number`. | |
| `respond(session, streamId, fields, endStream)` | sync | `nghttp3_conn_submit_response`. | |
| `write(session, streamId, bytes)` | sync | Append to the stream's body queue if under the QUIC `limits.send`; return the length or 0. The session's data-provider callback reads from the queue. | |
| `writable(session, streamId)` | async | Resolves on `Acked` when the queue has room. | |
| `finish(session, streamId, fields)` | sync | Empty `fields`: mark the queue ended. Otherwise `nghttp3_conn_submit_trailers`. | |
| `reset(session, streamId, code)` | sync | Reset and stop the QUIC stream with `code` (an `H3Error`). | |
| `goaway(session)` | sync | `nghttp3_conn_shutdown`. | |
| dispose | async | Reset the request streams still open (`H3_REQUEST_CANCELLED`), free the session, end its task, give the connection's stream read side back. | The connection is then good for `end` and datagrams only: say so in the doc comment of `h3.client`. |

## `api.http` (Rust, `rust/crates/ext/http/`)

Rewritten in stage 5. The behaviour to keep is today's JS client and server (`src/js/glue/http.js`,
`src/js/glue/http/client.js`: pool rules, redirect rules, slot accounting): port those rules, then delete the
files. The engine below the messages already exists: `origine_h2::driver` (`connect(role, limits, transport)`,
`Connection::{ready, accept, open, ping, close, peer_streams, going_away}`, `Exchange::{next, consume, respond,
send, finish, queued, reset}`).

### Structure

| Item | Method | Notes |
| --- | --- | --- |
| `trait HttpProtocol` | The `http::PROTOCOL` slot. `fn version() -> HttpVersion`, `fn alpn() -> Option<&'static str>`, `async fn client(transport) -> Box<dyn HttpConn>`, `async fn server(transport) -> Box<dyn HttpConn>`; `trait HttpConn { fn open(head, fields, body) -> Box<dyn HttpStream>; async fn accept() -> Option<Box<dyn HttpStream>>; fn capacity() -> u32; fn going_away() -> bool; fn close() }`; `trait HttpStream { async fn next() -> StreamEvent; fn consume(n); fn respond(status, fields, body); async fn send(Vec<u8>); fn finish(trailers); fn reset(code) }`. | The `h2` extension provides it by wrapping `origine_h2::driver::{Connection, Exchange}` one to one. `h3` wraps `origine_h3`. `http1` (optional, not built by default) provides its own. With no provider enabled the build fails: `http needs one of h2, h3, http1`. |
| URL parsing | `fn parse(url) -> Result<Target { scheme, host, port, path_and_query }, Failure>`: `http` / `https` only, no userinfo, no fragment; host is a DNS name or an IP literal (IPv6 in brackets); default ports from the registry constants. | Anything else: `InvalidInput`, subject = the URL. There is still no `URL` class. |
| pool | `HashMap<Key { scheme, host, port }, Vec<Entry { conn, streams, idle_since }>>` per client. Rules of `ClientPool` today: reuse a connection with `streams < capacity()` and not going away; else dial if `per_origin` and `limit` allow (one dial per key at a time, others wait on it); at `limit` close the longest-idle connection of any key; else wait in a queue bounded by `pool.queue` (`WouldBlock` beyond). An idle timer per entry closes it after `pool.idle` ms. | The key no longer includes a TLS config object: a client has one TLS configuration. |
| dial | 1 resolve: IP literal as is; a name through `resolver` (`origine_dns` lookup, `Family::Any`), no resolver: `InvalidInput`. 2 for each address in order: ceiling check (`net::allowed`), TCP connect. 3 `https`: TLS with ALPN = the `alpn()` of every enabled TCP protocol listed in `versions`, in that order; pick the provider by the negotiated ALPN; none: `NoApplicationProtocol`. `http`: the first cleartext-capable version in `versions` (h2c prior knowledge for `H2`). 4 the whole dial is bounded by `connectTimeout` (`TimedOut`). | H3: if `versions` has `H3`, the origin is in the client's `Alt-Svc` table (filled from response fields, honouring `ma`), and `quic` is set, dial QUIC to the advertised port instead. On failure remove the entry, then: with `quic.fallback: true` dial the TCP path once; with `false` reject `head` with the QUIC failure (decided, research P4: no hidden retry). |
| body stream | A **push** stream core (conventions 11), a **child of its exchange** (conventions 5): the request task pushes `Data` chunks as `Chunk::Owned`; `Credit::on_return(n)` calls `HttpStream::consume(n)`; `End` ends it; trailers are stored for `trailers()`. Writes: `send(vec)` with the stream's `limits.send`; `shutdown(Write)` is `finish(trailers)`. | `limits.window` = `HttpLimits.window`. This is where "the lease is the flow control" is implemented. |
| redirects | The table of `fetch` today: 301 and 302 turn POST into GET; 303 turns everything but GET and HEAD into GET (body and content fields dropped); 307 and 308 keep method and body; a streamed body cannot be resent (`Unsupported` on 307/308); `https` to `http` is `PermissionDenied`; more than `redirect.limit`: `QuotaExceeded`; a missing or unusable `Location`: `ProtocolError { H2 or the version, 0 }`; on a change of origin drop the fields named in `redirect.strip`. The redirect response's body is reset, not drained. | Every hop goes through "dial", so the ceiling applies to each. |

### Functions

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `client(loop, options)` | sync | Validate every key (all required; `tls`, `quic`, `resolver` may be `undefined`). Build the TLS client config once from `tls` (`roots`, `identity?`, `sessions?`, and `versions`, required, research P5) with the ALPN list derived from `versions`. **Consume** `quic.endpoint` (conventions 5: the client owns its QUIC connections; `ResourceBusy` if the endpoint is serving or has an acceptor). **Use** `resolver` (conventions 5 "Used"). | A version whose extension is absent: `Unsupported`, subject = the version. `H3` listed without `quic`: `TypeError`. `quic.fallback` (boolean) required when `quic` is set. A disposed resolver: dials reject `BadHandle`, subject `'resolver'`. Update `HttpClientOptions` in `types/api.d.ts`: `tls.versions`, `quic.fallback`, and the doc comments "consumed" / "used". |
| `fetch(client, request)` | sync | 1 validate `method` (a token), `url` (parse), `fields`, `body`. 2 create an `Exchange` core in state `Sending`, rooted. 3 spawn the request task (an operation owned by the exchange): acquire a connection, `open`, send the body (bytes: one `send` then `finish`; `Body.Stream`: wait for the program's writes), follow redirects, store the final head. 4 return the handle at once. | Invalid input throws synchronously as `InvalidInput` / `TypeError`, and so does a full wait queue (`WouldBlock`, research P2: it is known at the call); everything later surfaces from `head`. A 307/308 on a `Body.Stream` request rejects `head` with `Unsupported`: say so in the doc comment of `HttpRequest.body`. The pseudo fields are built from the parsed URL: `:method`, `:scheme`, `:authority`, `:path`. Connection-specific fields in `fields`: `InvalidInput`. |
| `head(x)` | async | Wait for the task's final head; resolve frozen `{ status, fields, version, url, redirects }`. 1xx responses are skipped. | Rejects with the task's failure. Calling it twice returns the same value. On a server exchange: `InvalidInput`. |
| `body(x)` | sync | Return the exchange's body stream handle (made at `fetch` / on accept), the same object each call. | For a client without `Body.Stream`, its write side is already ended (`BrokenPipe`). |
| `trailers(x)` | async | Resolves once the read side reached its end: the stored trailers or `undefined`. | Not an operation that keeps anything alive: it waits on the body. |
| `stat(client)` | sync | `{ connections, idle, waiting }`. | |
| `server(loop, options)` | sync | Consume each listener (`ResourceBusy` if it has a reader) and the QUIC endpoint. Spawn one accept task per listener: accept, optional TLS accept with the ALPN of the enabled TCP versions, pick the provider (cleartext: prior-knowledge h2c, or `http1` when enabled and the preface is not h2's), `server(transport)`, then loop `conn.accept()` pushing exchanges to the server's queue. | Connections that fail the handshake are dropped and counted; they are not errors of the server. Requests nobody takes wait in the queue up to `limits.streams` per connection; beyond that the protocol's own refusal applies (`REFUSED_STREAM`). |
| `accept(server)` | async | Pop the queue or wait. | Read side rules; `Canceled`. |
| `subscribe(server, sink)` / `unsubscribe` | event | Sink `{ request, error }`. | |
| `request(x)` | sync | The frozen request head: `method`, `scheme`, `authority`, `path` from the pseudo fields, `fields` without them, `version`, `peer`. | On a client exchange: `InvalidInput`. |
| `respond(x, status, fields)` | sync | `HttpStream::respond(status, fields, Body::Stream)`. | `status` integer 100..=599. Twice: `InvalidInput` (informational 1xx may precede one final response). |
| `sendTrailers(x, fields)` | sync | Store; sent by `finish` when the body's write side is shut down. | After the body ended: `BrokenPipe`. |
| `drain(server)` | async | Stop accepting, send GOAWAY on every connection, resolve when their streams finished. | |
| dispose (exchange) | async | Dispose the body stream first (its child). | This is how a request is cancelled. |
| dispose (body stream) | async | If the HTTP stream is not finished both ways, reset it: `NO_ERROR` when our side already finished (a server that sent its whole response, RFC 9113 §8.1), otherwise the version's cancel code (`H2Error.CANCEL`, `H3Error.H3_REQUEST_CANCELLED`). `head` and `trailers` then reject `Canceled`. The exchange stays allocated. | |
| pool slot | rule | Given back the moment the HTTP stream is over (finished both ways, or reset), whichever handle caused it; never held by a husk. | T: drain a response body, keep the exchange undisposed, the next `fetch` to the same origin reuses the connection (`stat(client).connections === 1`). |
| dispose (client / server) | async | Close every connection now; reject waiting requests `Canceled`. | |

## `api.dns` (Rust, `rust/crates/ext/dns/`)

Starts from `dns.rs` (`dns_resolver`, `dns_lookup`, `NetExchange`: UDP, TCP, DoT and DoH transports) over
`origine_dns` (`Resolver::lookup`, `Config`, `Server`, `Transport`, `parse_resolv_conf`, `hosts.rs`).

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `system()` | sync, reads files | `origine_dns::parse_resolv_conf` on `/etc/resolv.conf` and the hosts parser on `/etc/hosts` (what `DnsServer.system()` makes the resolver do today), returned as frozen `{ servers, hosts, search }` where each server is a plain `DnsServer` record (`transport: 'udp'`). | Missing files: empty lists, not an error. This is an authority (it reads the machine's configuration): it is in `api`, not std. It blocks (two small files): add it to the "never block" exceptions of conventions 4. On macOS this is the resolv.conf view only, not the scoped resolvers of configd: say so in its doc comment (decided, research D2). |
| `resolver(loop, options)` | sync | `dns_resolver` with the options decoded from plain records: `servers` (each `{ transport, addrs, name }`), `hosts`, `search`, `roots`, `dnssec`, `timeout`, `tries`, `cache` (`undefined` or all its numbers). Check every server address against the ceiling here and before each query (as today). | `Dnssec.Validate`: `Unsupported`. A `Tls` / `Https` / `Quic` server without `roots`: `TypeError`; with the transport's extension absent: `Unsupported`. Empty `servers`: `TypeError`. |
| `lookup(resolver, name, family)` | async | `dns_lookup`; resolve a frozen array of `Addr` records with `port: 0`. | `NotFound` (subject = name), `TimedOut`, `ServerFailure` (+rcode), `InvalidInput` (not an ASCII name). |
| `query(resolver, name, type)` | async | New in `origine_dns`: `Resolver::query(name, rtype) -> Vec<Record { name, rtype, ttl, rdata }>`, sharing `lookup`'s server rotation, timeout and question check, without the address cache. Resolve frozen records with `data` = the RDATA bytes. | A and AAAA go through the same path; the cache is consulted only by `lookup`. |
| dispose | async | Standard teardown: lookups in flight reject `Canceled` (today they are left to finish; decided: one dispose rule for every handle), their sockets are closed, the cache is dropped. | |

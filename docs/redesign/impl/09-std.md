# `origine:@std/*` (JS)

Each module is one file `std/<name>.js` in the extension that owns it ([../std.md](../std.md) has the map).
Declarations: [../types/std/](../types/std). `errors`, `abi` and `iana` are in [02-core.md](02-core.md).

## Rules for every std file

| Topic | Decided |
| --- | --- |
| Language | Plain ES modules, no TypeScript, no build step. JSDoc types referencing the `.d.ts`. |
| Imports | Only other `origine:@std/*` modules. Never `import.meta.native` except in `text`, `data`, `net` (address parsing) and `graph` (descriptor brand), whose natives are pure. |
| State | Private `#fields`. No module-level mutable state (a module is evaluated in the init snapshot). |
| Construction | A class a program must not construct has a module-private token: `constructor(token, …) { if (token !== TOKEN) throw new TypeError(ILLEGAL_CONSTRUCTOR); }`; static factories pass it. |
| Freezing | `Object.freeze` the class and its prototype at module end (as `glue/util.js` `freezeMethods` does today). Instances are not frozen (they have private state only). |
| The vtable | A wrapper keeps the tables it uses in private fields at construction (`this.#stream = loop.api.io.stream`), then calls them with its handle. No wrapper caches a result that the native can change. |
| Errors | A wrapper throws what the native threw. It creates an error only where the rows say (`deadline`, `readExact`, `Fs` helpers), with `OrigineError.of(kind, OP_NAME)` where `OP_NAME` is a module-level constant such as `const OP_READ_EXACT = 'stream.readExact'`. |
| Constants | Every literal that is not 0, 1 or an empty value is a named module-level `const` (rule 6). |
| Dispose | A wrapper's `[Symbol.asyncDispose]` / `[Symbol.dispose]` calls the handle's. There is no `close()`. |
| Tests | Two layers. **Unit**: every module is tested against a **fake `api`** (below), with no host and no socket, so a std task needs no native work to be done first. **Integration**: the redesign's `examples/*.ts` run on the real host once the natives of their stage exist. |
| Fake `api` | `src/tests/std/fake_api.js` (task S0 in [README.md](README.md)): a frozen object of `Api`'s shape built with `origine:@std/api`'s `override`. An in-memory loop (`run`, `stat`, refs); streams as two byte queues with a `window`; leases as `Uint8Array`s whose dispose is counted; a `calls` log of every table call. A test asserts on results **and** on the call log (for example: `writeAll` loops `write` and awaits `writable`; no lease is left undisposed: `stat().leases === 0`). |
| Snapshot safety | One test evaluates every std module with no `api` anywhere and asserts nothing throws and no module-level `let` exists (grep in the test: `rg "^let " src/js/std` must find nothing). |

## `loop`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `Loop.create(api, options?)` | sync | `handle = api.io.loop.create(options)`; store `api`, `handle`; `backend = api.io.loop.backend(handle)` read once. | `api` must be an object with a `loop` table: `TypeError` otherwise. |
| `loop.run()` | async | `api.io.loop.run(handle)`. | |
| `loop.stat()` | sync | `api.io.loop.stat(handle)`. | |
| `loop[Symbol.asyncDispose]()` | async | `handle[Symbol.asyncDispose]()`. | |
| `Resource` | base | Fields `#loop`, `#handle`. `disposed`: `api.io.handle.disposed(handle)`. `ref()` / `unref()`: call the table, return `this`. `cancel()`: `api.io.handle.cancel(handle)`. `[Symbol.asyncDispose]()`: the handle's. | Subclasses call `super(TOKEN, loop, handle)`. |
| `Subscription` | class | Made by each wrapper's `subscribe` with three closures: `pause`, `resume`, `stop`. `paused` is tracked in a private field. `[Symbol.dispose]()` calls `stop` once (the table's `unsubscribe`). | For producers with no native pause (listeners, ports, servers, endpoints, connections) `pause` is `unsubscribe` and `resume` is `subscribe` again with the same sink: nothing queued is lost, by the vtable's rule. |
| `Timer.create(loop)` | sync | `api.io.timer.create`. | |
| `timer.wait` / `waitUntil` / `disarm` | | The table functions. | |
| `timer.arm(fire, ms, every)` | event | `api.io.timer.arm(handle, { fire }, ms, every)`. | |
| `sleep(loop, ms)` | async | `await using timer = Timer.create(loop); await timer.wait(ms);` | |
| `deadline(resource, ms, operation)` | async | `await using timer = Timer.create(resource.loop)`; `timer.arm(() => { fired = true; resource.cancel(); }, ms, 0)`; `try { return await operation } catch (e) { if (fired && OrigineError.is(e, ErrorKind.Canceled)) throw OrigineError.of(ErrorKind.TimedOut, OP_DEADLINE); throw e } finally { timer.disarm() }`. | The cancellation is the resource's own `cancel`, so every pending operation of that resource is cancelled, not only `operation`: say so in the doc comment. The timer is created and disposed per call (`await using`), so a timeout never leaks a `Timer` handle: T on the fake api, `stat().handles` is the same before and after 1000 `deadline` calls. |

## `stream`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `Stream` | class | Extends `Resource`. Constructed by other modules with the token (`TcpStream`, `TlsStream`, …) and by `Stream.from(loop, handle)` for a raw handle (static, public). | |
| `stream.reader()` | sync | Throw `ResourceBusy` (via `OrigineError.of`) if `api.io.stream.readState(handle) !== ReadState.Idle` or a `Reader` of this stream is live; return a new `Reader`. | A `Reader` takes nothing natively until its first read; the wrapper's own flag is what makes "one reader" hold. |
| `reader.read(max)` | async | `api.io.stream.read(handle, max)`. | |
| `reader.readInto(buffer)` | async | `api.io.stream.readInto`. | |
| `reader.readExact(buffer)` | async | Loop `readInto(buffer.subarray(filled))` until full; a 0 count before full: throw `UnexpectedEof`. | |
| `reader.readToEnd(limit)` | async | Collect leases with `read(chunk)`; copy each into a growing `Uint8Array` (double the capacity, start at `limits.chunk`), dispose each lease right after copying; total above `limit`: throw `FileTooLarge`. Return the exact-size array. | |
| `reader[Symbol.asyncIterator]()` | | An async generator: `for (;;) { const lease = await this.read(chunk); if (lease === undefined) return; yield lease; }`. | The consumer disposes each lease (`for await (using chunk of reader)`); the generator does not. An early `break` runs the generator's `return`: in a `finally`, cancel a read of this reader that is still pending. T: `break` after the first chunk, then `api.io.stream.readState(handle) === ReadState.Idle`. |
| `reader[Symbol.dispose]()` | sync | `api.io.handle.cancel(handle)` if a read of this reader is pending; clear the stream's reader flag. | |
| `stream.subscribe(handlers)` | event | `api.io.stream.subscribe(handle, handlers)`; return a `Subscription` whose `pause` / `resume` are the table's and whose `stop` is `unsubscribe`. | The handlers object is passed through unchanged. |
| `stream.write(bytes)` | sync | `api.io.stream.write`. | |
| `stream.writeAll(bytes)` | async | `let view = bytes as Uint8Array view; for (;;) { const n = write(view); if (n === view.length) return; view = view.subarray(n); await api.io.stream.writable(handle); }`. | Resolves when accepted, not flushed. |
| `stream.flush()` / `shutdown(how)` | async | The table functions. | |
| `stream.queued` / `limits` / `setLimits` | | The table functions (getters call them each time). | |

## `net`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `IpAddr`, `SocketAddr` | classes | Keep `src/js/glue/addr.js` / `std/net.js` as they are, with two changes: `SocketAddr` exposes own-enumerable `octets` (a copy of the IP's bytes), `port`, `scope` so an instance **is** an `Addr` record for the natives; add `IpAddr.loopback(family)` and `IpAddr.unspecified(family)`. Parsing stays the pure natives `parseIp` / `parseSocket` (`src/api/addr.zig`). | `octets` on `SocketAddr` is a fresh copy per instance, made at construction, never shared with the `IpAddr`. |
| `toSocketAddr(record)` | internal | `SocketAddr.new(IpAddr.fromOctets(record.octets), record.port, record.scope)`: used wherever a native returns an `Addr`. | |
| `TcpStream.connect(loop, remote, options?)` | async | `const s = tcp.socket(loop.handle); try { if (options.local) tcp.bind(s, options.local); if (options.nodelay !== undefined) tcp.configure(s, { nodelay }); const stream = new TcpStream(TOKEN, loop, s); await (options.timeout === undefined ? tcp.connect(s, remote) : deadline(stream, options.timeout, tcp.connect(s, remote))); return stream; } catch (e) { await s[Symbol.asyncDispose](); throw e; }`. | `local` / `peer` getters call `tcp.local` / `tcp.peer` and convert. |
| `TcpListener.bind(loop, local, { backlog })` | sync | `tcp.listen`. | |
| `listener.accept()` | async | `new TcpStream(TOKEN, loop, await tcp.accept(handle))`. | |
| `listener.subscribe(handlers)` | event | `tcp.subscribe(handle, { connection: h => handlers.connection(new TcpStream(TOKEN, loop, h)), error: handlers.error })`. | |
| `listener[Symbol.asyncIterator]()` | | `for (;;) { try { yield await this.accept(); } catch (e) { if (OrigineError.is(e, ErrorKind.Canceled) \|\| OrigineError.is(e, ErrorKind.BadHandle)) return; throw e; } }`. | Ends when the listener is disposed or cancelled. |
| `UdpSocket` | class | One method per table function; `recv` returns the native record with `from` converted; `subscribe` wraps `datagram` to hand the event through unchanged. | |

## `tls`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `TlsConnector.create(api, options)` | sync | `config = api.net.tls.clientConfig(options)`; keep `api`. | |
| `connector.connect(under, servername, options?)` | async | `const h = api.net.tls.client(config, under.handle, servername); const stream = new TlsStream(TOKEN, under.loop, h); try { stream.#info = await (timeout ? deadline(stream, timeout, api.net.tls.handshake(h)) : api.net.tls.handshake(h)); return stream; } catch (e) { await h[Symbol.asyncDispose](); throw e; }`. | `under` is consumed by the native: mark the wrapper so its later calls fail fast with `BadHandle` from the native (no extra state needed). |
| `TlsAcceptor` | class | The same with `serverConfig` and `server`. | |
| `tlsStream.info` | getter | The value stored at handshake. | |

## `quic`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `QuicEndpoint.create(loop)` | sync | `api.net.quic.endpoint`. | |
| `endpoint.attach(socket)` | sync | `api.net.quic.attach(handle, socket.handle)`: returns the socket id (a number) to pass as `via`; `endpoint.socketAddr(id)` converts `api.net.quic.socketAddr`. | |
| `endpoint.serve` / `accept` / `subscribe` | | Table functions; connections wrapped as `QuicConnection`. | |
| `endpoint.connect(config, options)` | async | `const c = api.net.quic.connect(handle, config, { to, servername, via, limits }); const conn = new QuicConnection(TOKEN, loop, c); try { conn.#info = await (timeout ? deadline(conn, timeout, api.net.quic.handshake(c)) : api.net.quic.handshake(c)); return conn; } catch (e) { await c[Symbol.asyncDispose](); throw e; }`. | |
| `QuicConnection` | class | `open` / `accept` wrap handles as `QuicStream`; `subscribe({ stream, closed })` for streams and `datagrams()` returning a reader / `subscribeDatagrams({ datagram })` for datagrams, two independent read sides as in the vtable; `ended` is `api.net.quic.ended(handle)` fetched once at construction; `paths` converts addresses. | |
| `QuicStream` | class | Extends `Stream`; `id` and `direction` read once at construction; `reset` / `stop` call the table. | |

## `h2`, `h3`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `H2Session.client(under, options)` / `server` | sync | `new H2Session(TOKEN, loop, api.net.h2.client(under.handle, options))`; `under` is consumed by the native. | |
| `H3Session.client(conn, options)` / `server` | sync | `new H3Session(TOKEN, loop, api.net.h3.client(conn.handle, options))`. | The session is a child of the connection (conventions 5). |
| `session.frames()` / `session.events()` | sync | Takes the session's read side: `if (this.#reading) throw ResourceBusy`, set `#reading`, return `new H2Frames(TOKEN, this)`. The flag is std-private (one JS check, no native call); the native `next` / `subscribe` refuse a second claim on their own (`ResourceBusy`, see 06), so a program that bypasses std is still safe. | There is no `session.next()`: the only pull is the iterator. T: a second `frames()` while the first is neither finished nor disposed throws `ResourceBusy`; after `break` it succeeds. |
| `frames[Symbol.asyncIterator]()` | | An async generator: `try { for (;;) { const item = await h2.next(handle); if (item === undefined) return; yield item; } } finally { release(); }`, where `release` clears `#reading`, marks the `Frames` spent and cancels a `next` still pending (only possible when the `Frames` is disposed from another task or the session is disposed: a `break` happens in the loop body, between two `next` calls, when none is pending). | The generator disposes nothing: not the frame's lease, not the session (rule 4). `break`, `return`, a throw in the loop body and the end of the session all run the `finally`; none of them touches the session, its other streams, a `data` or `headers` promise in flight, or a frame already yielded (that frame is the loop body's). Frames the native has queued stay queued for the next `frames()`; DATA credit stays held until `h2.consume`. A failure of the session throws its `OrigineError`; disposing the session during a pending `next` ends the loop without throwing (`Canceled` / `BadHandle` with `session.disposed`). T: `break` after the first frame, then `frames()` again yields the next frame and no frame is lost. |
| `frames[Symbol.dispose]()` | sync | `release()` as above; idempotent. | For a `Frames` that is never iterated (`using frames = session.frames()`); otherwise the iteration releases it. A spent `Frames` iterates as an empty sequence. |
| operations | | None are wrapped: `h2.headers(session.handle, ...)`, `h2.consume(session.handle, ...)`, `h3.request(session.handle, ...)` are called on the table (`session.loop.api.net.h2`). Event mode is `h2.subscribe(session.handle, sink)`. | A class that mirrored the table would only rename it. |

## `http`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `Headers` | class | An array of `[lowercased name, value]` pairs in a private field. `append` validates the name against the token grammar and the value against CR / LF / NUL (throw `InvalidInput` via `OrigineError.of`). `get` / `getAll` / `has` compare lowercased. `toFields()` returns a frozen copy. | Pseudo fields (names starting with `:`) are refused: at message level they are the head's own properties. |
| `Client.create(loop, options)` | sync | `api.net.http.client(loop.handle, options)`. | |
| `client.fetch(url, init?)` | async | `const x = api.net.http.fetch(handle, { method: init.method ?? Method.Get, url, fields: fieldsOf(init.headers), body: init.body ?? Body.None }); try { const head = await (init.timeout ? deadline(exchangeResource, init.timeout, api.net.http.head(x)) : api.net.http.head(x)); return new Response(TOKEN, loop, x, head); } catch (e) { await x[Symbol.asyncDispose](); throw e; }`. | `fieldsOf` accepts a `Headers` or a `Fields` array. |
| `Response` | class | Extends `Resource` over the exchange. `status`, `version`, `url`, `redirects` from the head; `headers = new Headers(head.fields)`; `body = Stream.from(loop, api.net.http.body(x))` created once. | The body is a child of the exchange: disposing the `Response` disposes it. Disposing only `response.body` before the end resets the request (vtable rule). |
| `response.bytes(limit)` / `text(limit)` | async | `using reader = this.body.reader(); return reader.readToEnd(limit)`; `text` then `tryDecodeUtf8` and throws `InvalidData` on `null`. | |
| `response.trailers()` | async | `api.net.http.trailers(x)` wrapped in `Headers` when defined. | |
| `Server.create` / `accept` / `subscribe` / `drain` | | Table functions; exchanges wrapped as `Exchange`. Async iterator as for `TcpListener`. | |
| `Exchange` | class | `request = api.net.http.request(x)` once; `headers = new Headers(request.fields)`; `body` as in `Response`. | |
| `exchange.respond(status, headers?)` | sync | `api.net.http.respond(x, status, fieldsOf(headers))`. | |
| `exchange.send(status, headers, body)` | async | `respond`, `await this.body.writeAll(body)`, `await this.body.shutdown(Shutdown.Write)`. | Adds no `content-length`: the caller's fields are sent as given. |

## `dns`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `Server.udp / tcp / tls / https / quic` | sync | Build the frozen record `{ transport, addrs, name }`; an `IpAddr` becomes a `SocketAddr` with the transport's port from `Port` (`Dns`, `DnsOverTls`, `Https`; DoQ uses 853). | `https`: validate the URL shape (`https://host[:port][/path]`), `name` = the URL. |
| `presets` | data | The table of `src/js/std/dns/presets.js`, with each preset's four servers prebuilt as frozen records instead of methods. | Keep the test that pins the addresses. |
| `Resolver.create(loop, options)` | sync | `api.net.dns.resolver`. | |
| `resolver.lookup(name, family)` | async | Map the returned records to `IpAddr.fromOctets(record.octets)`. | |
| `resolver.query` | async | The table function. | |

## `fs`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `Fs.sync(api, dir)` | sync | `Fs.over(api.fs.sync, dir)`. | |
| `Fs.on(loop, dir)` | sync | `Fs.over(loop.api.fs.on(loop.handle), dir)`. | |
| `Fs.over(ops, dir)` | sync | One class; `mode = ops.mode`. Every method is defined once as a `quansync` composite over leaves `{ sync: ops.x, async: ops.x }` and exposed as `method(...args) { return run(this.#mode, composite(this, ...args)); }`. | Start from `src/js/std/fs.js` (it already composes this way over `origine:@std/io`'s `ops`); replace the leaves with the table's functions and the snake_case names with camelCase. |
| `read(path, limit)` | | `openFile(dir, path, READ)`, `readToEnd(file, limit)`, dispose the file in `finally`. | `READ` and the other `OpenOptions` records are frozen module constants. |
| `readToString(path, limit)` | | `read`, then `tryDecodeUtf8`; `null`: throw `InvalidData`. | |
| `write(path, contents)` | | `openFile(dir, path, CREATE_TRUNCATE)`, write-all loop over `ops.write`, dispose. A string is `encodeUtf8`'d. | |
| `readDir(path)` | | `ops.listDir(dir, path)`, loop `ops.next(list, READ_DIR_BATCH)` until empty, dispose the list in `finally`. | `READ_DIR_BATCH = 256`. |
| `tryExists(path)` | | `metadata`; `NotFound` → `false`; anything else is thrown. | No `exists()` that swallows errors. |
| `copy(from, to)` | | Open both, loop `read` into one `COPY_CHUNK` buffer and write-all, dispose both; return the byte count. | `COPY_CHUNK = 64 KiB`, a named constant. |
| the rest | | One table call each. | |
| `open` / `create` / `openWith` | | Return a `File` wrapper (same quansync pattern) with `[Symbol.dispose]` on a sync table and `[Symbol.asyncDispose]` on an async one, both calling the handle's `[Symbol.dispose]`. | `readExact`: loop, `UnexpectedEof` on a 0 count. `writeAll`: loop. |
| `subdir(path)` | | `Fs.over(ops, await-or-not ops.openDir(dir, path))`. | |

## `console`, `api`, `isolate`, `graph`

| Member | Way | Method | Notes |
| --- | --- | --- | --- |
| `Console.create(api)` | sync | Keep `api.sys.stdio`. `log(...values)`: `encodeUtf8(values.map(String).join(' ') + '\n')`, then loop `api.sys.stdio.write(Stdio.Out, rest)` until all bytes are taken. `error` uses `Stdio.Err`. | Decided: it throws what `write` throws; a logger that hides failures hides bugs. |
| `override(api, tables)` | sync | Build the result group by group: for each key of `tables`, a group (`sys`, `io`, `net`) is rebuilt as `Object.freeze({ __proto__: null, ...api[group], ...tables[group] })`, any other key (`fs`, `isolate`, `graph`) is replaced whole; freeze the outer object. Checks before building: every key of `tables`, and of a group's entry, is a key of `api` / of that group (`TypeError`), and every value is an object. | A replaced table is not merged: `{ fs }` replaces `api.fs` including `sync` and `on`. |
| `denied(api, namespace)` | sync | Resolve `namespace` (`'net.quic'`, `'io.stream'`, `'fs'`) against `api`: `TypeError` for a path that is not a namespace (a group name alone, or an unknown key). Build `{ __proto__: null }` with, for each **function-valued** key of that table, a function that throws `OrigineError.of(ErrorKind.PermissionDenied, `${namespace}.${key}`)`; copy class entries and nested tables (denied recursively); freeze. | Async functions also throw synchronously here; acceptable for a denial and stated in the doc comment. |
| `deny(api, namespaces)` | sync | `override(api, tables)` where `tables` nests each denied table under its group: `'net.quic'` becomes `{ net: { quic: denied(api, 'net.quic') } }`; paths of one group are merged into one entry. | |
| `none` | data | Frozen `{ fs: [], net: [], loops: 0, isolates: 0, extensions: [] }`. | |
| `channel(api, capacity)` / `port(api, handle)` / `Port` | | Wrap `api.isolate.channel`; `send`'s transfer list maps `Port` wrappers to their handles; `recv` maps handles in `transfer` back to `Port` wrappers. | |
| `Isolate.spawn(api, options)` | sync | Fill defaults (`args: []`, `env: {}`, `data: undefined`, `transfer: []`, `snapshot: undefined`), call `api.isolate.spawn`. | |
| `Loader.create`, stages, `Verdict`, `Recipe`, `CodeCache`, `byExtension` | sync | Validate and build the frozen, branded descriptors the host consumes ([08-isolate-graph.md](08-isolate-graph.md) has the mapping). Start from `src/js/std/graph/*.js`, which builds today's descriptors the same way; `loader.plan` is computed here from which stages are native descriptors. | `byExtension(table)` is a native-descriptor transformer when every value is native, else a function `(text, id) => table[extOf(id)]?.(text, id) ?? text`. |

## Unchanged modules

`text` (`src/js/std/text.js`), `quansync` (`src/js/std/quansync.js`), `data` (`src/js/std/data.js`; `snapshot`
loses its `deepFreeze` option: call `deepFreeze(snapshot(x))`), `transformer/oxc`.

# Core: errors, enums, `host`, `stdio`, `time`, `random`

## Errors and enums (stage 1)

| Item | Way | Method | Notes |
| --- | --- | --- | --- |
| the kind enum | generated | In `src/api/errno_codes.zig` replace `IoErrno` and `HostErrno` with one `pub const Kind = enum(u32)` listing exactly the members of `ErrorKind` in `types/std/abi.d.ts`, in that order, starting at 1. Delete `Domain`, `domain()`, `detail_fields`. | `StaleHandle` is merged into `BadHandle`: replace every use. New members: `MessageTooLong`, `StreamReset`, `StreamStopped`, `ResourceBusy` (exists), `Stalled`. |
| `origine:@std/abi` | generated JS | `src/gen_contracts.zig` emits one module: for each enum a frozen object `{ Name: 'value', … }`. Sources: `Kind` and the enums each extension lists in its descriptor (`enums: &[EnumInfo { js_name, variants: &[(name, value)] }]`). `Op` is built from every namespace table: key = PascalCase of `ns.fn` (`TcpConnect`), value = `'tcp.connect'`. | The module is data only: no native. Emit **every** extension's enums regardless of the enabled set (the generator reads all descriptors in `KNOWN`), so no table has a hole. |
| `origine:@std/iana` | generated JS | Same generator, from checked-in registry tables `build/registries/*.csv` (one per registry: `h2-error-codes`, `h2-frame-types`, `h2-settings`, `h3-error-codes`, `quic-transport-error-codes`, `tls-alerts`, `dns-rcodes`, `dns-rr-types`, `http-status-codes`, `http-methods`, `tls-alpn-ids`, `service-ports`). | The CSVs are copied from IANA once and committed with their source URL in a header comment; a test pins the values listed in `types/std/iana.d.ts`. Rust and Zig constants for the same numbers are generated from the same CSVs, so `8` is never typed. |
| `OrigineError`, `ModuleError` | JS (`std/errors.js`) | `class OrigineError extends Error` with a guarded constructor (a module-private token; `new OrigineError()` from outside throws `TypeError`). `get message()` on the prototype returns `format(this)`. `static is(value, kind)`: `value instanceof OrigineError && value.kind === kind`. `static of(kind, op, details)`: validates `kind` is a member of `ErrorKind` and `op` matches `/^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/`, builds the instance with the five own properties. Freeze class and prototype. | Natives build instances without calling the constructor (conventions 3), so the guard does not apply to them. `stack`: absent unless stacks are on. |
| `format(error)` | JS | `` `${op}${subject === undefined ? '' : ' ' + subject}: ${kind}${suffix}` `` where `suffix` comes from a frozen table keyed by kind: `TlsAlert` → `` ` (${nameOf(TlsAlert, context.alert)})` ``, `CertificateRejected` → `` ` (${context.reason})` ``, `ProtocolError` / `StreamReset` / `StreamStopped` → `` ` (${context.protocol} ${hex(context.code)})` ``, `ServerFailure` → `` ` (${nameOf(Rcode, context.rcode)})` ``, `Stalled` → `` ` (${ops} operations, ${refs} refs, ${subscriptions} subscriptions)` ``; when `os !== undefined` append `` ` [os ${os}]` ``. `nameOf(table, value)` is a reverse lookup, the number itself when unknown. | This is the only place error text exists. T: one snapshot test with one error of every kind. |
| `transient(error)` | JS | `error instanceof OrigineError` and `kind` in the frozen set `{WouldBlock, TimedOut, ResourceBusy, ConnectionRefused, ConnectionReset, TooManyOpenFiles}` (the set of `glue/errors.js` today). | |
| Rust mapping tables | Rust | `tls_error` (`tls.rs`): rustls `Error::InvalidCertificate(e)` → `CertificateRejected` + `Context::Cert(reason)` with the `CertificateError` variant mapped one to one onto `CertReason` (unmatched variants → `Other`); `Error::AlertReceived(a)` → `TlsAlert` + `Context::Alert(u8::from(a))`; `NoApplicationProtocol` unchanged; protocol violations → `ProtocolError` + `{Tls, 0}`; EOF → `UnexpectedEof`. `h2_error` / `conn_error` (`h2.rs`): a stream reset → `StreamReset {H2, code}`; a GOAWAY or connection error → `ProtocolError {H2, code}`. `dns_error` (`dns.rs`): a response code → `ServerFailure` + `Context::Rcode(code)`; `NotFound` keeps `subject` = the name. QUIC: transport close → `ProtocolError {Quic, code}`, with codes `0x100..=0x1ff` instead mapped to `TlsAlert` + `Context::Alert(code - 0x100)` (the branch has `origine_quic::alert_of`). | T: for each engine, provoke one failure of each mapped variant over a pipe and assert `kind` and `context`. |

## `api.host` (Zig, `src/ext/host/`)

State: the host's `args` and `env` slices (`src/api/env.zig`).

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `init()` | sync | Return `env_api.args(state)[0]`. | Today `args()[0]` is the init path; this splits it out. |
| `args()` | sync | Return `env_api.args(state)[1..]` as a new frozen array of strings. | T: `origine init.js a b` gives `['a', 'b']`. |
| `env(name)` | sync | `env_api.get`. | `undefined` when unset. A name with `=` or NUL: `undefined` (no error). |
| `envNames()` | sync | `env_api.list`, frozen. | |
| `parallelism()` | sync | `threading_api.parallelism`. | At least 1. |
| `extensions()` | sync | A frozen array of the names of `Host.Config.extensions`, in manifest order, built once per realm and cached. | Includes extensions whose ceiling grants nothing: presence, not permission. |

## `api.stdio` (Rust, `rust/crates/ext/stdio/`)

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `write(fd, bytes)` | sync, blocks | 1 map `Stdio` to descriptor 1 or 2. 2 one `write(2)` on the bytes (no copy), retrying on `EINTR`. 3 return the count. | `Stdio.In`: `InvalidInput`. `EAGAIN` on a non-blocking terminal: return 0. Does not need a loop. T: output appears before the next line of JS runs. |
| `stream(loop, fd)` | sync | 1 fail `ResourceBusy` if this descriptor already has a live stream in this host (a 3-slot array in the extension state). 2 `dup` the descriptor (so disposing the stream never closes the process's stdio) and set it non-blocking. 3 wrap it as a stream core of kind `Pipe`: reads and writes use the loop's `read` / `write` ops with offset -1 instead of `recv` / `send` (add `Endpoint::Pipe(OwnedFd)` to `Socket` in `net.rs`). 4 default limits. | `shutdown(Write)` on a pipe closes the write half only if it is `Stdio.Out`/`Err`; `shutdown(Read)` on stdout is `InvalidInput`. Requires the `loop` and `stream` extensions (`optional`: without them the function throws `Unsupported`). |

## `api.time` (Rust, in the `time` extension)

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `monotonic()` | sync fast | `HostState.clock_start.elapsed()` as `f64` milliseconds (the body of `timer_now`, `host.rs`, without the loop lookup). | The zero is host creation, as today; shared by all loops. |
| `wall()` | sync fast | `SystemTime::now().duration_since(UNIX_EPOCH)` as `f64` milliseconds. | A clock before 1970: return a negative number, do not fail. |

## `api.random` (Rust, in the `random` extension)

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `fill(bytes)` | sync | 1 `bytes` must be a `Uint8Array` (not any view: the type says so) that is not shared. 2 write in place with `getentropy(2)` in chunks of at most 256 bytes (declare it `extern "C"`, as `no_sigpipe` declares `setsockopt` in `net.rs`). | A failure of `getentropy`: `Io` with `os`. Empty array: no-op. T: two fills of 32 bytes differ. |

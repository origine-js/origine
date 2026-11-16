// The `api` vtable handed to `main(api, data)` (redesign draft; rules and rationale in ../api.md).
//
// `api` is a frozen object of namespaces; a namespace is a frozen table of native functions, plus the native
// class of each handle kind it defines. There are no getters and no JS between the program and the natives.
// Operations are table functions that take the handle first; a handle's class exists for identity
// (`instanceof`) and release, and has no other member. Release has one spelling in the whole vtable: a resource handle carries
// `[Symbol.dispose]` or `[Symbol.asyncDispose]` (V8's own symbols, `v8::Symbol::GetDispose` / `GetAsyncDispose`)
// and no table has a `close`, `release`, `free` or `destroy`. Everything else that is ergonomic is `origine:@std/*`.
//
// Conventions:
//   - sync functions return a value or throw; async functions return a promise. Failures are `OrigineError`.
//   - a wrong type, arity or handle kind is a `TypeError`, thrown synchronously.
//   - a function of an extension the build lacks throws `Unsupported`; above the embedder's ceiling `PermissionDenied`.
//   - an option with no default is required; a default exists only where every caller would choose it.

import type {
  Access,
  Backend,
  BackendChoice,
  Body,
  Direction,
  Dnssec,
  DnsTransport,
  Extension,
  Family,
  FileKind,
  FsMode,
  HttpVersion,
  IsolateStatus,
  NetRule,
  QuicClose,
  ReadState,
  Shutdown,
  Stage,
  Stdio,
  TlsVersion,
} from 'origine:@std/abi';
import type { H2FrameType, H2Setting, RecordType } from 'origine:@std/iana';
import type { OrigineError } from 'origine:@std/errors';
import type { Loader, Recipe } from 'origine:@std/graph';

// ---------------------------------------------------------------------------------------------------------
// Values that cross the vtable
// ---------------------------------------------------------------------------------------------------------

declare const handle: unique symbol;
declare const protocol: unique symbol;

/**
 * An opaque, unforgeable reference to host state: a frozen instance of its kind's native class, with no data
 * properties. It confers what its kind confers and nothing else. A resource handle is owned by its loop (or by the fs root it
 * was opened under): it is released by its dispose method (so by `using`), or when the owner is disposed, never
 * by garbage collection.
 */
export interface Handle<K extends string> {
  readonly [handle]: K;
}

/**
 * The native class of a handle kind, exposed in the namespace that makes it: `conn instanceof api.stream.Stream`,
 * `chunk instanceof api.stream.Lease`. It cannot be constructed or called (`TypeError`: instances come from the
 * table's functions). Its prototype holds the kind's dispose symbol and nothing else.
 */
export interface HandleClass<H> {
  readonly prototype: H;
  readonly name: string;
  [Symbol.hasInstance](value: unknown): value is H;
}

/**
 * A handle whose release takes a turn of the loop. Its only member is `[Symbol.asyncDispose]`:
 * `await using conn = api.tcp.socket(loop)`, or `await conn[Symbol.asyncDispose]()` where no scope fits.
 * Disposing cancels what is pending on it (`Canceled`), frees the resource and clears its ref; afterwards every
 * function answers `BadHandle`. Idempotent: every call returns the same promise. Disposing a loop disposes
 * everything the loop owns and its leases.
 */
export interface AsyncResource<K extends string> extends Handle<K>, AsyncDisposable {}

/**
 * A handle released synchronously. Its only member is `[Symbol.dispose]`: `using dir = api.fs.root(...)`
 * (`await using` works on it too). Idempotent. Disposing a directory disposes everything opened under it;
 * disposing a graph makes its references stale; disposing a module reference lets the host free what it pins.
 */
export interface SyncResource<K extends string> extends Handle<K>, Disposable {}

export type Loop = AsyncResource<'loop'>;
export type Timer = AsyncResource<'timer'>;
/** Any byte stream: TCP, TLS, a QUIC stream, an HTTP body, a stdio pipe, or one backed by `api.stream.from`. */
export interface Stream<P extends string = string> extends AsyncResource<'stream'> {
  readonly [protocol]: P;
}
export type TcpStream = Stream<'tcp'>;
export type TlsStream = Stream<'tls'>;
export type QuicStream = Stream<'quic'>;
export type BodyStream = Stream<'http'>;
export type TcpListener = AsyncResource<'tcp.listener'>;
export type UdpSocket = AsyncResource<'udp'>;
export type Dir = SyncResource<'fs.dir'>;
export type File = SyncResource<'fs.file'>;
/** A directory listing with its own descriptor and cursor (`api.fs.listDir`). */
export type DirList = SyncResource<'fs.list'>;
export type QuicEndpoint = AsyncResource<'quic.endpoint'>;
export type QuicConn = AsyncResource<'quic.conn'>;
export type H2Session = AsyncResource<'h2.session'>;
export type H3Session = AsyncResource<'h3.session'>;
export type HttpClient = AsyncResource<'http.client'>;
export type HttpServer = AsyncResource<'http.server'>;
export type HttpExchange = AsyncResource<'http.exchange'>;
export type Resolver = AsyncResource<'dns.resolver'>;
export type Port = SyncResource<'channel.port'>;
export type Context = SyncResource<'context'>;
export type Graph = SyncResource<'graph'>;
export type ModuleReference = SyncResource<'graph.module'>;
/** Not a resource: an isolate ends by itself or by `terminate`. */
export type Isolate = Handle<'isolate'>;

/** Immutable configuration values: plain memory, shared by reference count, collected like any object. No dispose. */
export type TlsRoots = Handle<'tls.roots'>;
export type TlsIdentity = Handle<'tls.identity'>;
export type TlsSessions = Handle<'tls.sessions'>;
export type TlsClientConfig = Handle<'tls.client'>;
export type TlsServerConfig = Handle<'tls.server'>;
export type QuicClientConfig = Handle<'quic.client'>;
export type QuicServerConfig = Handle<'quic.server'>;
export type Snapshot = Handle<'snapshot'>;

/** Handles a loop owns: what `api.handle` takes. */
export type Owned =
  | Timer
  | Stream
  | TcpListener
  | UdpSocket
  | QuicEndpoint
  | QuicConn
  | H2Session
  | H3Session
  | HttpClient
  | HttpServer
  | HttpExchange
  | Resolver;

/** Bytes a write takes: an `ArrayBuffer` or any view. Always copied at the call unless the function says otherwise. */
export type BytesLike = ArrayBuffer | ArrayBufferView;

/**
 * Bytes the runtime handed to the program, owned by the program until it is disposed: `using chunk = ...`, or
 * `chunk[Symbol.dispose]()`. A `Uint8Array` over an `ArrayBuffer` of exactly those bytes, with that one extra
 * member. Disposing detaches the buffer (`lease.buffer.detached` is then `true`) and returns the memory and the
 * receive credit it holds; it is idempotent. The program may detach the buffer itself (`lease.buffer.transfer()`,
 * a transfer list) to keep the bytes without a copy: the credit is still returned when the lease is disposed, and
 * the transferred bytes keep the receive slab they were carved from (up to 64 KiB) alive until they are gone.
 * A lease belongs to its loop, not its stream: it stays valid after the stream is disposed. A lease is never collected while it is live: it counts against its
 * stream's window, and is disposed for the program only when its loop is.
 */
export interface Lease extends Uint8Array<ArrayBuffer>, Disposable {}

/** A socket address as plain data: 4 or 16 octets, a port and an IPv6 zone. `SocketAddr` of `origine:@std/net` is one. */
export interface Addr {
  readonly octets: Uint8Array;
  readonly port: number;
  readonly scope: number;
}

/** Header fields in wire order, duplicates kept. Checked when handed to a native (`InvalidInput` names the field). */
export type Fields = readonly (readonly [name: string, value: string])[];

/** A chunk offered to a subscription. Valid while the handler runs: take it with `buffer()` or it is recycled. */
export interface DataEvent {
  readonly length: number;
  /** Takes ownership of the chunk as a {@link Lease} (no copy). The same lease on every call within one event. */
  buffer(): Lease;
}

/** One datagram offered to a subscription. */
export interface DatagramEvent {
  readonly length: number;
  readonly from: Addr;
  /** The datagram was longer than the receive size; the rest is lost. */
  readonly truncated: boolean;
  buffer(): Lease;
}

/**
 * The handler table of a stream subscription: all handlers are given at once, so nothing depends on registration
 * order. Handlers run from the loop, one event at a time, in order. A returned promise is not awaited. A handler
 * that throws is an uncaught exception of the program: it is never rerouted to `error`, which means I/O failed.
 */
export interface StreamSink {
  data(event: DataEvent): void;
  /** The peer finished sending. The stream stays open: nothing closes by itself. */
  end(): void;
  /** The stream failed. It stays allocated until it is disposed. */
  error(error: OrigineError): void;
  /** Send capacity came back after a `write` took less than it was given. */
  writable?(): void;
}

export interface StreamLimits {
  /** Receive window: bytes held for the program, queued plus leased. Reading stops at it, which holds the peer back. */
  readonly window: number;
  /** Bytes one read or one `data` event carries at most. */
  readonly chunk: number;
  /** Bytes `write` accepts before it returns less than it was given. */
  readonly send: number;
}

// ---------------------------------------------------------------------------------------------------------
// host, stdio, time, random
// ---------------------------------------------------------------------------------------------------------

export interface HostVt {
  /** The init module's specifier. */
  init(): string;
  /** The program's arguments, without the init path. A new frozen array. */
  args(): readonly string[];
  env(name: string): string | undefined;
  envNames(): readonly string[];
  /** Logical CPUs this process may use. */
  parallelism(): number;
  /** The extensions this build has and this host was given, by name: what `api` can do. */
  extensions(): readonly Extension[];
}

export interface StdioVt {
  /** One blocking `write(2)` to stdout or stderr: the bytes taken. For diagnostics; use `stream` for volume. */
  write(fd: Stdio, bytes: BytesLike): number;
  /** The descriptor as a stream on `loop`. One stream per descriptor at a time (`ResourceBusy`). */
  stream(loop: Loop, fd: Stdio): Stream<'pipe'>;
}

export interface TimeVt {
  /** Milliseconds on the monotonic clock, fractions allowed. Deadlines are values of this clock. */
  monotonic(): number;
  /** Milliseconds since the Unix epoch on the wall clock. */
  wall(): number;
}

export interface RandomVt {
  /** Fills `bytes` from the system's CSPRNG. */
  fill(bytes: Uint8Array): void;
}

// ---------------------------------------------------------------------------------------------------------
// loop, handle, timer
// ---------------------------------------------------------------------------------------------------------

export interface LoopOptions {
  /** Default `Backend.Auto`. One the embedder excluded or the system lacks is `Unsupported`. */
  readonly backend?: BackendChoice;
  /** Submission queue entries of the backend. */
  readonly entries?: number;
}

export interface LoopStat {
  /** Open handles the loop owns. */
  readonly handles: number;
  /** Handles marked with `api.handle.ref`. */
  readonly refs: number;
  /** One-shot operations in flight (a pending `read`, `connect`, `wait`). */
  readonly ops: number;
  /** Leases handed out and not yet disposed. */
  readonly leases: number;
  /** Ref'd handles whose resource already failed: they keep `run` pending until disposed or unref'd. */
  readonly failed: number;
}

export interface LoopVt {
  readonly Loop: HandleClass<Loop>;
  create(options?: LoopOptions): Loop;
  /** The backend that runs, never `auto`. */
  backend(loop: Loop): Backend;
  /**
   * Resolves when the loop has no ref'd handle (at once when it has none). This is the only thing that says
   * "keep serving": a subscription, an open socket or a server does not keep anything alive by itself.
   * Every call while one is pending returns the same promise.
   */
  run(loop: Loop): Promise<void>;
  stat(loop: Loop): LoopStat;
}

/** What every loop-owned handle answers. There is no `close` here: a handle is released by its dispose method. */
export interface HandleVt {
  /** `true` once the handle was disposed, consumed by another object, or its owner was disposed. Takes any resource handle. */
  disposed(handle: AsyncResource<string> | SyncResource<string>): boolean;
  /** Cancels the operations pending on the handle (`Canceled`) without disposing it; nothing received is lost. Returns how many. */
  cancel(handle: Owned): number;
  /** Marks the handle as something `api.loop.run` waits for. Idempotent; disposing the handle clears it. */
  ref(handle: Owned): void;
  unref(handle: Owned): void;
  loop(handle: Owned): Loop;
}

export interface TimerSink {
  fire(): void;
}

export interface TimerVt {
  readonly Timer: HandleClass<Timer>;
  create(loop: Loop): Timer;
  /** Pull: resolves after `ms` milliseconds (0 to 2**31-1). One wait at a time (`ResourceBusy`). */
  wait(timer: Timer, ms: number): Promise<void>;
  /** Pull: resolves at `deadline`, a value of `api.time.monotonic`. */
  waitUntil(timer: Timer, deadline: number): Promise<void>;
  /** Event: `sink.fire` runs after `ms`, then every `every` milliseconds when it is not 0, until `disarm`. */
  arm(timer: Timer, sink: TimerSink, ms: number, every: number): void;
  disarm(timer: Timer): void;
}

// ---------------------------------------------------------------------------------------------------------
// stream: every byte stream
// ---------------------------------------------------------------------------------------------------------

/**
 * A byte stream implemented in JS, adopted by `api.stream.from` so native engines (TLS, HTTP) can run over it.
 * It is released the way every resource is: the adopting handle's dispose calls its `[Symbol.asyncDispose]`.
 */
export interface StreamOps extends AsyncDisposable {
  /** Up to `max` bytes; empty at the end of the stream. */
  read(max: number): Promise<Uint8Array>;
  /** Takes some of `bytes` (copying them) and returns how many. */
  write(bytes: Uint8Array): number;
  writable(): Promise<void>;
  shutdown(how: Shutdown): Promise<void>;
}

export interface StreamVt {
  readonly Stream: HandleClass<Stream>;
  readonly Lease: HandleClass<Lease>;
  // -- read side: pull
  /** One read: a lease of 1 to `max` bytes, or `undefined` at the end of the stream. `ResourceBusy` while subscribed or while another read is pending. */
  read(stream: Stream, max: number): Promise<Lease | undefined>;
  /** One read copied into `buffer`: the byte count, 0 at the end of the stream. */
  readInto(stream: Stream, buffer: Uint8Array): Promise<number>;
  // -- read side: event
  /** Starts delivering to `sink`. `ResourceBusy` while a read is pending or a sink is set. */
  subscribe(stream: Stream, sink: StreamSink): void;
  /** Stops delivering and frees the read side. What was received and not delivered stays queued for the next reader. */
  unsubscribe(stream: Stream): void;
  /** Holds delivery back; the queue fills to the window and the peer is held back. */
  pause(stream: Stream): void;
  resume(stream: Stream): void;
  readState(stream: Stream): ReadState;
  // -- write side
  /** Takes as much of `bytes` as fits under `limits.send` and returns the count (0 when full). Never blocks, never detaches. Tries the kernel first when nothing is queued and copies only the rest it accepts. */
  write(stream: Stream, bytes: BytesLike): number;
  /** Resolves when `write` can take at least one byte. */
  writable(stream: Stream): Promise<void>;
  /** Resolves when everything accepted so far was handed to the kernel (or, under a protocol, packed into frames). */
  flush(stream: Stream): Promise<void>;
  /** Bytes accepted and not yet handed down. */
  queued(stream: Stream): number;
  /** Ends a side, like `shutdown(2)`. `Write` flushes, then sends the FIN (TLS `close_notify`, QUIC FIN, the end of an HTTP body). */
  shutdown(stream: Stream, how: Shutdown): Promise<void>;
  // -- limits
  limits(stream: Stream): StreamLimits;
  setLimits(stream: Stream, limits: Partial<StreamLimits>): void;
  // -- virtual streams
  /** A stream handle over a JS implementation. Each call into `ops` is a turn of the loop and a copy. */
  from(loop: Loop, ops: StreamOps, limits: StreamLimits): Stream<'virtual'>;
}

// ---------------------------------------------------------------------------------------------------------
// tcp, udp
// ---------------------------------------------------------------------------------------------------------

export interface TcpListenOptions {
  /** The accept backlog. */
  readonly backlog: number;
}

export interface TcpConfig {
  readonly nodelay?: boolean;
  /** Keepalive idle time in milliseconds; 0 turns it off. */
  readonly keepalive?: number;
}

export interface ListenerSink {
  connection(stream: TcpStream): void;
  error(error: OrigineError): void;
}

export interface TcpVt {
  readonly Listener: HandleClass<TcpListener>;
  /** An unconnected stream. No descriptor exists until `bind` or `connect`. */
  socket(loop: Loop): TcpStream;
  /** Chooses the local address before `connect` (`listen` rules of the network ceiling). */
  bind(stream: TcpStream, local: Addr): void;
  /** Connects (`connect` rules; `PermissionDenied` with the address as `subject`). Cancel it with `api.handle.cancel` or by disposing the socket. */
  connect(stream: TcpStream, remote: Addr): Promise<void>;
  configure(stream: TcpStream, config: TcpConfig): void;
  /** Binds and listens (`listen` rules; port 0 asks the system, see `local`). */
  listen(loop: Loop, local: Addr, options: TcpListenOptions): TcpListener;
  /** Pull: the next connection. */
  accept(listener: TcpListener): Promise<TcpStream>;
  /** Event: connections go to `sink`. A subscribed listener that is not `ref`'d does not keep `run` pending. */
  subscribe(listener: TcpListener, sink: ListenerSink): void;
  unsubscribe(listener: TcpListener): void;
  local(socket: TcpStream | TcpListener): Addr;
  peer(stream: TcpStream): Addr;
}

export interface Datagram {
  readonly data: Lease;
  readonly from: Addr;
  readonly truncated: boolean;
}

export interface DatagramSink {
  datagram(event: DatagramEvent): void;
  error(error: OrigineError): void;
}

export interface UdpOptions {
  /** Bytes queued for sending before `send` returns 0. */
  readonly send: number;
  /** Bytes of received datagrams held for the program, queued plus leased; beyond it the kernel drops. */
  readonly window: number;
  /** Bytes received per datagram in event mode (1 to 65535); a longer datagram is `truncated`. */
  readonly chunk: number;
}

export interface UdpVt {
  readonly Socket: HandleClass<UdpSocket>;
  /** Binds (`listen` rules; port 0 asks the system). */
  bind(loop: Loop, local: Addr, options: UdpOptions): UdpSocket;
  /** Fixes the peer (`connect` rules): `send` needs no destination and only its datagrams arrive. */
  connect(socket: UdpSocket, remote: Addr): void;
  /** Queues one whole datagram: its length, or 0 when the send queue is full (nothing is taken). An empty datagram is `InvalidInput`. `to` is checked against the `connect` rules each time. */
  send(socket: UdpSocket, bytes: BytesLike, to?: Addr): number;
  writable(socket: UdpSocket): Promise<void>;
  /** Pull: the next datagram, its first `max` bytes. */
  recv(socket: UdpSocket, max: number): Promise<Datagram>;
  subscribe(socket: UdpSocket, sink: DatagramSink): void;
  unsubscribe(socket: UdpSocket): void;
  local(socket: UdpSocket): Addr;
}

// ---------------------------------------------------------------------------------------------------------
// tls
// ---------------------------------------------------------------------------------------------------------

export interface TlsClientOptions {
  /** There is no default trust. */
  readonly roots: TlsRoots;
  /** ALPN ids in preference order (`Alpn` of `origine:@std/iana` has the registered ones); `[]` offers none. */
  readonly alpn: readonly string[];
  readonly versions: readonly TlsVersion[];
  readonly identity?: TlsIdentity;
  /** Without it no session is resumed. */
  readonly sessions?: TlsSessions;
}

export interface TlsServerOptions {
  /** The first one valid for the client's SNI name is used, else the first. */
  readonly identities: readonly TlsIdentity[];
  readonly alpn: readonly string[];
  readonly versions: readonly TlsVersion[];
  /** Roots a client certificate must chain to; `undefined` asks for none. */
  readonly clientRoots: TlsRoots | undefined;
  /** Session tickets issued per connection; 0 issues none, so nothing resumes. */
  readonly tickets: number;
}

export interface TlsInfo {
  readonly alpn: string | undefined;
  readonly version: TlsVersion;
  readonly servername: string | undefined;
  readonly resumed: boolean;
  /** The peer's certificates in DER, leaf first. */
  readonly peer: readonly Uint8Array[];
}

export interface TlsVt {
  readonly Roots: HandleClass<TlsRoots>;
  readonly Identity: HandleClass<TlsIdentity>;
  readonly Sessions: HandleClass<TlsSessions>;
  readonly ClientConfig: HandleClass<TlsClientConfig>;
  readonly ServerConfig: HandleClass<TlsServerConfig>;
  /** The Mozilla roots compiled into the binary. */
  bundledRoots(): TlsRoots;
  rootsFromPem(pem: Uint8Array): TlsRoots;
  rootsFromDer(certs: readonly Uint8Array[]): TlsRoots;
  identityFromPem(chain: Uint8Array, key: Uint8Array): TlsIdentity;
  identityFromDer(chain: readonly Uint8Array[], key: Uint8Array): TlsIdentity;
  /** A client-side resumption cache of at most `limit` server names. */
  sessions(limit: number): TlsSessions;
  clientConfig(options: TlsClientOptions): TlsClientConfig;
  serverConfig(options: TlsServerOptions): TlsServerConfig;
  /**
   * Wraps `under` (any stream nothing is reading; it is consumed: its handle is `BadHandle` afterwards and
   * disposing the TLS stream disposes it). The handshake has not started: nothing is sent until `handshake`.
   */
  client(config: TlsClientConfig, under: Stream, servername: string): TlsStream;
  server(config: TlsServerConfig, under: Stream): TlsStream;
  /** Runs the handshake. Reads and writes before it resolves are `NotConnected`. Cancel it by disposing the stream. */
  handshake(stream: TlsStream): Promise<TlsInfo>;
  info(stream: TlsStream): TlsInfo;
}

// ---------------------------------------------------------------------------------------------------------
// quic
// ---------------------------------------------------------------------------------------------------------

export interface QuicLimits {
  /** Streams the peer may have open at once. */
  readonly streams: { readonly bidi: number; readonly uni: number };
  /** Bytes the peer may send ahead of what we gave back: per stream and over the connection. */
  readonly window: { readonly stream: number; readonly connection: number };
  /** Bytes one of our streams holds unacknowledged before `write` takes 0. */
  readonly send: number;
  /** Milliseconds of silence before the connection is dropped. */
  readonly idle: number;
  /** Largest DATAGRAM payload accepted; 0 turns datagrams off. */
  readonly datagram: number;
  /** Received datagrams queued for the program before the oldest is dropped. */
  readonly datagrams: number;
}

export interface QuicCloseInfo {
  readonly by: QuicClose;
  /** The application or transport error code (`QuicError`). */
  readonly code: number | undefined;
  readonly reason: string | undefined;
}

export interface QuicPath {
  readonly id: number;
  readonly local: Addr;
  readonly remote: Addr;
  readonly active: boolean;
  /** Smoothed round trip in milliseconds; `undefined` before a sample. */
  readonly rtt: number | undefined;
}

export interface QuicConnectOptions {
  readonly to: Addr;
  readonly servername: string;
  /** The attached socket to send from: an id returned by `attach`. */
  readonly via: number;
  readonly limits: QuicLimits;
}

export interface QuicInfo {
  readonly alpn: string;
  readonly peer: readonly Uint8Array[];
  readonly resumed: boolean;
}

export interface QuicConnSink {
  /** The peer opened a stream. */
  stream(stream: QuicStream): void;
  /** The connection ended. Its handle stays until it is disposed. */
  closed(info: QuicCloseInfo): void;
}

/** The datagram read side of a connection, independent of its stream read side. */
export interface QuicDatagramSink {
  datagram(event: DataEvent): void;
}

export interface QuicEndpointSink {
  /** A connection finished its handshake. */
  connection(conn: QuicConn): void;
  error(error: OrigineError): void;
}

export interface QuicVt {
  readonly Endpoint: HandleClass<QuicEndpoint>;
  readonly Conn: HandleClass<QuicConn>;
  readonly ClientConfig: HandleClass<QuicClientConfig>;
  readonly ServerConfig: HandleClass<QuicServerConfig>;
  /** TLS 1.3 and a non-empty `alpn`, by construction. */
  clientConfig(options: Omit<TlsClientOptions, 'versions'>): QuicClientConfig;
  serverConfig(options: Omit<TlsServerOptions, 'versions'>): QuicServerConfig;
  endpoint(loop: Loop): QuicEndpoint;
  /** Consumes an unconnected UDP socket nothing is reading and answers its id on this endpoint (for `via`). */
  attach(endpoint: QuicEndpoint, socket: UdpSocket): number;
  /** The local address of an attached socket. */
  socketAddr(endpoint: QuicEndpoint, id: number): Addr;
  /** Starts accepting with `config`; one acceptor per endpoint. */
  serve(endpoint: QuicEndpoint, config: QuicServerConfig, limits: QuicLimits): void;
  /** Pull: the next connection whose handshake finished. */
  accept(endpoint: QuicEndpoint): Promise<QuicConn>;
  subscribeEndpoint(endpoint: QuicEndpoint, sink: QuicEndpointSink): void;
  unsubscribeEndpoint(endpoint: QuicEndpoint): void;
  /** A client connection; nothing is sent until `handshake`. */
  connect(endpoint: QuicEndpoint, config: QuicClientConfig, options: QuicConnectOptions): QuicConn;
  handshake(conn: QuicConn): Promise<QuicInfo>;
  info(conn: QuicConn): QuicInfo;
  /** Opens a stream; waits while the peer's stream limit is reached. Read and write it with `api.stream`. */
  open(conn: QuicConn, direction: Direction): Promise<QuicStream>;
  /** Pull: the next stream the peer opened. `ResourceBusy` while an `h3` session holds the stream read side. */
  acceptStream(conn: QuicConn): Promise<QuicStream>;
  /** Event: the stream read side. */
  subscribe(conn: QuicConn, sink: QuicConnSink): void;
  unsubscribe(conn: QuicConn): void;
  /** Event: the datagram read side. */
  subscribeDatagrams(conn: QuicConn, sink: QuicDatagramSink): void;
  unsubscribeDatagrams(conn: QuicConn): void;
  /** The stream id (exact: ids below 2^53; a peer that goes beyond fails the connection `ProtocolError`). */
  streamId(stream: QuicStream): number;
  direction(stream: QuicStream): Direction;
  /** RESET_STREAM: drops what is queued on our side. */
  reset(stream: QuicStream, code: number): void;
  /** STOP_SENDING: asks the peer to stop; unread bytes are dropped. */
  stop(stream: QuicStream, code: number): void;
  /** The largest DATAGRAM payload the peer accepts; 0 when off. */
  datagramLimit(conn: QuicConn): number;
  /** Queues one unreliable datagram: its length, or 0 when the queue is full. */
  sendDatagram(conn: QuicConn, bytes: BytesLike): number;
  recvDatagram(conn: QuicConn): Promise<Lease>;
  paths(conn: QuicConn): readonly QuicPath[];
  /** Sends CONNECTION_CLOSE with an application code. A protocol act, not a release: the handle is still to be disposed. */
  end(conn: QuicConn, code: number, reason: string): Promise<void>;
  /** Resolves when the connection ended, however it ended. Never rejects. */
  ended(conn: QuicConn): Promise<QuicCloseInfo>;
}

// ---------------------------------------------------------------------------------------------------------
// h2 (frame level), h3 (stream-event level)
// ---------------------------------------------------------------------------------------------------------

export type H2Settings = Readonly<Record<H2Setting, number>>;

export interface H2Options {
  readonly settings: H2Settings;
  /** The connection receive window. */
  readonly window: number;
  /** A header block is delivered in batches of about this many bytes. */
  readonly batch: number;
  /** Extension frame types delivered as they are; other unknown types are dropped. */
  readonly extensions: readonly number[];
  /** Whether header blocks must be valid HTTP messages (RFC 9113 section 8). */
  readonly validate: boolean;
}

export interface H2Flags {
  readonly endStream: boolean;
  /** Bytes of padding for this frame. */
  readonly padding: number;
}

interface H2FrameBase<T extends H2FrameType> {
  readonly type: T;
  readonly streamId: number;
}

/** A received frame. `type` is the frame type's registry number. */
export type H2Frame =
  /** `data` is a lease the receiver owns: dispose it. Its window is given back by `consume`, not by the lease. */
  | (H2FrameBase<typeof H2FrameType.DATA> & { readonly data: Lease; readonly endStream: boolean })
  | (H2FrameBase<typeof H2FrameType.HEADERS> & { readonly fields: Fields; readonly last: boolean; readonly endStream: boolean })
  | (H2FrameBase<typeof H2FrameType.RST_STREAM> & { readonly code: number })
  | (H2FrameBase<typeof H2FrameType.SETTINGS> & { readonly ack: boolean; readonly entries: readonly (readonly [id: number, value: number])[] })
  | (H2FrameBase<typeof H2FrameType.PUSH_PROMISE> & { readonly promisedStreamId: number })
  | (H2FrameBase<typeof H2FrameType.PING> & { readonly ack: boolean; readonly opaque: Uint8Array })
  | (H2FrameBase<typeof H2FrameType.GOAWAY> & { readonly lastStreamId: number; readonly code: number; readonly debug: Uint8Array })
  | (H2FrameBase<typeof H2FrameType.WINDOW_UPDATE> & { readonly increment: number })
  | (H2FrameBase<typeof H2FrameType.PRIORITY_UPDATE> & { readonly value: string })
  | (H2FrameBase<typeof H2FrameType.ALTSVC> & { readonly origin: string; readonly value: string })
  | (H2FrameBase<typeof H2FrameType.ORIGIN> & { readonly origins: readonly string[] });

export interface H2Sink {
  frame(frame: H2Frame): void;
  /** A stream is over: `code` is `H2Error.NO_ERROR` or the code of its reset. */
  closed(streamId: number, code: number): void;
  error(error: OrigineError): void;
}

/** Frame level: nothing is implied. PINGs are not answered, DATA is acknowledged only by `consume`, disposing the session sends no GOAWAY. */
export interface H2Vt {
  readonly Session: HandleClass<H2Session>;
  /** A session over `under`, which is consumed. Its SETTINGS are queued. */
  client(under: Stream, options: H2Options): H2Session;
  server(under: Stream, options: H2Options): H2Session;
  /** Pull: the next frame; `undefined` once the session is over. */
  next(session: H2Session): Promise<H2Frame | undefined>;
  subscribe(session: H2Session, sink: H2Sink): void;
  unsubscribe(session: H2Session): void;
  /** Queues a header block on `streamId`, or opens a stream with `0` (a client); returns the stream id. */
  headers(session: H2Session, streamId: number, fields: Fields, flags: H2Flags): number;
  /** Queues DATA (copied); resolves once it was packed into frames, inside the peer's windows. */
  data(session: H2Session, streamId: number, bytes: BytesLike, flags: H2Flags): Promise<void>;
  rst(session: H2Session, streamId: number, code: number): void;
  settings(session: H2Session, entries: Partial<H2Settings>): void;
  ping(session: H2Session, opaque: BytesLike, ack: boolean): void;
  goaway(session: H2Session, lastStreamId: number, code: number, debug: BytesLike): void;
  windowUpdate(session: H2Session, streamId: number, increment: number): void;
  /** Gives received DATA back to the stream's and the connection's windows. */
  consume(session: H2Session, streamId: number, bytes: number): void;
  priority(session: H2Session, streamId: number, value: string): void;
  push(session: H2Session, streamId: number, fields: Fields): number;
  extension(session: H2Session, frameType: number, flags: number, streamId: number, payload: BytesLike): void;
  localSettings(session: H2Session): H2Settings;
  remoteSettings(session: H2Session): H2Settings;
  /** Bytes we may send and bytes the peer may send on `streamId` (0: the connection). */
  windows(session: H2Session, streamId: number): { readonly send: number; readonly receive: number };
}

export interface H3Options {
  /** Largest header block accepted. */
  readonly headers: number;
  /** QPACK dynamic table capacity; 0 uses static and literal encodings only. */
  readonly qpack: number;
  /** Receive credit per request stream; given back to the QUIC stream as each body lease is disposed. */
  readonly window: number;
}

export interface H3Sink {
  /** A header block or trailers arrived on a request stream. */
  headers(streamId: number, fields: Fields, endStream: boolean): void;
  data(streamId: number, event: DataEvent): void;
  end(streamId: number): void;
  /** The stream was reset or stopped with an `H3Error` code. */
  reset(streamId: number, code: number): void;
  goaway(id: number): void;
  error(error: OrigineError): void;
}

/**
 * Stream-event level over a QUIC connection (nghttp3 owns the control and QPACK streams). Event mode only.
 * A session is a child of its connection: it takes the connection's stream read side, the connection keeps
 * `info`, `paths`, `end` and datagrams, and disposing the connection disposes the session. One session per
 * connection, ever; after the session is disposed the connection is good for `end` and datagrams only.
 */
export interface H3Vt {
  readonly Session: HandleClass<H3Session>;
  /** A session over `conn`, as a child of it. */
  client(conn: QuicConn, options: H3Options, sink: H3Sink): H3Session;
  server(conn: QuicConn, options: H3Options, sink: H3Sink): H3Session;
  /** Opens a request stream and queues its header block; returns the stream id. */
  request(session: H3Session, fields: Fields, endStream: boolean): Promise<number>;
  respond(session: H3Session, streamId: number, fields: Fields, endStream: boolean): void;
  /** Queues body bytes: the count taken, 0 when the stream's send limit is reached. */
  write(session: H3Session, streamId: number, bytes: BytesLike): number;
  writable(session: H3Session, streamId: number): Promise<void>;
  /** Ends our side, with trailers when `fields` is not empty. */
  finish(session: H3Session, streamId: number, fields: Fields): void;
  reset(session: H3Session, streamId: number, code: number): void;
  goaway(session: H3Session): void;
}

// ---------------------------------------------------------------------------------------------------------
// http: message level, native (client with pool, redirects and `fetch`; server)
// ---------------------------------------------------------------------------------------------------------

export interface HttpLimits {
  /** Largest header block accepted per message. */
  readonly headers: number;
  /** Receive window per body; also the body stream's `limits.window`. */
  readonly window: number;
  /** Receive window per connection. */
  readonly connection: number;
  /** Streams the peer may have open per connection. */
  readonly streams: number;
}

export interface HttpClientOptions {
  /**
   * What may be spoken, in preference order. Each version is its own extension (`h2`, `h3`, `http1`); naming one
   * the build lacks is `Unsupported`. `H3` is tried only for an origin that advertised it (`Alt-Svc`) to this client.
   * HTTP/1.1 is off in the default build: without it an `http:` URL is spoken as prior-knowledge h2c.
   */
  readonly versions: readonly HttpVersion[];
  /** Required for `https:` URLs. Its `alpn` is derived from `versions`. */
  readonly tls: { readonly roots: TlsRoots; readonly versions: readonly TlsVersion[]; readonly identity?: TlsIdentity; readonly sessions?: TlsSessions } | undefined;
  /**
   * Required when `versions` has `H3`: the endpoint (with sockets attached) QUIC connections are made on. It is
   * **consumed**: the client owns it. `fallback`: when a QUIC dial to an advertised origin fails, dial the TCP
   * path once (`true`) or reject with the QUIC failure (`false`).
   */
  readonly quic: { readonly endpoint: QuicEndpoint; readonly limits: QuicLimits; readonly fallback: boolean } | undefined;
  /**
   * Resolves host names; `undefined` accepts IP literals only (`InvalidInput` for a name). **Used**, not owned: one
   * resolver may serve several clients; once it is disposed, dials fail `BadHandle` (subject `'resolver'`).
   */
  readonly resolver: Resolver | undefined;
  readonly limits: HttpLimits;
  readonly pool: {
    /** Connections open or dialing, over all origins. */
    readonly limit: number;
    readonly perOrigin: number;
    /** Milliseconds an unused connection is kept. */
    readonly idle: number;
    /** Requests waiting for a connection; one more is `WouldBlock`. */
    readonly queue: number;
  };
  readonly redirect: {
    /** Redirects followed before `QuotaExceeded`; 0 returns the 3xx response. */
    readonly limit: number;
    /** Field names dropped when a redirect changes the origin. */
    readonly strip: readonly string[];
  };
  /** Milliseconds allowed for dialing and handshakes of one connection. */
  readonly connectTimeout: number;
}

export interface HttpRequest {
  readonly method: string;
  /** An absolute `http:` or `https:` URL without userinfo. */
  readonly url: string;
  readonly fields: Fields;
  /** Bytes (resent after a 307 or 308), `Body.None`, or `Body.Stream` to write it through `api.http.body` (a 307 or 308 then rejects `head` with `Unsupported`: a streamed body cannot be resent). */
  readonly body: BytesLike | Body;
}

export interface HttpResponseHead {
  readonly status: number;
  readonly fields: Fields;
  readonly version: HttpVersion;
  /** The URL of the last hop. */
  readonly url: string;
  readonly redirects: number;
}

export interface HttpRequestHead {
  readonly method: string;
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly fields: Fields;
  readonly version: HttpVersion;
  readonly peer: Addr;
}

export interface HttpServerOptions {
  /** TCP listeners to serve HTTP/2 (and HTTP/1.1 with `http1`) on (consumed). */
  readonly listeners: readonly TcpListener[];
  /** A QUIC endpoint to serve HTTP/3 on (consumed); needs `tls`. */
  readonly quic: { readonly endpoint: QuicEndpoint; readonly limits: QuicLimits } | undefined;
  /** `undefined` serves cleartext: prior-knowledge h2c (and HTTP/1.1 where the `http1` extension is built). */
  readonly tls: { readonly identities: readonly TlsIdentity[]; readonly clientRoots: TlsRoots | undefined } | undefined;
  readonly versions: readonly HttpVersion[];
  readonly limits: HttpLimits;
}

export interface HttpServerSink {
  request(exchange: HttpExchange): void;
  error(error: OrigineError): void;
}

export interface HttpPoolStat {
  readonly connections: number;
  readonly idle: number;
  readonly waiting: number;
}

/**
 * Message level, all native: connection pooling, protocol selection, redirects and framing never enter JS.
 * The protocols are extensions that plug into this one: `h2` and `h3` by default, `http1` when it is built.
 * A body is an `api.stream` handle, so it is read with leases and its flow control is the stream's window.
 */
export interface HttpVt {
  readonly Client: HandleClass<HttpClient>;
  readonly Server: HandleClass<HttpServer>;
  readonly Exchange: HandleClass<HttpExchange>;
  client(loop: Loop, options: HttpClientOptions): HttpClient;
  /** Starts a request and returns its exchange at once; nothing is awaited. A full wait queue throws `WouldBlock`. Cancel it by disposing the exchange. */
  fetch(client: HttpClient, request: HttpRequest): HttpExchange;
  /** Resolves with the final response head (redirects followed per the client's rules). */
  head(exchange: HttpExchange): Promise<HttpResponseHead>;
  /**
   * The body stream, a child of the exchange (the same handle every call): a client writes the request to it
   * (`Body.Stream`) and reads the response from it; a server the reverse. Disposing it before the HTTP stream
   * finished resets that stream (`NO_ERROR` when our side had finished, else the version's cancel code).
   */
  body(exchange: HttpExchange): BodyStream;
  /** Trailing fields, once the body was read to its end; `undefined` when there are none. */
  trailers(exchange: HttpExchange): Promise<Fields | undefined>;
  stat(client: HttpClient): HttpPoolStat;

  server(loop: Loop, options: HttpServerOptions): HttpServer;
  /** Pull: the next request. */
  accept(server: HttpServer): Promise<HttpExchange>;
  subscribe(server: HttpServer, sink: HttpServerSink): void;
  unsubscribe(server: HttpServer): void;
  /** The request head of a server exchange. */
  request(exchange: HttpExchange): HttpRequestHead;
  /** Queues the response head. Write the body through `api.http.body`, end it with `shutdown(Shutdown.Write)`. */
  respond(exchange: HttpExchange, status: number, fields: Fields): void;
  /** Queues trailing fields; call it before ending the body. */
  sendTrailers(exchange: HttpExchange, fields: Fields): void;
  /** Stops accepting and lets requests in flight finish (GOAWAY). */
  drain(server: HttpServer): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------------
// dns
// ---------------------------------------------------------------------------------------------------------

/** How one DNS server is reached: plain data. `origine:@std/dns` has constructors and presets. */
export interface DnsServer {
  readonly transport: DnsTransport;
  readonly addrs: readonly Addr[];
  /** The certificate name for `Tls` and `Quic`; the URL for `Https`. */
  readonly name: string | undefined;
}

export interface ResolverOptions {
  /** Tried in order. */
  readonly servers: readonly DnsServer[];
  /** Entries of a hosts file, consulted before the servers. */
  readonly hosts: readonly (readonly [name: string, addr: Addr])[];
  readonly search: readonly string[];
  /** Required for the `Tls`, `Https` and `Quic` transports. */
  readonly roots: TlsRoots | undefined;
  readonly dnssec: Dnssec;
  /** Milliseconds per attempt at one address. */
  readonly timeout: number;
  /** Rounds over all the servers. */
  readonly tries: number;
  readonly cache:
    | {
        readonly limit: number;
        readonly ttl: { readonly min: number; readonly max: number };
        readonly negative: { readonly min: number; readonly max: number };
      }
    | undefined;
}

export interface DnsRecord {
  readonly name: string;
  readonly type: RecordType;
  readonly ttl: number;
  /** The record data in wire format. */
  readonly data: Uint8Array;
}

export interface DnsVt {
  readonly Resolver: HandleClass<Resolver>;
  /** This machine's nameservers, search list and hosts file, as options to pass on: reading them is the authority. */
  system(): Pick<ResolverOptions, 'servers' | 'hosts' | 'search'>;
  resolver(loop: Loop, options: ResolverOptions): Resolver;
  /** The addresses of `name` (port 0), IPv6 first for `Family.Any`. */
  lookup(resolver: Resolver, name: string, family: Family): Promise<readonly Addr[]>;
  /** The records of one type, as the servers answered. */
  query(resolver: Resolver, name: string, type: RecordType): Promise<readonly DnsRecord[]>;
}

// ---------------------------------------------------------------------------------------------------------
// fs
// ---------------------------------------------------------------------------------------------------------

export interface OpenOptions {
  readonly read: boolean;
  readonly write: boolean;
  readonly create: boolean;
  /** Fail `AlreadyExists` when the file exists. */
  readonly createNew: boolean;
  readonly truncate: boolean;
  readonly append: boolean;
}

export interface Metadata {
  readonly kind: FileKind;
  /** Size in bytes. */
  readonly len: number;
  /** Milliseconds since the Unix epoch. */
  readonly modified: number;
}

export interface DirEntry {
  readonly name: string;
  readonly kind: FileKind;
}

type Result<M extends FsMode, T> = M extends 'sync' ? T : Promise<T>;

/**
 * The filesystem operations. Two tables have this shape: `api.fs.sync` blocks the isolate thread, `api.fs.on(loop)`
 * runs on `loop`; the names and arguments are the same. Every path is relative to a `Dir` handle, which is the
 * authority: there is no ambient path, no `cwd` and no id. A path cannot leave its directory (`..`, an absolute
 * path and a symlink that leads out are `PermissionDenied`).
 */
export interface FsOps<M extends FsMode> {
  readonly mode: M;
  openDir(dir: Dir, path: string): Result<M, Dir>;
  openFile(dir: Dir, path: string, options: OpenOptions): Result<M, File>;
  createDir(dir: Dir, path: string): Result<M, void>;
  createDirAll(dir: Dir, path: string): Result<M, void>;
  removeFile(dir: Dir, path: string): Result<M, void>;
  removeDir(dir: Dir, path: string): Result<M, void>;
  removeDirAll(dir: Dir, path: string): Result<M, void>;
  rename(dir: Dir, from: string, toDir: Dir, to: string): Result<M, void>;
  /** Follows a final symlink. */
  metadata(dir: Dir, path: string): Result<M, Metadata>;
  symlinkMetadata(dir: Dir, path: string): Result<M, Metadata>;
  /** A listing of the directory at `path`, with its own descriptor and cursor; a child of `dir`. */
  listDir(dir: Dir, path: string): Result<M, DirList>;
  /** The next entries of the listing, at most `max`; empty at the end. */
  next(list: DirList, max: number): Result<M, readonly DirEntry[]>;
  stat(file: File): Result<M, Metadata>;
  /** Reads at the file's position into `buffer`: the count, 0 at the end. Async: read into host memory and copied into `buffer` when the read completes (one extra copy; `buffer` is never detached). */
  read(file: File, buffer: Uint8Array): Result<M, number>;
  readAt(file: File, buffer: Uint8Array, offset: number): Result<M, number>;
  /** The rest of the file, at most `limit` bytes (`FileTooLarge` beyond it). */
  readToEnd(file: File, limit: number): Result<M, Uint8Array>;
  /** Writes at the file's position: the count taken. Async: copied at the call. */
  write(file: File, bytes: BytesLike): Result<M, number>;
  writeAt(file: File, bytes: BytesLike, offset: number): Result<M, number>;
  setLen(file: File, len: number): Result<M, void>;
  syncAll(file: File): Result<M, void>;
  syncData(file: File): Result<M, void>;
}

export interface FsVt {
  readonly Dir: HandleClass<Dir>;
  readonly File: HandleClass<File>;
  readonly DirList: HandleClass<DirList>;
  /** A directory below the embedder's root, with `access` (`PermissionDenied` above the ceiling; never downgraded). */
  root(path: string, access: Access): Dir;
  /** The same directory with less access (`PermissionDenied` when `access` is not a subset). Its own handle, disposed on its own. */
  restrict(dir: Dir, access: Access): Dir;
  access(handle: Dir | File): Access;
  readonly sync: FsOps<'sync'>;
  /** The operations running on `loop`. One table per loop: the same object on every call. */
  on(loop: Loop): FsOps<'async'>;
}

// ---------------------------------------------------------------------------------------------------------
// channel, isolate, snapshot
// ---------------------------------------------------------------------------------------------------------

export interface Message {
  /** The isolate that sent it (0: the first isolate). */
  readonly from: number;
  readonly data: unknown;
  readonly transfer: readonly (ArrayBuffer | Port)[];
}

export interface PortSink {
  message(message: Message): void;
  /** The peer closed, after everything it sent was delivered. */
  end(): void;
}

export interface ChannelVt {
  readonly Port: HandleClass<Port>;
  /** Two connected ports; `capacity` messages wait in each direction before `send` waits. */
  create(capacity: number): readonly [Port, Port];
  send(port: Port, data: unknown, transfer: readonly (ArrayBuffer | Port)[]): Promise<void>;
  /** Pull: the next message; `undefined` once the peer closed and everything was read. */
  recv(port: Port): Promise<Message | undefined>;
  subscribe(port: Port, sink: PortSink): void;
  unsubscribe(port: Port): void;
}

/** What a new isolate may do: data, checked against the creator's own ceiling. Nothing is inherited. */
export interface IsolateGrant {
  readonly fs: readonly { readonly path: string; readonly access: Access }[];
  readonly net: readonly { readonly rule: NetRule; readonly cidr: string; readonly ports: readonly (readonly [from: number, to: number])[] }[];
  /** Loops it may create. */
  readonly loops: number;
  /** Isolates it may create in turn. */
  readonly isolates: number;
  /** The extensions it gets, a subset of this isolate's own. */
  readonly extensions: readonly Extension[];
}

export interface IsolateOptions {
  /** The init module, resolved against `base` like a static import. */
  readonly init: string;
  /** The id of the module that resolves `init` (the creator's own id). */
  readonly base: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly grant: IsolateGrant;
  /** The second argument of its `main`: structured-cloned. */
  readonly data: unknown;
  readonly transfer: readonly (ArrayBuffer | Port)[];
  readonly snapshot: Snapshot | undefined;
}

export interface IsolateExit {
  readonly status: IsolateStatus;
  /** The stage a failed isolate failed in. */
  readonly stage: Stage | undefined;
  /** The failure, rebuilt in this isolate. */
  readonly error: OrigineError | undefined;
}

export interface IsolateVt {
  readonly Isolate: HandleClass<Isolate>;
  spawn(options: IsolateOptions): Isolate;
  id(isolate: Isolate): number;
  /** Interrupts running JavaScript. Idempotent. */
  terminate(isolate: Isolate): void;
  /** Resolves once it has ended, always with the same value. Never rejects. */
  exit(isolate: Isolate): Promise<IsolateExit>;
}

export interface SnapshotVt {
  readonly Snapshot: HandleClass<Snapshot>;
  /** Evaluates the graph of `init` (not its `main`) in a throwaway isolate on this thread and snapshots the heap. */
  create(init: string, base: string): Snapshot;
  /** The cache's file format; fits only this build, this init and these sources. */
  toBytes(snapshot: Snapshot): Uint8Array;
  fromBytes(bytes: Uint8Array, init: string, base: string): Snapshot;
}

// ---------------------------------------------------------------------------------------------------------
// graph, context (the descriptors, `Loader` and `Recipe`, are `origine:@std/graph`)
// ---------------------------------------------------------------------------------------------------------

export interface ContextOptions {
  /** Decides everything the realm can load. */
  readonly loader: Loader;
  readonly graph: Graph;
  /** Whether code in the realm may compile strings. */
  readonly codeGeneration: boolean;
  /** Scripts run before anything is imported; `values` are deep-frozen plain data and functions. */
  readonly preload: readonly { readonly source: string; readonly values: unknown }[];
}

export interface ContextVt {
  readonly Context: HandleClass<Context>;
  create(options: ContextOptions): Promise<Context>;
  /** Imports as a script's `import()` would, through the context's handler. */
  import(context: Context, specifier: string): Promise<ModuleReference>;
}

export interface GraphVt {
  readonly Graph: HandleClass<Graph>;
  readonly Module: HandleClass<ModuleReference>;
  create(): Graph;
  declare(graph: Graph, recipe: Recipe): ModuleReference;
  load(graph: Graph, reference: ModuleReference): Promise<void>;
  /** The static imports of a loaded module. */
  requests(graph: Graph, reference: ModuleReference): readonly { readonly specifier: string; readonly reference: ModuleReference }[];
  evaluate(graph: Graph, reference: ModuleReference, context: Context): Promise<void>;
  /** The live namespace, in the module's realm. This crosses the realm boundary. */
  exports(graph: Graph, reference: ModuleReference): Readonly<Record<string, unknown>>;
  stage(graph: Graph, reference: ModuleReference): Stage;
}

// ---------------------------------------------------------------------------------------------------------
// api
// ---------------------------------------------------------------------------------------------------------

/** Every permission a program has. Frozen; each namespace is always present (a missing feature throws when called). */
export interface Api {
  readonly host: HostVt;
  readonly stdio: StdioVt;
  readonly time: TimeVt;
  readonly random: RandomVt;
  readonly loop: LoopVt;
  readonly handle: HandleVt;
  readonly timer: TimerVt;
  readonly stream: StreamVt;
  readonly tcp: TcpVt;
  readonly udp: UdpVt;
  readonly tls: TlsVt;
  readonly quic: QuicVt;
  readonly h2: H2Vt;
  readonly h3: H3Vt;
  readonly http: HttpVt;
  readonly dns: DnsVt;
  readonly fs: FsVt;
  readonly channel: ChannelVt;
  readonly isolate: IsolateVt;
  readonly snapshot: SnapshotVt;
  readonly graph: GraphVt;
  readonly context: ContextVt;
}

/**
 * The entry point an init module exports. The program ends when the returned promise settles: with the number
 * it resolved (the exit code, 0 for `undefined`), or as a failure when it rejects. Nothing else keeps it alive.
 */
export type Main<Data = unknown> = (api: Api, data: Data) => void | number | Promise<void | number>;

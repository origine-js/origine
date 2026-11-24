// `api.d.ts`, one file per extension: Values that cross the vtable.
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { OrigineError } from 'origine:@std/errors';
import type { Alpn } from 'origine:@std/iana';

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
 * The native class of a handle kind, exposed in the namespace that makes it: `conn instanceof api.io.stream.Stream`,
 * `chunk instanceof api.io.stream.Lease`. It cannot be constructed or called (`TypeError`: instances come from the
 * table's functions). Its prototype holds the kind's dispose symbol and nothing else.
 */
export interface HandleClass<H> {
  readonly prototype: H;
  readonly name: string;
  [Symbol.hasInstance](value: unknown): value is H;
}

/**
 * A handle whose release takes a turn of the loop. Its only member is `[Symbol.asyncDispose]`:
 * `await using conn = api.net.tcp.socket(loop)`, or `await conn[Symbol.asyncDispose]()` where no scope fits.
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
/** Any byte stream: TCP, TLS, a QUIC stream, an HTTP body, a stdio pipe, or one backed by `api.io.stream.from`. */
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

/** Handles a loop owns: what `api.io.handle` takes. */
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

/** An ALPN protocol id: a registered one (`Alpn` of `origine:@std/iana`) or the application's own, which no registry lists. */
export type AlpnId = Alpn | (string & {});

/** An address prefix as plain data: 4 or 16 octets and the number of leading bits that count (the rest are 0). `IpNet` of `origine:@std/net` is one. */
export interface IpNet {
  readonly octets: Uint8Array;
  readonly prefix: number;
}

/** An RFC 9218 priority: `urgency` 0 (most urgent) to 7, and whether the response may be delivered incrementally. The native writes the field value. */
export interface Priority {
  readonly urgency: number;
  readonly incremental: boolean;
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

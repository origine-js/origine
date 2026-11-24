// `api.d.ts`, one file per extension: http: message level, native (client with pool, redirects and `fetch`; server) (`api.net.http`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Body, HttpVersion, Scheme, TlsVersion } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { Method, Status } from 'origine:@std/iana';
import type { Addr, BodyStream, BytesLike, Fields, HandleClass, HttpClient, HttpExchange, HttpServer, Loop, QuicEndpoint, Resolver, TcpListener, TlsIdentity, TlsRoots, TlsSessions } from './core.d.ts';
import type { QuicLimits } from './quic.d.ts';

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
  /** What a program sends: `Method.Get`. */
  readonly method: Method;
  /** An absolute `http:` or `https:` URL without userinfo. */
  readonly url: string;
  readonly fields: Fields;
  /** Bytes (resent after a 307 or 308), `Body.None`, or `Body.Stream` to write it through `api.net.http.body` (a 307 or 308 then rejects `head` with `Unsupported`: a streamed body cannot be resent). */
  readonly body: BytesLike | Body;
}

export interface HttpResponseHead {
  /** As received: any integer from 100 to 599 may arrive, so this is not narrowed to `Status`. */
  readonly status: number;
  readonly fields: Fields;
  readonly version: HttpVersion;
  /** The URL of the last hop. */
  readonly url: string;
  readonly redirects: number;
}

export interface HttpRequestHead {
  /** As received: any token may arrive, so this is not narrowed to `Method`. */
  readonly method: string;
  readonly scheme: Scheme;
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
 * A body is an `api.io.stream` handle, so it is read with leases and its flow control is the stream's window.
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
  /** Queues the response head. Write the body through `api.net.http.body`, end it with `shutdown(Shutdown.Write)`. */
  respond(exchange: HttpExchange, status: Status, fields: Fields): void;
  /** Queues trailing fields; call it before ending the body. */
  sendTrailers(exchange: HttpExchange, fields: Fields): void;
  /** Stops accepting and lets requests in flight finish (GOAWAY). */
  drain(server: HttpServer): Promise<void>;
}

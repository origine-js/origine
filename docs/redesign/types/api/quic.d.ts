// `api.d.ts`, one file per extension: quic (`api.net.quic`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Direction, QuicClose } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { Addr, AlpnId, BytesLike, DataEvent, HandleClass, Lease, Loop, QuicClientConfig, QuicConn, QuicEndpoint, QuicServerConfig, QuicStream, UdpSocket } from './core.d.ts';
import type { TlsClientOptions, TlsServerOptions } from './tls.d.ts';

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
  readonly alpn: AlpnId;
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
  /** Opens a stream; waits while the peer's stream limit is reached. Read and write it with `api.io.stream`. */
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

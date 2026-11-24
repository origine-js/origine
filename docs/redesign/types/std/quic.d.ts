// `origine:@std/quic`: QUIC endpoints, connections and streams. Pure JS over `api.net.quic` and `api.io.stream`.

import type {
  DataEvent,
  Lease,
  QuicClientConfig,
  QuicCloseInfo,
  QuicConn,
  QuicEndpoint as QuicEndpointHandle,
  QuicInfo,
  QuicLimits,
  QuicPath,
  QuicServerConfig,
} from '../api.d.ts';
import type { Direction } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { Loop, Resource, Subscription } from 'origine:@std/loop';
import type { SocketAddr, UdpSocket } from 'origine:@std/net';
import type { Stream } from 'origine:@std/stream';

/** A QUIC stream is a byte stream: read and write it like any other. */
export declare class QuicStream extends Stream<'quic'> {
  private constructor();
  readonly id: number;
  readonly direction: Direction;
  /** RESET_STREAM with an application error code. */
  reset(code: number): void;
  /** STOP_SENDING with an application error code. */
  stop(code: number): void;
}

export interface ConnectionHandlers {
  stream(stream: QuicStream): void;
  closed(info: QuicCloseInfo): void;
}

/** The datagram read side, independent of the streams. */
export interface DatagramHandlers {
  datagram(event: DataEvent): void;
}

export declare class QuicConnection extends Resource<QuicConn> {
  private constructor();
  readonly info: QuicInfo;
  readonly paths: readonly QuicPath[];
  open(direction: Direction): Promise<QuicStream>;
  /** Pull: the next stream the peer opened. */
  accept(): Promise<QuicStream>;
  /** Event: the streams the peer opens. */
  subscribe(handlers: ConnectionHandlers): Subscription;
  /** Event: received datagrams (their own read side: streams may be pulled meanwhile). */
  subscribeDatagrams(handlers: DatagramHandlers): Subscription;
  /** The largest datagram the peer accepts; 0 when datagrams are off. */
  readonly datagramLimit: number;
  sendDatagram(bytes: ArrayBuffer | ArrayBufferView): number;
  recvDatagram(): Promise<Lease>;
  /** Sends CONNECTION_CLOSE with an application code. The connection is still to be disposed. */
  end(code: number, reason: string): Promise<void>;
  /** Resolves when the connection ended, however it ended. */
  readonly ended: Promise<QuicCloseInfo>;
}

export interface EndpointHandlers {
  connection(connection: QuicConnection): void;
  error(error: OrigineError): void;
}

export interface QuicConnect {
  readonly to: SocketAddr;
  readonly servername: string;
  /** The attached socket to send from: the id `attach` returned. */
  readonly via: number;
  readonly limits: QuicLimits;
  /** Milliseconds before the handshake is cancelled (`TimedOut`). */
  readonly timeout?: number;
}

export declare class QuicEndpoint extends Resource<QuicEndpointHandle> {
  private constructor();
  static create(loop: Loop): QuicEndpoint;
  /** Consumes a UDP socket and returns its id on this endpoint (for `QuicConnect.via`). */
  attach(socket: UdpSocket): number;
  /** The local address of an attached socket. */
  socketAddr(id: number): SocketAddr;
  /** Starts accepting with `config`. */
  serve(config: QuicServerConfig, limits: QuicLimits): void;
  /** Pull: the next connection whose handshake finished. */
  accept(): Promise<QuicConnection>;
  subscribe(handlers: EndpointHandlers): Subscription;
  /** Connects and runs the handshake. */
  connect(config: QuicClientConfig, options: QuicConnect): Promise<QuicConnection>;
}

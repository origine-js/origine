// `api.d.ts`, one file per extension: tcp, udp (`api.net`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { OrigineError } from 'origine:@std/errors';
import type { Addr, BytesLike, DatagramEvent, HandleClass, Lease, Loop, TcpListener, TcpStream, UdpSocket } from './core.d.ts';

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
  /** Connects (`connect` rules; `PermissionDenied` with the address as `subject`). Cancel it with `api.io.handle.cancel` or by disposing the socket. */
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

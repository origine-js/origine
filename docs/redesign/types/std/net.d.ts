// `origine:@std/net`: addresses (plain values) and the TCP and UDP wrappers, in Rust's vocabulary.
// Pure JS: the wrappers call `loop.api.tcp`, `loop.api.udp` and `loop.api.stream`.

import type { Datagram, DatagramEvent, TcpListener as TcpListenerHandle, UdpOptions, UdpSocket as UdpSocketHandle } from '../api.d.ts';
import type { Family } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { Loop, Resource, Subscription } from 'origine:@std/loop';
import type { Stream } from 'origine:@std/stream';

/** An IP address, v4 or v6. Built by named constructors that validate; frozen. */
export declare class IpAddr {
  private constructor();
  static v4(a: number, b: number, c: number, d: number): IpAddr;
  static v6(...segments: number[]): IpAddr;
  static fromOctets(octets: Uint8Array): IpAddr;
  /** `1.2.3.4` or `::1`. A name is not an address: `TypeError`. */
  static parse(text: string): IpAddr;
  static loopback(family: Exclude<Family, 'any'>): IpAddr;
  static unspecified(family: Exclude<Family, 'any'>): IpAddr;
  readonly family: Exclude<Family, 'any'>;
  readonly octets: Uint8Array;
  isLoopback(): boolean;
  isPrivate(): boolean;
  /** `::ffff:a.b.c.d` becomes `a.b.c.d`. Permission checks use it. */
  toCanonical(): IpAddr;
  equals(other: unknown): boolean;
  toString(): string;
}

/** An address and a port: what the vtable takes as an `Addr`. */
export declare class SocketAddr {
  private constructor();
  static new(ip: IpAddr, port: number, scope?: number): SocketAddr;
  /** `1.2.3.4:53` or `[::1]:853`. */
  static parse(text: string): SocketAddr;
  readonly ip: IpAddr;
  readonly octets: Uint8Array;
  readonly port: number;
  readonly scope: number;
  equals(other: unknown): boolean;
  toString(): string;
}

export interface ConnectOptions {
  /** The local address to connect from. */
  readonly local?: SocketAddr;
  readonly nodelay?: boolean;
  /** Milliseconds before the attempt is cancelled and rejects `TimedOut`; absent waits for the OS. */
  readonly timeout?: number;
}

export declare class TcpStream extends Stream<'tcp'> {
  private constructor();
  /** Makes a socket, connects it and resolves the stream; a failed attempt disposes the socket. */
  static connect(loop: Loop, remote: SocketAddr, options?: ConnectOptions): Promise<TcpStream>;
  readonly local: SocketAddr;
  readonly peer: SocketAddr;
}

export interface ListenerHandlers {
  connection(stream: TcpStream): void;
  error(error: OrigineError): void;
}

export declare class TcpListener extends Resource<TcpListenerHandle> implements AsyncIterable<TcpStream> {
  private constructor();
  /** Binds and listens. `backlog` is required: it is a capacity the caller chooses. */
  static bind(loop: Loop, local: SocketAddr, options: { readonly backlog: number }): TcpListener;
  readonly local: SocketAddr;
  /** Pull: the next connection. */
  accept(): Promise<TcpStream>;
  /** Event: connections go to `handlers.connection`. */
  subscribe(handlers: ListenerHandlers): Subscription;
  [Symbol.asyncIterator](): AsyncIterableIterator<TcpStream>;
}

export interface DatagramHandlers {
  datagram(event: DatagramEvent): void;
  error(error: OrigineError): void;
}

export declare class UdpSocket extends Resource<UdpSocketHandle> {
  private constructor();
  static bind(loop: Loop, local: SocketAddr, options: UdpOptions): UdpSocket;
  readonly local: SocketAddr;
  connect(remote: SocketAddr): void;
  /** One datagram: its length, or 0 when the send queue is full (drop it, or await `writable()` and retry). */
  send(bytes: ArrayBuffer | ArrayBufferView, to?: SocketAddr): number;
  writable(): Promise<void>;
  /** Pull: the next datagram. `datagram.data` is a lease: dispose it. */
  recv(max: number): Promise<Datagram>;
  subscribe(handlers: DatagramHandlers): Subscription;
}

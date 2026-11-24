// `api.d.ts`, one file per extension: tls (`api.net.tls`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { TlsVersion } from 'origine:@std/abi';
import type { AlpnId, HandleClass, Stream, TlsClientConfig, TlsIdentity, TlsRoots, TlsServerConfig, TlsSessions, TlsStream } from './core.d.ts';

export interface TlsClientOptions {
  /** There is no default trust. */
  readonly roots: TlsRoots;
  /** ALPN ids in preference order (`Alpn` has the registered ones, a private id is a string of the program's own); `[]` offers none. */
  readonly alpn: readonly AlpnId[];
  readonly versions: readonly TlsVersion[];
  readonly identity?: TlsIdentity;
  /** Without it no session is resumed. */
  readonly sessions?: TlsSessions;
}

export interface TlsServerOptions {
  /** The first one valid for the client's SNI name is used, else the first. */
  readonly identities: readonly TlsIdentity[];
  readonly alpn: readonly AlpnId[];
  readonly versions: readonly TlsVersion[];
  /** Roots a client certificate must chain to; `undefined` asks for none. */
  readonly clientRoots: TlsRoots | undefined;
  /** Session tickets issued per connection; 0 issues none, so nothing resumes. */
  readonly tickets: number;
}

export interface TlsInfo {
  readonly alpn: AlpnId | undefined;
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

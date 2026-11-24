// `origine:@std/tls`: TLS over any stream. Pure JS over `api.net.tls`. Roots, identities and session caches are made
// with the vtable directly (`api.net.tls.bundledRoots()`, `api.net.tls.identityFromPem(...)`): a wrapper would add nothing.

import type { Api, TlsClientOptions, TlsInfo, TlsServerOptions } from '../api.d.ts';
import type { Stream } from 'origine:@std/stream';

export declare class TlsStream extends Stream<'tls'> {
  private constructor();
  /** What the handshake settled. */
  readonly info: TlsInfo;
}

/** An immutable client configuration. */
export declare class TlsConnector {
  private constructor();
  static create(api: Api, options: TlsClientOptions): TlsConnector;
  /**
   * Wraps `under` and runs the handshake. `under` is consumed: it is disposed with the TLS stream, also when the
   * handshake fails. `timeout` (milliseconds) cancels a handshake that takes longer (`TimedOut`).
   */
  connect(under: Stream, servername: string, options?: { readonly timeout?: number }): Promise<TlsStream>;
}

/** An immutable server configuration. */
export declare class TlsAcceptor {
  private constructor();
  static create(api: Api, options: TlsServerOptions): TlsAcceptor;
  accept(under: Stream, options?: { readonly timeout?: number }): Promise<TlsStream>;
}

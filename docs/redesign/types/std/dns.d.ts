// `origine:@std/dns`: server descriptions (plain data), public presets (data) and the resolver wrapper.
// Pure JS over `api.net.dns`. A preset is never a default: a resolver always names its servers.

import type { DnsRecord, DnsServer, Resolver as ResolverHandle, ResolverOptions } from '../api.d.ts';
import type { Family } from 'origine:@std/abi';
import type { RecordType } from 'origine:@std/iana';
import type { Loop, Resource } from 'origine:@std/loop';
import type { IpAddr, SocketAddr } from 'origine:@std/net';

/** Builders of the `DnsServer` record. An `IpAddr` gets the transport's port from `Port` of `origine:@std/iana`. */
export declare const Server: {
  udp(addrs: readonly (IpAddr | SocketAddr)[]): DnsServer;
  tcp(addrs: readonly (IpAddr | SocketAddr)[]): DnsServer;
  /** DNS over TLS; `name` is what the certificate must be valid for. */
  tls(name: string, addrs: readonly (IpAddr | SocketAddr)[]): DnsServer;
  /** DNS over HTTPS (RFC 8484) at `url`. */
  https(url: string, addrs: readonly (IpAddr | SocketAddr)[]): DnsServer;
  /** DNS over QUIC (RFC 9250). */
  quic(name: string, addrs: readonly (IpAddr | SocketAddr)[]): DnsServer;
};

export interface Preset {
  readonly name: string;
  readonly addrs: readonly IpAddr[];
  readonly udp: DnsServer;
  readonly tcp: DnsServer;
  readonly tls: DnsServer;
  readonly https: DnsServer;
}

/** Public resolvers, as data. The filtering ones change answers on purpose. */
export declare const presets: {
  readonly cloudflare: Preset;
  readonly cloudflareMalware: Preset;
  readonly cloudflareFamily: Preset;
  readonly adguard: Preset;
  readonly google: Preset;
  readonly quad9: Preset;
};

export declare class Resolver extends Resource<ResolverHandle> {
  private constructor();
  static create(loop: Loop, options: ResolverOptions): Resolver;
  /** The addresses of `name`; an IP literal is itself. */
  lookup(name: string, family: Family): Promise<readonly IpAddr[]>;
  query(name: string, type: RecordType): Promise<readonly DnsRecord[]>;
}

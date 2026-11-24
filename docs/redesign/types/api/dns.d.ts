// `api.d.ts`, one file per extension: dns (`api.net.dns`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { DnsTransport, Dnssec, Family } from 'origine:@std/abi';
import type { RecordType } from 'origine:@std/iana';
import type { Addr, HandleClass, Loop, Resolver, TlsRoots } from './core.d.ts';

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

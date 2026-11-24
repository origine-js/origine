// The high-level client: one native call per request. Pooling, protocol selection, redirects and framing never
// enter JS. Every policy is stated: trust, resolver, limits, pool, redirects.
import type { Main } from '../types/api.d.ts';
import { Dnssec, HttpVersion, TlsVersion } from 'origine:@std/abi';
import { Console } from 'origine:@std/console';
import { presets, Resolver } from 'origine:@std/dns';
import { Client } from 'origine:@std/http';
import { Status } from 'origine:@std/iana';
import { Loop } from 'origine:@std/loop';

const KIB = 1024;
const MIB = 1024 * KIB;
const SECOND = 1000;

export const main: Main = async api => {
  const console = Console.create(api);
  await using loop = Loop.create(api);
  const roots = api.net.tls.bundledRoots();

  await using resolver = Resolver.create(loop, {
    servers: [presets.cloudflare.tls],
    hosts: [],
    search: [],
    roots,
    dnssec: Dnssec.Off,
    timeout: 2 * SECOND,
    tries: 2,
    cache: undefined,
  });

  await using client = Client.create(loop, {
    versions: [HttpVersion.H2], // HTTP/1.1 is an optional extension and is not asked for here
    tls: { roots, versions: [TlsVersion.V13] },
    quic: undefined,
    resolver: resolver.handle,
    limits: { headers: 64 * KIB, window: MIB, connection: 4 * MIB, streams: 100 },
    pool: { limit: 16, perOrigin: 4, idle: 30 * SECOND, queue: 64 },
    redirect: { limit: 5, strip: ['authorization', 'cookie'] },
    connectTimeout: 10 * SECOND,
  });

  await using response = await client.fetch('https://example.org/', { timeout: 15 * SECOND });
  if (response.status !== Status.Ok) return 1;
  console.log(response.version, response.headers.get('content-type'));
  console.log(await response.text(MIB));
};

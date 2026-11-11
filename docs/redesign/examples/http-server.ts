// The high-level server: requests arrive as exchanges whose bodies are ordinary streams.
import type { Main } from '../types/api.d.ts';
import { HttpVersion } from 'origine:@std/abi';
import { Server } from 'origine:@std/http';
import { Method, Status } from 'origine:@std/iana';
import { Loop } from 'origine:@std/loop';
import { IpAddr, SocketAddr, TcpListener } from 'origine:@std/net';
import { encodeUtf8 } from 'origine:@std/text';

const KIB = 1024;
const PORT = 8080;
const HELLO = encodeUtf8('hello\n');

export const main: Main = async api => {
  await using loop = Loop.create(api);
  const listener = TcpListener.bind(loop, SocketAddr.new(IpAddr.loopback('v4'), PORT), { backlog: 128 });
  await using server = Server.create(loop, {
    listeners: [listener.handle], // consumed: the server owns it now
    quic: undefined,
    tls: undefined, // cleartext: prior-knowledge h2c
    versions: [HttpVersion.H2],
    limits: { headers: 16 * KIB, window: 64 * KIB, connection: 1024 * KIB, streams: 100 },
  });

  for await (const exchange of server) {
    await using request = exchange;
    if (request.request.method !== Method.Get) {
      await request.send(Status.BadRequest, [], new Uint8Array());
      continue;
    }
    await request.send(Status.Ok, [['content-type', 'text/plain']], HELLO);
  }
};

// QUIC: an endpoint consumes UDP sockets; connections carry streams, and a QUIC stream is a stream like any other.
import type { Api, QuicLimits } from '../types/api.d.ts';
import { Direction, Shutdown } from 'origine:@std/abi';
import { QuicError } from 'origine:@std/iana';
import { Loop } from 'origine:@std/loop';
import { IpAddr, SocketAddr, UdpSocket } from 'origine:@std/net';
import { QuicEndpoint } from 'origine:@std/quic';
import { decodeUtf8, encodeUtf8 } from 'origine:@std/text';

const MIB = 1 << 20;
const ALPN_ECHO = 'echo'; // this program's own ALPN id
const LIMITS: QuicLimits = { streams: { bidi: 16, uni: 0 }, window: { stream: MIB, connection: 4 * MIB }, send: MIB, idle: 30_000, datagram: 0, datagrams: 0 };
const UDP = { send: MIB, window: 4 * MIB, chunk: 1500 };

export async function roundTrip(api: Api, loop: Loop, server: SocketAddr): Promise<string> {
  await using endpoint = QuicEndpoint.create(loop);
  const via = endpoint.attach(UdpSocket.bind(loop, SocketAddr.new(IpAddr.unspecified('v4'), 0), UDP));
  const config = api.net.quic.clientConfig({ roots: api.net.tls.bundledRoots(), alpn: [ALPN_ECHO] });

  const conn = await endpoint.connect(config, { to: server, servername: 'localhost', via, limits: LIMITS, timeout: 5000 });
  const stream = await conn.open(Direction.Bidi);
  await stream.writeAll(encodeUtf8('ping'));
  await stream.shutdown(Shutdown.Write); // FIN

  using reader = stream.reader();
  const reply = decodeUtf8(await reader.readToEnd(MIB));
  await conn.end(QuicError.NO_ERROR, 'done'); // CONNECTION_CLOSE
  return reply; // the endpoint, its socket and the connection are disposed by `await using`
}

// A TCP echo server, pull mode: the program asks for each connection and each chunk.
import type { Main } from '../types/api.d.ts';
import { Shutdown } from 'origine:@std/abi';
import { Console } from 'origine:@std/console';
import { Loop } from 'origine:@std/loop';
import { IpAddr, SocketAddr, TcpListener, type TcpStream } from 'origine:@std/net';

const BACKLOG = 128;
const ANY_PORT = 0;

async function echo(stream: TcpStream): Promise<void> {
  await using conn = stream; // disposed when this function returns, whatever happens
  using reader = conn.reader(); // the read side, taken for pulling
  for await (using chunk of reader) {
    // `chunk` is a lease: disposing it (end of this iteration) returns its bytes to the receive window
    await conn.writeAll(chunk);
  }
  await conn.shutdown(Shutdown.Write);
}

export const main: Main = async api => {
  const console = Console.create(api);
  await using loop = Loop.create(api);
  await using listener = TcpListener.bind(loop, SocketAddr.new(IpAddr.loopback('v4'), ANY_PORT), { backlog: BACKLOG });
  console.log(`listening on ${listener.local}`);
  for await (const stream of listener) void echo(stream);
};

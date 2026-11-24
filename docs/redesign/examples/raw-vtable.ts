// The vtable with no wrapper at all: what `origine:@std/*` is written in, and what a program that wants no
// allocation per operation writes. Every function takes its handle first. A handle carries `[Symbol.asyncDispose]`
// (or `[Symbol.dispose]`) and that is its only release: no table has a `close`.
import type { Main } from '../types/api.d.ts';
import { Shutdown } from 'origine:@std/abi';

const CHUNK = 16 * 1024;
const LOOPBACK = Object.freeze({ octets: Uint8Array.of(127, 0, 0, 1), port: 7000, scope: 0 });

const CONNECT_TIMEOUT = 3000;
const ONCE = 0;
const EXIT_OK = 0;
const EXIT_EMPTY = 1;

export const main: Main = async ({ io: { loop: loops, stream, handle, timer }, net: { tcp } }) => {
  await using loop = loops.create(); // disposed last: disposes whatever is still open on it
  await using conn = tcp.socket(loop);
  await using watchdog = timer.create(loop);

  // A connect with a deadline: the timer cancels the socket's pending operation, visibly.
  timer.arm(watchdog, { fire: () => void handle.cancel(conn) }, CONNECT_TIMEOUT, ONCE);
  await tcp.connect(conn, LOOPBACK);
  timer.disarm(watchdog);

  stream.write(conn, Uint8Array.of(0x68, 0x69));
  await stream.shutdown(conn, Shutdown.Write);
  let total = 0;
  for (;;) {
    using chunk = await stream.read(conn, CHUNK); // a lease: disposed at the end of each iteration
    if (chunk === undefined) break;
    total += chunk.length;
  }
  return total > 0 ? EXIT_OK : EXIT_EMPTY;
};

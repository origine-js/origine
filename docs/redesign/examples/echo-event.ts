// The same server, event mode: the loop pushes to handler tables. Nothing keeps the program alive by itself:
// the listener is ref'd explicitly and `loop.run()` waits for it. A handler has no scope to hang `using` on, so it
// calls the dispose method itself; there is no other spelling.
import type { Main } from '../types/api.d.ts';
import { Shutdown } from 'origine:@std/abi';
import { Console } from 'origine:@std/console';
import { format } from 'origine:@std/errors';
import { Loop } from 'origine:@std/loop';
import { IpAddr, SocketAddr, TcpListener } from 'origine:@std/net';

const BACKLOG = 128;
const PORT = 7000;

export const main: Main = async api => {
  const console = Console.create(api);
  await using loop = Loop.create(api);
  const listener = TcpListener.bind(loop, SocketAddr.new(IpAddr.loopback('v4'), PORT), { backlog: BACKLOG });

  listener.subscribe({
    connection(conn) {
      conn.subscribe({
        data(event) {
          using chunk = event.buffer(); // take the chunk; without this call it is recycled when the handler returns
          conn.write(chunk); // copies what fits; a real server checks the count and waits for `writable`
        },
        end() {
          void conn.shutdown(Shutdown.Write).then(() => conn[Symbol.asyncDispose]());
        },
        error(error) {
          console.error(format(error));
          void conn[Symbol.asyncDispose]();
        },
      });
    },
    error(error) {
      console.error(format(error));
      void listener[Symbol.asyncDispose](); // disposing drops the ref, so `run()` resolves
    },
  });

  listener.ref(); // "keep serving": the only thing `run()` waits for
  await loop.run();
};

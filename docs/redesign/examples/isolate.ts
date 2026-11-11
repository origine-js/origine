// An isolate gets exactly what its grant says. It talks to its creator through a port passed in `data`.
import type { Api } from '../types/api.d.ts';
import { Access, ErrorKind, Extension, type Op } from 'origine:@std/abi';
import { OrigineError } from 'origine:@std/errors';
import { channel, Isolate, none } from 'origine:@std/isolate';

const CAPACITY = 16;
const WORKER = './worker.ts';
const OP_RESIZE: Op = 'worker.resize'; // this program's own operation name, for its own errors

export async function resize(api: Api, base: string, image: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const [here, there] = channel(api, CAPACITY);
  using port = here;
  const worker = Isolate.spawn(api, {
    init: WORKER,
    base, // resolved like a static import of `base`, not against the working directory
    grant: { ...none, fs: [{ path: 'cache', access: Access.ReadWrite }], extensions: [Extension.Fs] }, // one directory, one extension
    data: { port: there.handle },
    transfer: [there],
  });

  await port.send(image.buffer, [image.buffer]); // moved, not copied
  const reply = await port.recv();
  const exit = await worker.exit(); // never rejects
  if (exit.error !== undefined) throw exit.error; // the worker's own failure, with its stage in `exit.stage`
  if (reply === undefined) throw OrigineError.of(ErrorKind.UnexpectedEof, OP_RESIZE); // it closed without answering
  return new Uint8Array(reply.data as ArrayBuffer);
}

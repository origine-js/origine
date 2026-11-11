// Files. A `Dir` handle is the authority; the same wrapper runs blocking or on a loop.
import type { Api, Dir } from '../types/api.d.ts';
import { Access, ErrorKind } from 'origine:@std/abi';
import { OrigineError } from 'origine:@std/errors';
import { Fs } from 'origine:@std/fs';
import type { Loop } from 'origine:@std/loop';

const MIB = 1 << 20;
const CONFIG = 'config.json';

/** Blocking, for start-up code. */
export function readConfig(api: Api): string | undefined {
  const root: Dir = api.fs.root('etc', Access.Read); // read-only, below the embedder's root
  using fs = Fs.sync(api, root);
  try {
    return fs.readToString(CONFIG, MIB);
  } catch (error) {
    if (OrigineError.is(error, ErrorKind.NotFound)) return undefined; // a missing file is an answer here
    throw error;
  }
}

/** On a loop, for a server. */
export async function appendLog(api: Api, loop: Loop, line: string): Promise<void> {
  await using fs = Fs.on(loop, api.fs.root('var/log', Access.Write)); // write-only: it cannot read the log back
  await using file = await fs.openWith('app.log', { read: false, write: true, create: true, createNew: false, truncate: false, append: true });
  await file.writeAll(line);
  await file.syncData();
}

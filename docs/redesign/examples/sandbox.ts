// `api` is data, so authority is narrowed in userland: build another table and hand it on.
import type { Api, FsOps } from '../types/api.d.ts';
import { Access } from 'origine:@std/abi';
import { deny, override } from 'origine:@std/api';
import { byExtension, CodeCache, files, Loader, relative, Retain, std } from 'origine:@std/graph';
import { ts } from 'origine:@std/transformer/oxc';

const ENTRY = './main.ts';
const PRELOAD = '(values) => { globalThis.api = values.api; }';

/** A copy of an fs table that counts opens: any object of the table's shape is a table. */
function counting(ops: FsOps<'sync'>, count: { opens: number }): FsOps<'sync'> {
  return Object.freeze({
    ...ops,
    openFile(dir, path, options) {
      count.opens += 1;
      return ops.openFile(dir, path, options);
    },
  } satisfies FsOps<'sync'>);
}

export async function runPlugin(api: Api): Promise<number> {
  const count = { opens: 0 };
  // What the plugin gets: no network, no isolates, and a file table that is watched.
  const narrowed = override(deny(api, ['net.tcp', 'net.udp', 'net.quic', 'net.http', 'net.dns', 'isolate']), {
    fs: Object.freeze({ ...api.fs, sync: counting(api.fs.sync, count) }),
  });

  using source = api.fs.root('plugins/demo', Access.Read); // disposed when this function returns
  const loader = Loader.create({
    stages: [
      relative(),
      std({ include: ['abi', 'errors', 'text', 'fs'] }), // the plugin may import these and nothing else of std
      files({ ops: api.fs.sync, dir: source, transform: byExtension({ '.ts': ts() }) }),
    ],
    codeCache: CodeCache.none(),
    retain: Retain.Used,
  });

  using graph = api.graph.create();
  using context = await api.graph.context.create({
    loader,
    graph,
    codeGeneration: false,
    preload: [{ source: PRELOAD, values: { api: narrowed } }],
  });
  await api.graph.context.import(context, ENTRY);
  return count.opens; // the context, the graph and the directory are disposed here, in reverse order
}

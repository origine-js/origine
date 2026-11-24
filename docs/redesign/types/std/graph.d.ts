// `origine:@std/graph`: what a realm may load, as data. Pure JS: these are validated, frozen descriptors that
// `api.graph.context` and `api.graph` take. One module replaces `graph/module`, `graph/resolve`, `graph/resolve/layers`,
// `graph/import`, `graph/providers` and `graph/cache`.
//
// The model: a `Loader` is an ordered list of stages. A stage may `resolve` (specifier to id) and may `load`
// (id to a verdict). The first stage that answers wins; a stage that has nothing to say answers `undefined`
// (resolve) or `Verdict.next()` (load). The end of the list is `NotFound`, naming the id nobody answered.
// There is no separate maker, hook list, resolver layering or `missing: 'skip' | 'abort'`.

import type { Dir, FsOps, ModuleReference } from '../api.d.ts';
import type { ErrorKind, FsMode } from 'origine:@std/abi';

declare const descriptor: unique symbol;

/** A stage, transformer or cache implemented by the host: it runs natively and never enters JS. */
export interface Native<K extends string> {
  readonly [descriptor]: K;
}

export interface ResolveRequest {
  readonly specifier: string;
  /** The id of the importing module; `undefined` for an import from a script or `api.graph.context.import`. */
  readonly referrer: string | undefined;
  readonly attributes: Readonly<Record<string, string>>;
}

/** Turns source text into JavaScript: a host descriptor (`origine:@std/transformer/oxc`) or a function run in the creating realm. */
export type Transformer = Native<'transformer'> | ((text: string, id: string) => string | Promise<string>);

/** Names the transformer by the id's extension, explicitly: an id with an extension that is not listed is not transformed. */
export declare function byExtension(table: Readonly<Record<string, Transformer>>): Transformer;

export interface SourceOptions {
  /** Applied to this source. */
  readonly transform?: Transformer;
  /** The loader that answers this module's own imports; the current one when absent. */
  readonly loader?: Loader;
}

export declare const VerdictKind: {
  readonly Next: 'next';
  readonly Source: 'source';
  readonly Link: 'link';
  readonly Exports: 'exports';
  readonly Reject: 'reject';
};

export type Verdict =
  | { readonly kind: typeof VerdictKind.Next }
  | { readonly kind: typeof VerdictKind.Source; readonly text: string; readonly options: SourceOptions }
  | { readonly kind: typeof VerdictKind.Link; readonly reference: ModuleReference }
  | { readonly kind: typeof VerdictKind.Exports; readonly values: Readonly<Record<string, unknown>> }
  | { readonly kind: typeof VerdictKind.Reject; readonly error: ErrorKind };

export declare const Verdict: {
  /** This stage does not provide the id. */
  next(): Verdict;
  /** A fresh module of `text` in the importing realm. */
  source(text: string, options?: SourceOptions): Verdict;
  /** Another realm's evaluated module itself: live bindings, that realm's objects. Crosses the realm boundary. */
  link(reference: ModuleReference): Verdict;
  /** A synthetic module whose namespace is `values`, shared as they are (copy with `snapshot` first to hand over data). */
  exports(values: Readonly<Record<string, unknown>>): Verdict;
  /** Fails the import with `kind`; the importer sees a `ModuleError` of that kind. */
  reject(kind: ErrorKind): Verdict;
};

/** A stage written in JS. Its functions run in the creating realm, from a microtask, never on the importer's stack. */
export interface JsStage {
  resolve?(request: ResolveRequest): string | undefined | Promise<string | undefined>;
  load?(id: string, request: ResolveRequest): Verdict | Promise<Verdict>;
}

export type Stage = Native<'stage'> | JsStage;

/** Resolves `./` and `../` against the referrer. */
export declare function relative(): Native<'stage'>;

/** Resolves bare specifiers through an import map. */
export declare function importMap(map: { readonly imports: Readonly<Record<string, string>>; readonly scopes?: Readonly<Record<string, Readonly<Record<string, string>>>> }): Native<'stage'>;

/**
 * Resolves and serves `origine:@std/*`. `include` is required and lists the modules by name; it can only narrow
 * what the creating realm may import. Only this stage can produce an `origine:` id.
 */
export declare function std(options: { readonly include: readonly string[] }): Native<'stage'>;

/**
 * Serves ids that are paths below `dir`, read through `ops` (`api.fs.sync` or `api.fs.on(loop)`): native, no JS
 * per import. `transform` is applied to what it reads. A path it does not have is the next stage's.
 */
export declare function files(options: { readonly ops: FsOps<FsMode>; readonly dir: Dir; readonly transform?: Transformer }): Native<'stage'>;

/** Serves `.json` files below `dir` as modules with a default export (import attribute `type: 'json'`). */
export declare function json(options: { readonly ops: FsOps<FsMode>; readonly dir: Dir }): Native<'stage'>;

/** Where compiled code is kept between runs. */
export type CodeCache = Native<'code-cache'>;
export declare const CodeCache: {
  none(): CodeCache;
  /** In memory, for the life of the graph, at most `limit` bytes. */
  memory(limit: number): CodeCache;
  /** One file per distinct source below `dir` (a sync table: V8 asks while it compiles). */
  dir(options: { readonly ops: FsOps<'sync'>; readonly dir: Dir }): CodeCache;
};

/** How a context's module table keeps modules. */
export declare const Retain: { readonly All: 'all'; readonly Used: 'used' };
export type Retain = (typeof Retain)[keyof typeof Retain];

export interface LoaderOptions {
  readonly stages: readonly Stage[];
  readonly codeCache: CodeCache;
  readonly retain: Retain;
  /** The plain data that becomes `import.meta` of a module (run when the module is made). */
  readonly meta?: (id: string) => Readonly<Record<string, unknown>>;
}

/** An immutable loader. A context's module table is its own: two contexts never share a module unless a stage says `Verdict.link`. */
export interface Loader extends Native<'loader'> {
  /** Which stages run natively: a loader whose plan is all native never calls into JS. */
  readonly plan: readonly { readonly stage: number; readonly native: boolean }[];
}
export declare const Loader: {
  create(options: LoaderOptions): Loader;
};

/** A module to declare in a graph: a name, its source and the loader that answers its imports. Reads nothing. */
export interface Recipe extends Native<'recipe'> {
  readonly name: string;
}
export declare const Recipe: {
  /** From text. */
  text(name: string, text: string, loader: Loader, options?: SourceOptions): Recipe;
  /** From a file below `dir`, read when the module is loaded. */
  file(name: string, path: string, source: { readonly ops: FsOps<FsMode>; readonly dir: Dir }, loader: Loader, options?: SourceOptions): Recipe;
};

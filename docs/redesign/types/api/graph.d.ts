// `api.d.ts`, one file per extension: graph, with its context (`api.graph`; the descriptors, `Loader` and `Recipe`, are `origine:@std/graph`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Stage } from 'origine:@std/abi';
import type { Loader, Recipe } from 'origine:@std/graph';
import type { Context, Graph, HandleClass, ModuleReference } from './core.d.ts';

export interface ContextOptions {
  /** Decides everything the realm can load. */
  readonly loader: Loader;
  readonly graph: Graph;
  /** Whether code in the realm may compile strings. */
  readonly codeGeneration: boolean;
  /** Scripts run before anything is imported; `values` are deep-frozen plain data and functions. */
  readonly preload: readonly { readonly source: string; readonly values: unknown }[];
}

export interface ContextVt {
  readonly Context: HandleClass<Context>;
  create(options: ContextOptions): Promise<Context>;
  /** Imports as a script's `import()` would, through the context's handler. */
  import(context: Context, specifier: string): Promise<ModuleReference>;
}

export interface GraphVt {
  /** Realms that run a graph's modules (`api.graph.context`). */
  readonly context: ContextVt;
  readonly Graph: HandleClass<Graph>;
  readonly Module: HandleClass<ModuleReference>;
  create(): Graph;
  declare(graph: Graph, recipe: Recipe): ModuleReference;
  load(graph: Graph, reference: ModuleReference): Promise<void>;
  /** The static imports of a loaded module. */
  requests(graph: Graph, reference: ModuleReference): readonly { readonly specifier: string; readonly reference: ModuleReference }[];
  evaluate(graph: Graph, reference: ModuleReference, context: Context): Promise<void>;
  /** The live namespace, in the module's realm. This crosses the realm boundary. */
  exports(graph: Graph, reference: ModuleReference): Readonly<Record<string, unknown>>;
  stage(graph: Graph, reference: ModuleReference): Stage;
}

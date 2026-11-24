# Init stage, modules, loader and isolates

What changes below `api`: how a program starts, how embedded modules get natives, how a realm loads modules,
and what an isolate receives. This part is designed from the documents ([api-design.md](../api-design.md),
[graph-api.md](../graph-api.md), [native-handles.md](../native-handles.md)) and the public types; the loader,
module-map and isolate sources were read only at the level of their header comments, so file-level steps here
need a pass against the code before they are scheduled.

## Start-up

How the host is assembled (which features exist, in what order they initialise, how `api` gets its namespaces)
is [extensions.md](extensions.md). This section is what a program sees.

```
origine init.js [args...]
  1. engine snapshot     frozen intrinsics (as today)
  2. init snapshot       the init graph and every std module it imports, evaluated; cached by content
  3. restore             one context
  4. bind                `api` built natively: namespaces are lazy tables of natives
  5. main(api, data)     the program; the host drives loops while its promise is pending
  6. exit                the number `main` resolved, or a failure
```

What is different:

| Today | Redesign |
| --- | --- |
| The glue module graph is evaluated and its `create(native)` builds an API template that the snapshot carries; capabilities whose classes are Rust-defined are built late, after binding | Step 4 is native only: each extension's namespaces are lazy tables, and a handle kind's native class is made with its namespace. The snapshot carries no API template, and nothing needs a "late" set because std never touches a native class while a module is evaluated |
| Std modules reach natives through `import.meta.native`, some of which act on the host (`debug`) or share glue state (`origine:@internal/handles`, `provide` / `provided`) | Std natives are pure; std and the host share nothing but `api` |
| `main` may return anything; unawaited work is dropped; `Stalled` has no detail | `main` resolves `void` or an exit code; `Stalled` carries what was still alive |
| The init context's only output is `eprintln` | The init phase has no output: it has no `api` |

The snapshot's external-reference list shrinks to the pure std natives. The API natives are not in a snapshot at
all, so adding a namespace never invalidates one.

## Embedded modules

`Module { id, source, bindings }` stays ([src/api/module.zig](../../src/api/module.zig)), declared in the `std`
field of the extension that owns it instead of one table for the whole runtime. The binding flavours change:

| Flavour | Natives receive | For |
| --- | --- | --- |
| `pure(table)` | a per-call arena and their arguments | every `origine:@std/*` module that has natives |
| `stateless` / `stateful` | scope state | removed from std; the API tables are built by the host, not by a module |

`pure` is a comptime check: a function in the table whose first parameter is a scope, host or loop type is a
compile error. That is rule 3 of [std.md](std.md) made mechanical: a side effect cannot be added to std by
accident. `import.meta.native` stays the delivery path for those pure natives and is still deleted by the module
after capture.

## Module table

| Today | Redesign |
| --- | --- |
| A context keeps one table per `ImportCache` object its handlers use; the table number is part of a module's key | A context has one table, keyed by `(id, attributes)` |
| Contexts using the same `ImportCache` object share modules: a home context evaluates, the others link; pins are counted across contexts; closing the home drops the module elsewhere | No sharing by default. A module reaches another realm only through `Verdict.link(reference)`, written by the code that holds both |
| `retain`, `size`, `delete`, `clear` on the cache object | `retain` is a loader option; inspection is `api.graph` (`stage`, `requests`) |
| `ModuleReference.status` (five states) | `api.graph.stage(graph, reference)`: the `Stage` reached, the same enum a `ModuleError` reports |

The cross-context machinery (home context, cross-context pins, re-homing on close) exists only to make implicit
sharing safe. With sharing explicit, a linked module is pinned by the reference the linking code holds, and
closing its context makes later imports of it fail `BadHandle` with the module's id as subject.

## Loader

[types/std/graph.d.ts](types/std/graph.d.ts). The pipeline of today (resolver layers, then hooks answering
seven verdicts, then a maker, with providers that must say `missing: 'skip'` to let a later one answer) becomes
one list:

```ts
const loader = Loader.create({
  stages: [
    relative(),                                              // native: ./ and ../
    importMap({ imports: { dep: 'app/dep.js' } }),           // native
    std({ include: ['abi', 'errors', 'text'] }),             // native: the only source of origine: ids
    { load: id => (id.startsWith('secret/') ? Verdict.reject(ErrorKind.PermissionDenied) : Verdict.next()) },
    files({ ops: api.fs.sync, dir: source, transform: byExtension({ '.ts': ts() }) }),   // native
  ],
  codeCache: CodeCache.none(),
  retain: Retain.Used,
});
```

- **A stage may resolve, load, or both.** Resolution asks each stage's `resolve` in order and takes the first
  id; loading asks each `load` in order and takes the first verdict that is not `next`.
- **Running out of stages is `NotFound` for the id that was asked**, with the importing module as `referrer`.
  This removes two traps of the unintuitive list: a missing `origine()` layer reported on the wrong name (item
  7), and a provider that aborts the chain before a later loader is asked (item 9).
- **Five verdicts.** `next`, `source(text, options)`, `link(reference)`, `exports(values)`, `reject(kind)`.
  `accept` and `recipe` are gone: a native stage serves its own files, and `source` takes the options a maker
  used to return (`transform`, and the `loader` for the module's own imports).
- **A transformer is named where the source is.** `files({ transform })`, `Verdict.source(text, { transform })`,
  `Recipe.text(..., { transform })`. `byExtension` is an explicit table; nothing is chosen from an id's
  extension unless the program wrote that table (item 17).
- **Native stages stay native.** `loader.plan` says which stages are native; a loader whose plan is all native
  never calls into JS, as today. A JS stage runs in the creating realm from a microtask, never on the importer's
  stack, as today.
- **Authority is the table.** `files` and `json` take an fs table and a `Dir`: the same pair the rest of the
  program uses. There is no grant brand to check and no separate rule for sync and async tables, except
  `CodeCache.dir`, which needs a sync table because V8 asks for cached code while it compiles.
- **Errors.** A failed import is a `ModuleError` with `kind`, `stage` (resolve, load, transform, compile, link,
  evaluate), `subject` (the id) and `referrer`. `Verdict.reject(kind)` keeps its kind; a stage that throws
  anything else is `Unexpected` with the thrown value as `cause`, rebuilt in the importing realm.

`api.graph.context` and `api.graph` keep their roles (a context is a realm; the graph is the only thing that can load,
evaluate or read a module) as functions over handles: `api.graph.evaluate(graph, reference, context)`. A
context, a graph and a module reference are released like everything else, by `[Symbol.dispose]`.

## Isolates

| Today | Redesign |
| --- | --- |
| A created isolate gets the embedder's whole ceiling | `grant` is required: fs roots with access, network rules, loop and isolate counts, extensions. It is data, checked natively against the creator's own ceiling, and `none` grants nothing |
| `init` resolves against the working directory | `init` resolves against `base`, a module id the creator passes (its own), like a static import |
| A failure is an error name (`InitFailed`) | `IsolateExit` has `status`, the `stage` that failed and the `error`, rebuilt in the creator's isolate |
| A port has a mode chosen at creation and conversions | A port has a read side like every other producer: `recv` or `subscribe` |
| An event port with a handler keeps the isolate busy | A subscription keeps nothing alive; a worker awaits `recv`, or awaits its port's end |

A grant is data because authority cannot cross isolates as objects: the new isolate has its own host, which
builds its own `api` under the granted ceiling. Inside the new isolate, finer narrowing is the same userland
composition as anywhere (`override`, `deny`).

## Program lifetime

One rule, stated in [api.md](api.md) section 3 and implemented in the host's settle loop: the program runs
while `main`'s promise is pending and something can still happen (an operation in flight, a ref'd handle, a
running isolate, a platform task). Loops are driven by the host on the isolate thread; JS never blocks in one,
and `api.io.loop.run` is a promise about refs, not a way to pump.

For an embedder with its own event loop, `Host.pollable()` and `Host.poll()` stay as they are; `Stalled` is
reported to it with the same counts.

# Implementation notes

For whoever implements the redesign. Every public function of `types/api.d.ts` and every std wrapper has a row
here that says **how it runs** (the way), **what to do** (the method: steps, and the existing code to reuse) and
**what to watch** (the notes: errors, edge cases, the test that proves it). The choices are made; where a row says
"decided", do not reopen it, and where it says "verify", check the named file before writing code.

Read in this order:

| File | Covers |
| --- | --- |
| [00-conventions.md](00-conventions.md) | the rules every native follows: arguments, errors, promises, handles, dispose, sinks, leases, tests |
| [01-extensions.md](01-extensions.md) | the extension descriptor, the manifest, the generator, the lifecycle; where today's code moves |
| [02-core.md](02-core.md) | errors, `abi` / `iana` generation, `host`, `stdio`, `time`, `random` |
| [03-loop.md](03-loop.md) | `loop`, `handle`, `timer` |
| [04-stream-net.md](04-stream-net.md) | `stream`, `tcp`, `udp` |
| [05-tls-quic.md](05-tls-quic.md) | `tls`, `quic` |
| [06-http-dns.md](06-http-dns.md) | `h2`, `h3`, `http`, `dns` |
| [07-fs.md](07-fs.md) | `fs` |
| [08-isolate-graph.md](08-isolate-graph.md) | `channel`, `isolate`, `snapshot`, `graph`, `context` |
| [09-std.md](09-std.md) | every `origine:@std/*` module |

## How to read a row

| Column | Meaning |
| --- | --- |
| **Way** | `sync`: returns or throws on the isolate thread. `sync fast`: also gets a V8 fast-call variant. `async`: returns a promise settled from the loop (an *operation*, counted in `stat.ops`). `event`: installs or removes a sink. |
| **Method** | numbered steps. A name in backticks with a path is code that exists today and is to be reused or moved, not rewritten. |
| **Notes** | the failure kinds in the order they are checked, then edge cases. "T:" names the behaviour a test must pin. |

## Ground rules

1. **Build little.** The owner is often on battery: batch edits, run the narrowest check that proves a change,
   run the full suite once per stage. Never build or test for x86_64-macos; aarch64-macos is the target and Linux
   is build-only.
2. **No `std.Io` in Zig** (see [AGENTS.md](../../../AGENTS.md)): files through `src/fs_light`, async work through
   `src/io`. No `std.debug.print`.
3. **Rust errors are enums**, one variant per cause, `Display` written once; no error text is built at a failure
   site (AGENTS.md). Section 3 of the conventions is how that reaches JS.
4. **Delete in the same change.** A stage that adds the new form removes the old one (README "Migration"); no
   alias, no deprecation period.
5. **One stage at a time**, in the order of [../README.md](../README.md) "Migration". Each stage ends with the
   tree building and its tests passing.
6. **What was not read.** These notes were written from the type files, the design documents, and the *outlines*
   (signatures and doc comments) of the sources named in each row; function bodies were read only where a row
   quotes behaviour. The loader, module-map and isolate internals were read least. Rows marked "verify" are
   where a body must be read before it is changed.

## Stage checklist

| Stage | Done when |
| --- | --- |
| 0 extensions | the default manifest builds the same binary surface as today from descriptors; removing `"quic"` from the manifest builds and `origine` starts; `registry.rs`, `bindCapability` and the Cargo feature lists are gone |
| 1 errors and enums | every native failure is an `OrigineError` with `kind`, `op`, `context`; `rg "subject" rust/crates` finds no alert name or response code passed as text; the errno cell is gone |
| 2 loop, stream, net | `examples/echo-pull.ts`, `echo-event.ts` and `raw-vtable.ts` of the redesign run; a program that subscribes without `ref` exits; `Stalled` reports counts |
| 3 tls, fs | TLS over TCP and TLS over TLS pass the existing managed tests rewritten on the tables; a symlink leading out of a `Dir` is `PermissionDenied` under a concurrent rename test |
| 4 quic, h2, h3 | the QUIC branch's tests pass on the tables in pull and event mode; `examples/h2-frames.ts` runs against the h2 server test peer |
| 5 http, dns | `examples/fetch.ts` and `http-server.ts` run over h2c and TLS; redirects follow the rules of the current JS client; `src/js/glue/http.js` is deleted |
| 6 no glue | `src/js/glue/` is deleted; the init snapshot has no API template; start-up time is not worse than before (`docs/shell-performance.md` method) |
| 7 graph, isolates | the `graph:` tests pass on `origine:@std/graph`; an isolate spawned with `none` cannot open a file |

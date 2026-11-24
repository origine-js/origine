// The `api` vtable handed to `main(api, data)` (redesign draft; rules and rationale in ../api.md).
//
// `api` is a frozen object of groups and tables; a table is a frozen object of native functions, plus the native
// class of each handle kind it defines. There are no getters and no JS between the program and the natives.
// Operations are table functions that take the handle first; a handle's class exists for identity
// (`instanceof`) and release, and has no other member. Release has one spelling in the whole vtable: a resource handle carries
// `[Symbol.dispose]` or `[Symbol.asyncDispose]` (V8's own symbols, `v8::Symbol::GetDispose` / `GetAsyncDispose`)
// and no table has a `close`, `release`, `free` or `destroy`. Everything else that is ergonomic is `origine:@std/*`.
//
// Layout: the declarations of each extension are in `api/<extension>.d.ts`; this file re-exports them and composes
// `Api`. `sys`, `io` and `net` are groups (no function of their own); `fs`, `isolate` and `graph` are tables that
// hold their sub-tables (`api.fs.sync`, `api.isolate.channel`, `api.graph.context`).
//
// Conventions:
//   - sync functions return a value or throw; async functions return a promise. Failures are `OrigineError`.
//   - a wrong type, arity or handle kind is a `TypeError`, thrown synchronously.
//   - a function of an extension the build lacks throws `Unsupported`; above the embedder's ceiling `PermissionDenied`.
//   - an option with no default is required; a default exists only where every caller would choose it.

export * from './api/core.d.ts';
export * from './api/sys.d.ts';
export * from './api/loop.d.ts';
export * from './api/stream.d.ts';
export * from './api/tcp.d.ts';
export * from './api/tls.d.ts';
export * from './api/quic.d.ts';
export * from './api/h2.d.ts';
export * from './api/h3.d.ts';
export * from './api/http.d.ts';
export * from './api/dns.d.ts';
export * from './api/fs.d.ts';
export * from './api/isolate.d.ts';
export * from './api/graph.d.ts';

import type { HostVt, RandomVt, StdioVt, TimeVt } from './api/sys.d.ts';
import type { HandleVt, LoopVt, TimerVt } from './api/loop.d.ts';
import type { StreamVt } from './api/stream.d.ts';
import type { TcpVt, UdpVt } from './api/tcp.d.ts';
import type { TlsVt } from './api/tls.d.ts';
import type { QuicVt } from './api/quic.d.ts';
import type { H2Vt } from './api/h2.d.ts';
import type { H3Vt } from './api/h3.d.ts';
import type { HttpVt } from './api/http.d.ts';
import type { DnsVt } from './api/dns.d.ts';
import type { FsVt } from './api/fs.d.ts';
import type { IsolateVt } from './api/isolate.d.ts';
import type { GraphVt } from './api/graph.d.ts';

/** Process facts and clocks: `api.sys`. */
export interface SysApi {
  readonly host: HostVt;
  readonly stdio: StdioVt;
  readonly time: TimeVt;
  readonly random: RandomVt;
}

/** The event loop and byte streams: `api.io`. */
export interface IoApi {
  readonly loop: LoopVt;
  readonly handle: HandleVt;
  readonly timer: TimerVt;
  readonly stream: StreamVt;
}

/** Transports and protocols, low level to high: `api.net`. */
export interface NetApi {
  readonly tcp: TcpVt;
  readonly udp: UdpVt;
  readonly tls: TlsVt;
  readonly quic: QuicVt;
  readonly h2: H2Vt;
  readonly h3: H3Vt;
  readonly http: HttpVt;
  readonly dns: DnsVt;
}

/** Every permission a program has. Frozen; each namespace is always present (a missing feature throws when called). */
export interface Api {
  readonly sys: SysApi;
  readonly io: IoApi;
  readonly net: NetApi;
  readonly fs: FsVt;
  readonly isolate: IsolateVt;
  readonly graph: GraphVt;
}

/** The groups of `Api`: they have no function of their own. */
export type ApiGroup = 'sys' | 'io' | 'net';

/** A namespace as the extensions own it: `'net.quic'`, `'io.stream'`, `'fs'`. What `deny` and `denied` take. */
export type Namespace =
  | { [G in ApiGroup]: `${G}.${keyof Api[G] & string}` }[ApiGroup]
  | Exclude<keyof Api, ApiGroup>;

/** The table `N` names: `Table<'net.quic'>` is `QuicVt`. */
export type Table<N extends Namespace> = N extends `${infer G extends ApiGroup}.${infer K}`
  ? K extends keyof Api[G]
    ? Api[G][K]
    : never
  : N extends keyof Api
    ? Api[N]
    : never;

/** The replacements `override` takes: a table is replaced whole, a group by the tables it lists. */
export interface ApiTables {
  readonly sys?: Partial<SysApi>;
  readonly io?: Partial<IoApi>;
  readonly net?: Partial<NetApi>;
  readonly fs?: FsVt;
  readonly isolate?: IsolateVt;
  readonly graph?: GraphVt;
}

/**
 * The entry point an init module exports. The program ends when the returned promise settles: with the number
 * it resolved (the exit code, 0 for `undefined`), or as a failure when it rejects. Nothing else keeps it alive.
 */
export type Main<Data = unknown> = (api: Api, data: Data) => void | number | Promise<void | number>;

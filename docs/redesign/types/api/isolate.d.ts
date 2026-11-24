// `api.d.ts`, one file per extension: isolate, with its channel and snapshot (`api.isolate`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Access, Extension, IsolateStatus, NetRule, Stage } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { HandleClass, IpNet, Isolate, Port, Snapshot } from './core.d.ts';

export interface Message {
  /** The isolate that sent it (0: the first isolate). */
  readonly from: number;
  readonly data: unknown;
  readonly transfer: readonly (ArrayBuffer | Port)[];
}

export interface PortSink {
  message(message: Message): void;
  /** The peer closed, after everything it sent was delivered. */
  end(): void;
}

export interface ChannelVt {
  readonly Port: HandleClass<Port>;
  /** Two connected ports; `capacity` messages wait in each direction before `send` waits. */
  create(capacity: number): readonly [Port, Port];
  send(port: Port, data: unknown, transfer: readonly (ArrayBuffer | Port)[]): Promise<void>;
  /** Pull: the next message; `undefined` once the peer closed and everything was read. */
  recv(port: Port): Promise<Message | undefined>;
  subscribe(port: Port, sink: PortSink): void;
  unsubscribe(port: Port): void;
}

/** What a new isolate may do: data, checked against the creator's own ceiling. Nothing is inherited. */
export interface IsolateGrant {
  readonly fs: readonly { readonly path: string; readonly access: Access }[];
  readonly net: readonly { readonly rule: NetRule; readonly range: IpNet; readonly ports: readonly (readonly [from: number, to: number])[] }[];
  /** Loops it may create. */
  readonly loops: number;
  /** Isolates it may create in turn. */
  readonly isolates: number;
  /** The extensions it gets, a subset of this isolate's own. */
  readonly extensions: readonly Extension[];
}

export interface IsolateOptions {
  /** The init module, resolved against `base` like a static import. */
  readonly init: string;
  /** The id of the module that resolves `init` (the creator's own id). */
  readonly base: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly grant: IsolateGrant;
  /** The second argument of its `main`: structured-cloned. */
  readonly data: unknown;
  readonly transfer: readonly (ArrayBuffer | Port)[];
  readonly snapshot: Snapshot | undefined;
}

export interface IsolateExit {
  readonly status: IsolateStatus;
  /** The stage a failed isolate failed in. */
  readonly stage: Stage | undefined;
  /** The failure, rebuilt in this isolate. */
  readonly error: OrigineError | undefined;
}

export interface IsolateVt {
  readonly Isolate: HandleClass<Isolate>;
  /** Ports between isolates (`api.isolate.channel`). */
  readonly channel: ChannelVt;
  /** Heap snapshots of an init module (`api.isolate.snapshot`). */
  readonly snapshot: SnapshotVt;
  spawn(options: IsolateOptions): Isolate;
  id(isolate: Isolate): number;
  /** Interrupts running JavaScript. Idempotent. */
  terminate(isolate: Isolate): void;
  /** Resolves once it has ended, always with the same value. Never rejects. */
  exit(isolate: Isolate): Promise<IsolateExit>;
}

export interface SnapshotVt {
  readonly Snapshot: HandleClass<Snapshot>;
  /** Evaluates the graph of `init` (not its `main`) in a throwaway isolate on this thread and snapshots the heap. */
  create(init: string, base: string): Snapshot;
  /** The cache's file format; fits only this build, this init and these sources. */
  toBytes(snapshot: Snapshot): Uint8Array;
  fromBytes(bytes: Uint8Array, init: string, base: string): Snapshot;
}

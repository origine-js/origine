// `origine:@std/isolate`: isolates on other threads, their grants, and channels. Pure JS over `api.isolate`
// and `api.isolate.channel`.

import type { Api, IsolateExit, IsolateGrant, Message, Port as PortHandle, Snapshot } from '../api.d.ts';
import type { Subscription } from 'origine:@std/loop';

/** The grant that gives nothing (no directory, no network rule, no loop, no extension beyond the core): spread it and add what the child needs. */
export declare const none: IsolateGrant;

export interface PortHandlers {
  message(message: Message): void;
  /** The peer closed, after everything it sent was delivered. */
  end(): void;
}

/** One end of a channel. */
export declare class Port implements Disposable, AsyncIterable<Message> {
  private constructor();
  readonly handle: PortHandle;
  /** Queues a structured clone of `data`; waits while the channel is full. Ports in `data` must be in `transfer`. */
  send(data: unknown, transfer?: readonly (ArrayBuffer | Port)[]): Promise<void>;
  /** Pull: the next message, `undefined` once the peer closed and everything was read. */
  recv(): Promise<Message | undefined>;
  subscribe(handlers: PortHandlers): Subscription;
  [Symbol.dispose](): void;
  [Symbol.asyncIterator](): AsyncIterableIterator<Message>;
}

/** Two connected ports. `capacity` is required: it is the backpressure of the channel. */
export declare function channel(api: Api, capacity: number): readonly [Port, Port];

/** Wraps a port handle that arrived in a message or in `main`'s `data`. */
export declare function port(api: Api, handle: PortHandle): Port;

export interface SpawnOptions {
  /** The init module, resolved against `base` like a static import. */
  readonly init: string;
  readonly base: string;
  /** What the isolate may do; `none` for nothing. Checked against this isolate's own ceiling. */
  readonly grant: IsolateGrant;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly data?: unknown;
  readonly transfer?: readonly (ArrayBuffer | Port)[];
  readonly snapshot?: Snapshot;
}

export declare class Isolate {
  private constructor();
  static spawn(api: Api, options: SpawnOptions): Isolate;
  readonly id: number;
  /** Interrupts running JavaScript. Idempotent. */
  terminate(): void;
  /** How it ended; never rejects. */
  exit(): Promise<IsolateExit>;
}

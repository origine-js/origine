// `api.d.ts`, one file per extension: loop, handle, timer (`api.io`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Backend, BackendChoice } from 'origine:@std/abi';
import type { AsyncResource, HandleClass, Loop, Owned, SyncResource, Timer } from './core.d.ts';

export interface LoopOptions {
  /** Default `Backend.Auto`. One the embedder excluded or the system lacks is `Unsupported`. */
  readonly backend?: BackendChoice;
  /** Submission queue entries of the backend. */
  readonly entries?: number;
}

export interface LoopStat {
  /** Open handles the loop owns. */
  readonly handles: number;
  /** Handles marked with `api.io.handle.ref`. */
  readonly refs: number;
  /** One-shot operations in flight (a pending `read`, `connect`, `wait`). */
  readonly ops: number;
  /** Leases handed out and not yet disposed. */
  readonly leases: number;
  /** Ref'd handles whose resource already failed: they keep `run` pending until disposed or unref'd. */
  readonly failed: number;
}

export interface LoopVt {
  readonly Loop: HandleClass<Loop>;
  create(options?: LoopOptions): Loop;
  /** The backend that runs, never `auto`. */
  backend(loop: Loop): Backend;
  /**
   * Resolves when the loop has no ref'd handle (at once when it has none). This is the only thing that says
   * "keep serving": a subscription, an open socket or a server does not keep anything alive by itself.
   * Every call while one is pending returns the same promise.
   */
  run(loop: Loop): Promise<void>;
  stat(loop: Loop): LoopStat;
}

/** What every loop-owned handle answers. There is no `close` here: a handle is released by its dispose method. */
export interface HandleVt {
  /** `true` once the handle was disposed, consumed by another object, or its owner was disposed. Takes any resource handle. */
  disposed(handle: AsyncResource<string> | SyncResource<string>): boolean;
  /** Cancels the operations pending on the handle (`Canceled`) without disposing it; nothing received is lost. Returns how many. */
  cancel(handle: Owned): number;
  /** Marks the handle as something `api.io.loop.run` waits for. Idempotent; disposing the handle clears it. */
  ref(handle: Owned): void;
  unref(handle: Owned): void;
  loop(handle: Owned): Loop;
}

export interface TimerSink {
  fire(): void;
}

export interface TimerVt {
  readonly Timer: HandleClass<Timer>;
  create(loop: Loop): Timer;
  /** Pull: resolves after `ms` milliseconds (0 to 2**31-1). One wait at a time (`ResourceBusy`). */
  wait(timer: Timer, ms: number): Promise<void>;
  /** Pull: resolves at `deadline`, a value of `api.sys.time.monotonic`. */
  waitUntil(timer: Timer, deadline: number): Promise<void>;
  /** Event: `sink.fire` runs after `ms`, then every `every` milliseconds when it is not 0, until `disarm`. */
  arm(timer: Timer, sink: TimerSink, ms: number, every: number): void;
  disarm(timer: Timer): void;
}

// `origine:@std/loop`: the loop, the base of every wrapper around a loop-owned handle, and timers.
// Pure JS over `api.io.loop`, `api.io.handle` and `api.io.timer`. A `Loop` remembers the `api` it was made with, so
// everything created from it uses the same tables: pass a narrowed or virtual `api` here and it applies below.

import type { Api, Loop as LoopHandle, LoopOptions, LoopStat, Owned, Timer as TimerHandle } from '../api.d.ts';
import type { Backend } from 'origine:@std/abi';

export declare class Loop implements AsyncDisposable {
  private constructor();
  static create(api: Api, options?: LoopOptions): Loop;
  /** The tables every wrapper made from this loop calls. */
  readonly api: Api;
  readonly handle: LoopHandle;
  readonly backend: Backend;
  /** Resolves when no ref'd resource is left: `await loop.run()` is how an event-style program keeps serving. */
  run(): Promise<void>;
  stat(): LoopStat;
  /** Disposes the loop and everything it owns: `await using loop = Loop.create(api)`. */
  [Symbol.asyncDispose](): Promise<void>;
}

/**
 * What every wrapper around a loop-owned handle has. Like the handle it wraps, it is released by
 * `[Symbol.asyncDispose]` only (`await using`): there is no `close()`.
 */
export declare abstract class Resource<H extends Owned = Owned> implements AsyncDisposable {
  protected constructor();
  readonly loop: Loop;
  /** The vtable handle, for calling `api.*` directly. */
  readonly handle: H;
  readonly disposed: boolean;
  /** Makes `loop.run()` wait for this resource. Nothing is ref'd unless the program says so. */
  ref(): this;
  unref(): this;
  /** Cancels its pending operations (`Canceled`) without disposing it. */
  cancel(): number;
  [Symbol.asyncDispose](): Promise<void>;
}

/** A subscription: the event-mode read side of a resource. Disposing it frees the read side; nothing queued is lost. */
export declare class Subscription implements Disposable {
  private constructor();
  readonly paused: boolean;
  pause(): void;
  resume(): void;
  [Symbol.dispose](): void;
}

export declare class Timer extends Resource<TimerHandle> {
  static create(loop: Loop): Timer;
  wait(ms: number): Promise<void>;
  /** `deadline` is a value of `api.sys.time.monotonic()`. */
  waitUntil(deadline: number): Promise<void>;
  /** Calls `fire` after `ms`, then every `every` milliseconds (0: once), until `disarm` or disposal. */
  arm(fire: () => void, ms: number, every: number): void;
  disarm(): void;
}

/** One sleep: a timer made, awaited and disposed. */
export declare function sleep(loop: Loop, ms: number): Promise<void>;

/**
 * Awaits `operation`; if `ms` milliseconds pass first, cancels `resource`'s pending operations and rejects
 * `TimedOut`. The cancellation is visible: it is `resource.cancel()`.
 */
export declare function deadline<T>(resource: Resource, ms: number, operation: Promise<T>): Promise<T>;

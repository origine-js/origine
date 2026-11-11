// `origine:@std/quansync`: write an operation once, run it on a sync or an async table. Pure JS.
// It is what `origine:@std/fs` is written with, and what a program uses to write code that works on both
// `api.fs.sync` and `api.fs.on(loop)`.

import type { FsMode } from 'origine:@std/abi';

/** A suspended call: `yield*` it inside a composite, or run it with `run`. Single use. */
export interface Task<T> {
  [Symbol.iterator](): Iterator<unknown, T>;
}

/** A function that runs in both modes. */
export interface Quansync<A extends unknown[], R> {
  (...args: A): Task<R>;
  readonly sync: (...args: A) => R;
  readonly async: (...args: A) => Promise<R>;
}

/** A leaf (two hand-written implementations) or a composite (a generator that `yield*`s other tasks). */
export declare function quansync<A extends unknown[], R>(leaf: { sync(...args: A): R; async(...args: A): Promise<R> }): Quansync<A, R>;
export declare function quansync<A extends unknown[], R>(composite: (...args: A) => Generator<unknown, R, unknown>): Quansync<A, R>;

/** Runs `task` in `mode`: its result (`FsMode.Sync`), or a promise of it (`FsMode.Async`). */
export declare function run<R>(mode: 'sync', task: Task<R>): R;
export declare function run<R>(mode: 'async', task: Task<R>): Promise<R>;
export declare function run<R>(mode: FsMode, task: Task<R>): R | Promise<R>;

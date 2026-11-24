// `api.d.ts`, one file per extension: host, stdio, time, random (`api.sys`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Extension, Stdio } from 'origine:@std/abi';
import type { BytesLike, Loop, Stream } from './core.d.ts';

export interface HostVt {
  /** The init module's specifier. */
  init(): string;
  /** The program's arguments, without the init path. A new frozen array. */
  args(): readonly string[];
  env(name: string): string | undefined;
  envNames(): readonly string[];
  /** Logical CPUs this process may use. */
  parallelism(): number;
  /** The extensions this build has and this host was given, by name: what `api` can do. */
  extensions(): readonly Extension[];
}

export interface StdioVt {
  /** One blocking `write(2)` to stdout or stderr: the bytes taken. For diagnostics; use `stream` for volume. */
  write(fd: Stdio, bytes: BytesLike): number;
  /** The descriptor as a stream on `loop`. One stream per descriptor at a time (`ResourceBusy`). */
  stream(loop: Loop, fd: Stdio): Stream<'pipe'>;
}

export interface TimeVt {
  /** Milliseconds on the monotonic clock, fractions allowed. Deadlines are values of this clock. */
  monotonic(): number;
  /** Milliseconds since the Unix epoch on the wall clock. */
  wall(): number;
}

export interface RandomVt {
  /** Fills `bytes` from the system's CSPRNG. */
  fill(bytes: Uint8Array): void;
}

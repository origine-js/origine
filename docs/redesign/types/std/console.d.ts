// `origine:@std/console`: line output through `api.sys.stdio.write`. Pure JS.
// It replaces `origine:@std/debug`, whose `eprintln` wrote to stderr without a capability.

import type { Api } from '../api.d.ts';

export declare class Console {
  private constructor();
  static create(api: Api): Console;
  /** Values converted with `String()`, joined by spaces, one line on stdout. */
  log(...values: unknown[]): void;
  /** The same on stderr. */
  error(...values: unknown[]): void;
}

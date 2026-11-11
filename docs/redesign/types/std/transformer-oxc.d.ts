// `origine:@std/transformer/oxc`: TypeScript and JSX transformers run by the host. Pure descriptors.

import type { Native } from 'origine:@std/graph';

export interface OxcOptions {
  /** The JSX import source; required for `tsx()` and `jsx()`. */
  readonly jsxImportSource?: string;
}
export declare function ts(options?: OxcOptions): Native<'transformer'>;
export declare function tsx(options: OxcOptions): Native<'transformer'>;
export declare function jsx(options: OxcOptions): Native<'transformer'>;

// `origine:@std/text`: unchanged by the redesign (pure natives: V8 string conversion and simdutf).

export interface DecodeOptions {
  readonly fatal?: boolean;
  readonly ignoreBOM?: boolean;
}
export declare function encodeUtf8(text: string): Uint8Array<ArrayBuffer>;
export declare function decodeUtf8(bytes: Uint8Array, options?: DecodeOptions): string;
export declare function tryDecodeUtf8(bytes: Uint8Array): string | null;

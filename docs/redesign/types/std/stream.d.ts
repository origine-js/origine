// `origine:@std/stream`: one wrapper for every byte stream (TCP, TLS, QUIC streams, HTTP bodies, stdio).
// Pure JS over `api.io.stream`. The write side and the lifecycle are on the stream; the read side is taken once,
// as a `Reader` (pull) or a `Subscription` (event). Taking it twice is `ResourceBusy`; disposing it gives it back.

import type { DataEvent, Lease, Stream as StreamHandle, StreamLimits } from '../api.d.ts';
import type { Shutdown } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { Loop, Resource, Subscription } from 'origine:@std/loop';

/** The handlers of a stream subscription; see `StreamSink` of the vtable for the rules. */
export interface StreamHandlers {
  data(event: DataEvent): void;
  end(): void;
  error(error: OrigineError): void;
  writable?(): void;
}

/** The pull-mode read side. */
export declare class Reader implements Disposable, AsyncIterable<Lease> {
  private constructor();
  /** One read: a lease of 1 to `max` bytes, `undefined` at the end of the stream. The lease is the caller's to dispose (`using`). */
  read(max: number): Promise<Lease | undefined>;
  /** One read copied into `buffer`: the count, 0 at the end. */
  readInto(buffer: Uint8Array): Promise<number>;
  /** Fills `buffer` (`UnexpectedEof` if the stream ends first). */
  readExact(buffer: Uint8Array): Promise<void>;
  /** The rest of the stream in one buffer of at most `limit` bytes (`FileTooLarge` beyond it). Copies. */
  readToEnd(limit: number): Promise<Uint8Array>;
  /** Leases of at most `limits.chunk` bytes until the end: `for await (using chunk of reader)`. */
  [Symbol.asyncIterator](): AsyncIterableIterator<Lease>;
  /** Frees the read side (a pending read is cancelled). */
  [Symbol.dispose](): void;
}

export declare class Stream<P extends string = string> extends Resource<StreamHandle<P>> {
  protected constructor();
  /** Wraps a stream handle obtained from the vtable (`api.net.http.body(...)`, `api.sys.stdio.stream(...)`). */
  static from<P extends string>(loop: Loop, handle: StreamHandle<P>): Stream<P>;
  /** Takes the read side for pulling. */
  reader(): Reader;
  /** Takes the read side for events and starts delivering. */
  subscribe(handlers: StreamHandlers): Subscription;
  /** Takes what fits and returns the count (0 when full). Copies; never blocks. */
  write(bytes: ArrayBuffer | ArrayBufferView): number;
  /** Writes everything, waiting for room as needed. Resolves when all of it was accepted. */
  writeAll(bytes: ArrayBuffer | ArrayBufferView): Promise<void>;
  /** Resolves when everything accepted was handed down. */
  flush(): Promise<void>;
  /** Bytes accepted and not yet handed down. */
  readonly queued: number;
  shutdown(how: Shutdown): Promise<void>;
  readonly limits: StreamLimits;
  setLimits(limits: Partial<StreamLimits>): void;
}

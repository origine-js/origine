// `api.d.ts`, one file per extension: stream: every byte stream (`api.io.stream`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { ReadState, Shutdown } from 'origine:@std/abi';
import type { BytesLike, HandleClass, Lease, Loop, Stream, StreamLimits, StreamSink } from './core.d.ts';

/**
 * A byte stream implemented in JS, adopted by `api.io.stream.from` so native engines (TLS, HTTP) can run over it.
 * It is released the way every resource is: the adopting handle's dispose calls its `[Symbol.asyncDispose]`.
 */
export interface StreamOps extends AsyncDisposable {
  /** Up to `max` bytes; empty at the end of the stream. */
  read(max: number): Promise<Uint8Array>;
  /** Takes some of `bytes` (copying them) and returns how many. */
  write(bytes: Uint8Array): number;
  writable(): Promise<void>;
  shutdown(how: Shutdown): Promise<void>;
}

export interface StreamVt {
  readonly Stream: HandleClass<Stream>;
  readonly Lease: HandleClass<Lease>;
  // -- read side: pull
  /** One read: a lease of 1 to `max` bytes, or `undefined` at the end of the stream. `ResourceBusy` while subscribed or while another read is pending. */
  read(stream: Stream, max: number): Promise<Lease | undefined>;
  /** One read copied into `buffer`: the byte count, 0 at the end of the stream. */
  readInto(stream: Stream, buffer: Uint8Array): Promise<number>;
  // -- read side: event
  /** Starts delivering to `sink`. `ResourceBusy` while a read is pending or a sink is set. */
  subscribe(stream: Stream, sink: StreamSink): void;
  /** Stops delivering and frees the read side. What was received and not delivered stays queued for the next reader. */
  unsubscribe(stream: Stream): void;
  /** Holds delivery back; the queue fills to the window and the peer is held back. */
  pause(stream: Stream): void;
  resume(stream: Stream): void;
  readState(stream: Stream): ReadState;
  // -- write side
  /** Takes as much of `bytes` as fits under `limits.send` and returns the count (0 when full). Never blocks, never detaches. Tries the kernel first when nothing is queued and copies only the rest it accepts. */
  write(stream: Stream, bytes: BytesLike): number;
  /** Resolves when `write` can take at least one byte. */
  writable(stream: Stream): Promise<void>;
  /** Resolves when everything accepted so far was handed to the kernel (or, under a protocol, packed into frames). */
  flush(stream: Stream): Promise<void>;
  /** Bytes accepted and not yet handed down. */
  queued(stream: Stream): number;
  /** Ends a side, like `shutdown(2)`. `Write` flushes, then sends the FIN (TLS `close_notify`, QUIC FIN, the end of an HTTP body). */
  shutdown(stream: Stream, how: Shutdown): Promise<void>;
  // -- limits
  limits(stream: Stream): StreamLimits;
  setLimits(stream: Stream, limits: Partial<StreamLimits>): void;
  // -- virtual streams
  /** A stream handle over a JS implementation. Each call into `ops` is a turn of the loop and a copy. */
  from(loop: Loop, ops: StreamOps, limits: StreamLimits): Stream<'virtual'>;
}

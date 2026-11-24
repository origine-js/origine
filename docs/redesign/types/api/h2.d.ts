// `api.d.ts`, one file per extension: h2, frame level (`api.net.h2`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { OrigineError } from 'origine:@std/errors';
import type { H2Error, H2FrameType, H2Setting } from 'origine:@std/iana';
import type { BytesLike, Fields, H2Session, HandleClass, Lease, Priority, Stream } from './core.d.ts';

export type H2Settings = Readonly<Record<H2Setting, number>>;

export interface H2Options {
  readonly settings: H2Settings;
  /** The connection receive window. */
  readonly window: number;
  /** A header block is delivered in batches of about this many bytes. */
  readonly batch: number;
  /** Extension frame types delivered as they are; other unknown types are dropped. */
  readonly extensions: readonly number[];
  /** Whether header blocks must be valid HTTP messages (RFC 9113 section 8). */
  readonly validate: boolean;
}

export interface H2Flags {
  readonly endStream: boolean;
  /** Bytes of padding for this frame. */
  readonly padding: number;
}

interface H2FrameBase<T extends H2FrameType> {
  readonly type: T;
  readonly streamId: number;
}

/** A received frame. `type` is the frame type's registry number. */
export type H2Frame =
  /** `data` is a lease the receiver owns: dispose it. Its window is given back by `consume`, not by the lease. */
  | (H2FrameBase<typeof H2FrameType.DATA> & { readonly data: Lease; readonly endStream: boolean })
  | (H2FrameBase<typeof H2FrameType.HEADERS> & { readonly fields: Fields; readonly last: boolean; readonly endStream: boolean })
  | (H2FrameBase<typeof H2FrameType.RST_STREAM> & { readonly code: number })
  | (H2FrameBase<typeof H2FrameType.SETTINGS> & { readonly ack: boolean; readonly entries: readonly (readonly [id: number, value: number])[] })
  | (H2FrameBase<typeof H2FrameType.PUSH_PROMISE> & { readonly promisedStreamId: number })
  | (H2FrameBase<typeof H2FrameType.PING> & { readonly ack: boolean; readonly opaque: Uint8Array })
  | (H2FrameBase<typeof H2FrameType.GOAWAY> & { readonly lastStreamId: number; readonly code: number; readonly debug: Uint8Array })
  | (H2FrameBase<typeof H2FrameType.WINDOW_UPDATE> & { readonly increment: number })
  | (H2FrameBase<typeof H2FrameType.PRIORITY_UPDATE> & { readonly priority: Priority })
  | (H2FrameBase<typeof H2FrameType.ALTSVC> & { readonly origin: string; readonly value: string })
  | (H2FrameBase<typeof H2FrameType.ORIGIN> & { readonly origins: readonly string[] });

export interface H2Sink {
  frame(frame: H2Frame): void;
  /** A stream is over: `code` is `H2Error.NO_ERROR` or the code of its reset. */
  closed(streamId: number, code: number): void;
  error(error: OrigineError): void;
}

/** Frame level: nothing is implied. PINGs are not answered, DATA is acknowledged only by `consume`, disposing the session sends no GOAWAY. */
export interface H2Vt {
  readonly Session: HandleClass<H2Session>;
  /** A session over `under`, which is consumed. Its SETTINGS are queued. */
  client(under: Stream, options: H2Options): H2Session;
  server(under: Stream, options: H2Options): H2Session;
  /** Pull: the next frame; `undefined` once the session is over. `ResourceBusy` while another pull is pending or a sink is subscribed. */
  next(session: H2Session): Promise<H2Frame | undefined>;
  subscribe(session: H2Session, sink: H2Sink): void;
  unsubscribe(session: H2Session): void;
  /** Queues a header block on `streamId`, or opens a stream with `0` (a client); returns the stream id. */
  headers(session: H2Session, streamId: number, fields: Fields, flags: H2Flags): number;
  /** Queues DATA (copied); resolves once it was packed into frames, inside the peer's windows. */
  data(session: H2Session, streamId: number, bytes: BytesLike, flags: H2Flags): Promise<void>;
  /** `code` is a registered one: `H2Error.CANCEL`. A code received from the peer is a plain number (any value may arrive). */
  rst(session: H2Session, streamId: number, code: H2Error): void;
  settings(session: H2Session, entries: Partial<H2Settings>): void;
  ping(session: H2Session, opaque: BytesLike, ack: boolean): void;
  goaway(session: H2Session, lastStreamId: number, code: H2Error, debug: BytesLike): void;
  windowUpdate(session: H2Session, streamId: number, increment: number): void;
  /** Gives received DATA back to the stream's and the connection's windows. */
  consume(session: H2Session, streamId: number, bytes: number): void;
  priority(session: H2Session, streamId: number, priority: Priority): void;
  push(session: H2Session, streamId: number, fields: Fields): number;
  extension(session: H2Session, frameType: number, flags: number, streamId: number, payload: BytesLike): void;
  localSettings(session: H2Session): H2Settings;
  remoteSettings(session: H2Session): H2Settings;
  /** Bytes we may send and bytes the peer may send on `streamId` (0: the connection). */
  windows(session: H2Session, streamId: number): { readonly send: number; readonly receive: number };
}

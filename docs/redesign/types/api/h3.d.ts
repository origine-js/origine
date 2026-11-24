// `api.d.ts`, one file per extension: h3, stream-event level (`api.net.h3`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { H3EventType } from 'origine:@std/abi';
import type { OrigineError } from 'origine:@std/errors';
import type { H3Error } from 'origine:@std/iana';
import type { BytesLike, DataEvent, Fields, H3Session, HandleClass, Lease, QuicConn } from './core.d.ts';

export interface H3Options {
  /** Largest header block accepted. */
  readonly headers: number;
  /** QPACK dynamic table capacity; 0 uses static and literal encodings only. */
  readonly qpack: number;
  /** Receive credit per request stream; given back to the QUIC stream as each body lease is disposed. */
  readonly window: number;
}

export interface H3Sink {
  /** A header block or trailers arrived on a request stream. */
  headers(streamId: number, fields: Fields, endStream: boolean): void;
  data(streamId: number, event: DataEvent): void;
  end(streamId: number): void;
  /** The stream was reset or stopped with an `H3Error` code. */
  reset(streamId: number, code: number): void;
  goaway(id: number): void;
  error(error: OrigineError): void;
}

/** What `h3.next` answers: the events of `H3Sink`, as records. */
export type H3Event =
  | { readonly type: typeof H3EventType.Headers; readonly streamId: number; readonly fields: Fields; readonly endStream: boolean }
  /** `data` is a lease the receiver owns: dispose it. Disposing it returns the stream's receive credit. */
  | { readonly type: typeof H3EventType.Data; readonly streamId: number; readonly data: Lease }
  | { readonly type: typeof H3EventType.End; readonly streamId: number }
  /** The stream was reset or stopped with an `H3Error` code. */
  | { readonly type: typeof H3EventType.Reset; readonly streamId: number; readonly code: number }
  | { readonly type: typeof H3EventType.Goaway; readonly id: number };

/**
 * Stream-event level over a QUIC connection (nghttp3 owns the control and QPACK streams), pulled with `next` or
 * pushed to a sink with `subscribe`, over the same session. The read side is free, pulled or subscribed.
 * A session is a child of its connection: it takes the connection's stream read side, the connection keeps
 * `info`, `paths`, `end` and datagrams, and disposing the connection disposes the session. One session per
 * connection, ever; after the session is disposed the connection is good for `end` and datagrams only.
 */
export interface H3Vt {
  readonly Session: HandleClass<H3Session>;
  /** A session over `conn`, as a child of it. */
  client(conn: QuicConn, options: H3Options): H3Session;
  server(conn: QuicConn, options: H3Options): H3Session;
  /** Pull: the next event; `undefined` once the session is over. `ResourceBusy` while another pull is pending or a sink is subscribed. A failure rejects with an `OrigineError`. */
  next(session: H3Session): Promise<H3Event | undefined>;
  subscribe(session: H3Session, sink: H3Sink): void;
  unsubscribe(session: H3Session): void;
  /** Opens a request stream and queues its header block; returns the stream id. */
  request(session: H3Session, fields: Fields, endStream: boolean): Promise<number>;
  respond(session: H3Session, streamId: number, fields: Fields, endStream: boolean): void;
  /** Queues body bytes: the count taken, 0 when the stream's send limit is reached. */
  write(session: H3Session, streamId: number, bytes: BytesLike): number;
  writable(session: H3Session, streamId: number): Promise<void>;
  /** Ends our side, with trailers when `fields` is not empty. */
  finish(session: H3Session, streamId: number, fields: Fields): void;
  /** `code` is a registered one: `H3Error.H3_REQUEST_CANCELLED`. A code received from the peer is a plain number. */
  reset(session: H3Session, streamId: number, code: H3Error): void;
  goaway(session: H3Session): void;
}

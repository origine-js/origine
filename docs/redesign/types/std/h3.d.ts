// `origine:@std/h3`: iterating an HTTP/3 session event by event. Pure JS over `api.net.h3`.
// Nothing else is wrapped: `request`, `respond`, `write`, `finish`, `reset` and `goaway` are the table's, called
// with `session.handle`. The wrapper exists for `for await` and for the loop's lifecycle.

import type { H3Event, H3Options, H3Session as H3SessionHandle } from '../api.d.ts';
import type { Resource } from 'origine:@std/loop';
import type { QuicConnection } from 'origine:@std/quic';

/**
 * The pull side of a session: taking it (`session.events()`) takes the session's read side, iterating it gives
 * events, and finishing the iteration (the end of the session, `break`, a throw) or disposing it gives the read side
 * back. A `data` event's lease is the caller's, and disposing it returns the stream's receive credit.
 */
export declare class H3Events implements AsyncIterable<H3Event>, Disposable {
  private constructor();
  /** Events until the session is over. A failure of the session throws its `OrigineError`. */
  [Symbol.asyncIterator](): AsyncIterableIterator<H3Event>;
  /** Cancels a pending read and releases the read side. For an `H3Events` that is never iterated. */
  [Symbol.dispose](): void;
}

export declare class H3Session extends Resource<H3SessionHandle> {
  private constructor();
  /** A session as a child of `conn` (see `H3Vt`): it takes the connection's stream read side. */
  static client(conn: QuicConnection, options: H3Options): H3Session;
  static server(conn: QuicConnection, options: H3Options): H3Session;
  /**
   * Takes the read side: `for await (const event of session.events())`. `ResourceBusy` while an earlier `H3Events`
   * of this session is still active, or while a sink holds the side (`api.net.h3.subscribe`). Leaving the loop early
   * does not dispose the session. Disposing the session ends the loop without an error.
   */
  events(): H3Events;
}

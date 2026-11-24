// `origine:@std/h2`: iterating an HTTP/2 session frame by frame. Pure JS over `api.net.h2`.
// Nothing else is wrapped: every operation (`headers`, `data`, `ping`, `consume`, ...) is the table's, called with
// `session.handle` (see examples/h2-frames.ts). The wrapper exists for `for await` and for the loop's lifecycle.

import type { H2Frame, H2Options, H2Session as H2SessionHandle } from '../api.d.ts';
import type { Resource } from 'origine:@std/loop';
import type { Stream } from 'origine:@std/stream';

/**
 * The pull side of a session: taking it (`session.frames()`) takes the session's read side, iterating it gives
 * frames, and finishing the iteration (the end of the session, `break`, a throw) or disposing it gives the read side
 * back. A `Frames` that was released is spent: it iterates as an empty sequence.
 * A DATA frame's lease is the caller's (`using data = frame.data`); nothing here disposes it.
 */
export declare class H2Frames implements AsyncIterable<H2Frame>, Disposable {
  private constructor();
  /** Frames until the session is over. A failure of the session throws its `OrigineError`. */
  [Symbol.asyncIterator](): AsyncIterableIterator<H2Frame>;
  /** Cancels a pending read and releases the read side. For a `Frames` that is never iterated. */
  [Symbol.dispose](): void;
}

export declare class H2Session extends Resource<H2SessionHandle> {
  private constructor();
  /** A client session over `under`, which is consumed. Its SETTINGS are queued. */
  static client(under: Stream, options: H2Options): H2Session;
  static server(under: Stream, options: H2Options): H2Session;
  /**
   * Takes the read side: `for await (const frame of session.frames())`. `ResourceBusy` while an earlier `Frames`
   * of this session is still active, or while a sink holds the side (`api.net.h2.subscribe`). Leaving the loop early
   * does not dispose the session. Disposing the session ends the loop without an error.
   */
  frames(): H2Frames;
}

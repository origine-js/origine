// `origine:@std/errors`: the one error class of the runtime. The classes are made natively by core in every realm
// (so a native can fail before any module is loaded) and re-exported here; `format` is the same native formatter
// as `message`. A failure is an enum (`kind`) plus typed context; text is produced by one formatter, never at the
// failure site.

import type { CertReason, ErrorKind, Op, Protocol, Stage } from 'origine:@std/abi';
import type { Rcode, TlsAlert } from 'origine:@std/iana';

/** What a failure of a given kind knows besides its kind. A kind that is not listed has no context. */
export interface ErrorContext {
  CertificateRejected: { readonly reason: CertReason };
  /** `alert`: the description the peer sent, by its registry number. */
  TlsAlert: { readonly alert: TlsAlert };
  /** `code`: the protocol's own error code (`H2Error`, `H3Error`, `QuicError`). */
  ProtocolError: { readonly protocol: Protocol; readonly code: number };
  StreamReset: { readonly protocol: Protocol; readonly code: number };
  StreamStopped: { readonly protocol: Protocol; readonly code: number };
  ServerFailure: { readonly rcode: Rcode };
  /** What was still alive when the program could make no progress. */
  /** `failed`: ref'd handles whose resource already failed, so they can never be unref'd by their own end. */
  Stalled: { readonly ops: number; readonly refs: number; readonly subscriptions: number; readonly failed: number };
}

type ContextOf<K extends ErrorKind> = K extends keyof ErrorContext ? ErrorContext[K] : undefined;

/**
 * What every native failure throws (sync functions) or rejects with (async ones). Built natively as an instance of
 * this class: no message string is made and no stack is captured unless the embedder turned stacks on
 * (`Config.errors.stacks`, `origine --error-stacks`).
 *
 * A wrong argument type, a missing argument or a handle of the wrong kind is a programming error and is a
 * `TypeError`, always thrown synchronously, never an `OrigineError`.
 */
export declare class OrigineError<K extends ErrorKind = ErrorKind> extends Error {
  protected constructor();
  /** What happened. */
  readonly kind: K;
  /** The vtable function that failed. */
  readonly op: Op;
  /** What it was about, as the caller named it: a relative path, an address, a host name. Never a host path. */
  readonly subject: string | undefined;
  /** The raw OS error number, when the failure came from the OS. */
  readonly os: number | undefined;
  /** The context of this kind. */
  readonly context: ContextOf<K>;
  /** `format(this)`, computed when read. */
  readonly message: string;
  /** Narrows a caught value: `if (OrigineError.is(e, ErrorKind.NotFound))`. */
  static is<K extends ErrorKind>(value: unknown, kind: K): value is OrigineError<K>;
  /** Builds one in JS, for userland implementations of a vtable (a virtual fs). */
  static of<K extends ErrorKind>(kind: K, op: Op, details?: { readonly subject?: string; readonly context?: ContextOf<K> }): OrigineError<K>;
}

/** A module that failed to resolve, load, compile, link or evaluate. `cause` is rebuilt in the importing realm. */
export declare class ModuleError extends OrigineError {
  readonly stage: Stage;
  /** The module that imported the one that failed, when it was a static import. */
  readonly referrer: string | undefined;
}

/**
 * The text of an error: `'<op> <subject>: <kind> (<context>)'`, for example
 * `tcp.connect 10.0.0.1:80: PermissionDenied` or `tls.handshake example.org: TlsAlert (handshake_failure)`.
 * One table keyed by kind; the only place error text is written.
 */
export declare function format(error: OrigineError): string;

/** Whether the condition may pass by itself (`WouldBlock`, `TimedOut`, `ResourceBusy`, `ConnectionRefused`, `ConnectionReset`, `TooManyOpenFiles`). */
export declare function transient(error: unknown): boolean;

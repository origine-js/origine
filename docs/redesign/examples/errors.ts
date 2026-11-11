// Errors are an enum with typed context. Text comes from one formatter; nothing matches on strings or numbers.
import { ErrorKind, Protocol } from 'origine:@std/abi';
import { format, OrigineError, transient } from 'origine:@std/errors';
import { H2Error, TlsAlert } from 'origine:@std/iana';

export function describe(error: unknown): string {
  if (OrigineError.is(error, ErrorKind.TlsAlert)) {
    // `context` is typed by the kind: here `{ alert: TlsAlert }`
    return error.context.alert === TlsAlert.unknown_ca ? 'the server does not trust our certificate' : format(error);
  }
  if (OrigineError.is(error, ErrorKind.StreamReset)) {
    const { protocol, code } = error.context;
    if (protocol === Protocol.H2 && code === H2Error.REFUSED_STREAM) return 'not processed: safe to send again';
  }
  if (OrigineError.is(error, ErrorKind.PermissionDenied)) return `${error.op} was refused for ${error.subject}`;
  if (error instanceof OrigineError) return transient(error) ? `${format(error)} (may pass by itself)` : format(error);
  throw error; // not a runtime failure: a bug
}

// `origine:@std/iana`: numbers that a standard defines, under the standard's own names. Pure data, generated
// from the registries at build time, never typed into a call site: `H2Error.CANCEL`, not `8`.
// origine invents no protocol number; where a registry exists, its value is the value.

type Values<T> = T[keyof T];

/** HTTP/2 error codes (RFC 9113 section 7). */
export declare const H2Error: {
  readonly NO_ERROR: 0x0;
  readonly PROTOCOL_ERROR: 0x1;
  readonly INTERNAL_ERROR: 0x2;
  readonly FLOW_CONTROL_ERROR: 0x3;
  readonly SETTINGS_TIMEOUT: 0x4;
  readonly STREAM_CLOSED: 0x5;
  readonly FRAME_SIZE_ERROR: 0x6;
  readonly REFUSED_STREAM: 0x7;
  readonly CANCEL: 0x8;
  readonly COMPRESSION_ERROR: 0x9;
  readonly CONNECT_ERROR: 0xa;
  readonly ENHANCE_YOUR_CALM: 0xb;
  readonly INADEQUATE_SECURITY: 0xc;
  readonly HTTP_1_1_REQUIRED: 0xd;
};
export type H2Error = Values<typeof H2Error>;

/** HTTP/2 frame types (RFC 9113 section 6, RFC 7838, RFC 8336, RFC 9218). */
export declare const H2FrameType: {
  readonly DATA: 0x0;
  readonly HEADERS: 0x1;
  readonly PRIORITY: 0x2;
  readonly RST_STREAM: 0x3;
  readonly SETTINGS: 0x4;
  readonly PUSH_PROMISE: 0x5;
  readonly PING: 0x6;
  readonly GOAWAY: 0x7;
  readonly WINDOW_UPDATE: 0x8;
  readonly CONTINUATION: 0x9;
  readonly ALTSVC: 0xa;
  readonly ORIGIN: 0xc;
  readonly PRIORITY_UPDATE: 0x10;
};
export type H2FrameType = Values<typeof H2FrameType>;

/** HTTP/2 SETTINGS identifiers (RFC 9113 section 6.5.2, RFC 8441, RFC 9218). */
export declare const H2Setting: {
  readonly HEADER_TABLE_SIZE: 0x1;
  readonly ENABLE_PUSH: 0x2;
  readonly MAX_CONCURRENT_STREAMS: 0x3;
  readonly INITIAL_WINDOW_SIZE: 0x4;
  readonly MAX_FRAME_SIZE: 0x5;
  readonly MAX_HEADER_LIST_SIZE: 0x6;
  readonly ENABLE_CONNECT_PROTOCOL: 0x8;
  readonly NO_RFC7540_PRIORITIES: 0x9;
};
export type H2Setting = Values<typeof H2Setting>;

/** HTTP/3 error codes (RFC 9114 section 8.1). */
export declare const H3Error: {
  readonly H3_NO_ERROR: 0x100;
  readonly H3_GENERAL_PROTOCOL_ERROR: 0x101;
  readonly H3_INTERNAL_ERROR: 0x102;
  readonly H3_STREAM_CREATION_ERROR: 0x103;
  readonly H3_CLOSED_CRITICAL_STREAM: 0x104;
  readonly H3_FRAME_UNEXPECTED: 0x105;
  readonly H3_FRAME_ERROR: 0x106;
  readonly H3_EXCESSIVE_LOAD: 0x107;
  readonly H3_ID_ERROR: 0x108;
  readonly H3_SETTINGS_ERROR: 0x109;
  readonly H3_MISSING_SETTINGS: 0x10a;
  readonly H3_REQUEST_REJECTED: 0x10b;
  readonly H3_REQUEST_CANCELLED: 0x10c;
  readonly H3_REQUEST_INCOMPLETE: 0x10d;
  readonly H3_MESSAGE_ERROR: 0x10e;
  readonly H3_CONNECT_ERROR: 0x10f;
  readonly H3_VERSION_FALLBACK: 0x110;
};
export type H3Error = Values<typeof H3Error>;

/** QUIC transport error codes (RFC 9000 section 20.1). `0x100` to `0x1ff` is CRYPTO_ERROR plus a TLS alert. */
export declare const QuicError: {
  readonly NO_ERROR: 0x0;
  readonly INTERNAL_ERROR: 0x1;
  readonly CONNECTION_REFUSED: 0x2;
  readonly FLOW_CONTROL_ERROR: 0x3;
  readonly STREAM_LIMIT_ERROR: 0x4;
  readonly STREAM_STATE_ERROR: 0x5;
  readonly FINAL_SIZE_ERROR: 0x6;
  readonly FRAME_ENCODING_ERROR: 0x7;
  readonly TRANSPORT_PARAMETER_ERROR: 0x8;
  readonly CONNECTION_ID_LIMIT_ERROR: 0x9;
  readonly PROTOCOL_VIOLATION: 0xa;
  readonly INVALID_TOKEN: 0xb;
  readonly APPLICATION_ERROR: 0xc;
  readonly CRYPTO_BUFFER_EXCEEDED: 0xd;
  readonly KEY_UPDATE_ERROR: 0xe;
  readonly AEAD_LIMIT_REACHED: 0xf;
  readonly NO_VIABLE_PATH: 0x10;
  readonly CRYPTO_ERROR: 0x100;
};
export type QuicError = Values<typeof QuicError>;

/** TLS alert descriptions (RFC 8446 section 6). The full registry is generated; the common ones are shown. */
export declare const TlsAlert: {
  readonly close_notify: 0;
  readonly unexpected_message: 10;
  readonly bad_record_mac: 20;
  readonly handshake_failure: 40;
  readonly bad_certificate: 42;
  readonly certificate_expired: 45;
  readonly certificate_unknown: 46;
  readonly illegal_parameter: 47;
  readonly unknown_ca: 48;
  readonly decode_error: 50;
  readonly decrypt_error: 51;
  readonly protocol_version: 70;
  readonly internal_error: 80;
  readonly unrecognized_name: 112;
  readonly certificate_required: 116;
  readonly no_application_protocol: 120;
};
export type TlsAlert = Values<typeof TlsAlert>;

/** ALPN protocol ids (the IANA TLS ALPN registry). */
export declare const Alpn: { readonly Http11: 'http/1.1'; readonly H2: 'h2'; readonly H3: 'h3'; readonly Dot: 'dot'; readonly Doq: 'doq' };
export type Alpn = Values<typeof Alpn>;

/** DNS response codes (RFC 1035, RFC 6895). */
export declare const Rcode: {
  readonly NOERROR: 0;
  readonly FORMERR: 1;
  readonly SERVFAIL: 2;
  readonly NXDOMAIN: 3;
  readonly NOTIMP: 4;
  readonly REFUSED: 5;
};
export type Rcode = Values<typeof Rcode>;

/** DNS resource record types (the IANA registry; a subset is shown). */
export declare const RecordType: {
  readonly A: 1;
  readonly NS: 2;
  readonly CNAME: 5;
  readonly MX: 15;
  readonly TXT: 16;
  readonly AAAA: 28;
  readonly SRV: 33;
  readonly SVCB: 64;
  readonly HTTPS: 65;
};
export type RecordType = Values<typeof RecordType>;

/** Well-known ports (the IANA service registry). */
export declare const Port: { readonly Dns: 53; readonly Http: 80; readonly Https: 443; readonly DnsOverTls: 853 };
export type Port = Values<typeof Port>;

/** HTTP status codes (the IANA registry, generated in full; a subset is shown). */
export declare const Status: {
  readonly Continue: 100;
  readonly Ok: 200;
  readonly NoContent: 204;
  readonly MovedPermanently: 301;
  readonly Found: 302;
  readonly SeeOther: 303;
  readonly NotModified: 304;
  readonly TemporaryRedirect: 307;
  readonly PermanentRedirect: 308;
  readonly BadRequest: 400;
  readonly NotFound: 404;
  readonly InternalServerError: 500;
};
/** What a program sends. A status received from a peer is a plain `number`: any integer from 100 to 599 may arrive. */
export type Status = Values<typeof Status>;

/** HTTP methods (the IANA registry). */
export declare const Method: {
  readonly Get: 'GET';
  readonly Head: 'HEAD';
  readonly Post: 'POST';
  readonly Put: 'PUT';
  readonly Delete: 'DELETE';
  readonly Connect: 'CONNECT';
  readonly Options: 'OPTIONS';
  readonly Patch: 'PATCH';
};
export type Method = Values<typeof Method>;

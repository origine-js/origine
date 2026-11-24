// `origine:@std/abi`: every origine-defined enum the vtable takes or returns, as named constants.
// Pure data, generated from the Zig/Rust enums (`gen_contracts`), so a value is written in exactly one place.
// Programs never spell a value: they write `Access.Read`, not `'read'`. Values are strings so they survive
// logs, JSON and structured clone unchanged. Numbers defined by a standard live in `origine:@std/iana`.

type Values<T> = T[keyof T];

/** What a filesystem handle may do. */
export declare const Access: { readonly Read: 'read'; readonly Write: 'write'; readonly ReadWrite: 'read-write' };
export type Access = Values<typeof Access>;

/** Which side `stream.shutdown` ends, as `shutdown(2)`. */
export declare const Shutdown: { readonly Read: 'read'; readonly Write: 'write'; readonly Both: 'both' };
export type Shutdown = Values<typeof Shutdown>;

/** The loop backends. `Auto` is only a request; a loop reports the one that runs. */
export declare const Backend: { readonly Auto: 'auto'; readonly Uring: 'uring'; readonly Kqueue: 'kqueue'; readonly Threaded: 'threaded' };
export type Backend = Exclude<Values<typeof Backend>, 'auto'>;
export type BackendChoice = Values<typeof Backend>;

export declare const Family: { readonly V4: 'v4'; readonly V6: 'v6'; readonly Any: 'any' };
export type Family = Values<typeof Family>;
/** The family of one address: `Any` only asks for either. */
export type IpFamily = Exclude<Family, typeof Family.Any>;

/** The URL schemes `api.net.http` speaks. */
export declare const Scheme: { readonly Http: 'http'; readonly Https: 'https' };
export type Scheme = Values<typeof Scheme>;

export declare const FileKind: { readonly File: 'file'; readonly Dir: 'dir'; readonly Symlink: 'symlink'; readonly Other: 'other' };
export type FileKind = Values<typeof FileKind>;

/** The two fs tables: `api.fs.sync.mode` and `api.fs.on(loop).mode`. */
export declare const FsMode: { readonly Sync: 'sync'; readonly Async: 'async' };
export type FsMode = Values<typeof FsMode>;

export declare const Stdio: { readonly In: 'stdin'; readonly Out: 'stdout'; readonly Err: 'stderr' };
export type Stdio = Values<typeof Stdio>;

/** A QUIC stream's direction. */
export declare const Direction: { readonly Bidi: 'bidi'; readonly Uni: 'uni' };
export type Direction = Values<typeof Direction>;

/** The kinds of event `api.net.h3.next` answers (and `H3Sink` has a handler for each). */
export declare const H3EventType: {
  readonly Headers: 'headers';
  readonly Data: 'data';
  readonly End: 'end';
  readonly Reset: 'reset';
  readonly Goaway: 'goaway';
};
export type H3EventType = Values<typeof H3EventType>;

/** The read side of a handle: free, taken by a pending pull, or taken by a subscription. */
export declare const ReadState: { readonly Idle: 'idle'; readonly Pull: 'pull'; readonly Event: 'event' };
export type ReadState = Values<typeof ReadState>;

/** How a request body is supplied. Bytes are passed directly instead. */
export declare const Body: { readonly None: 'none'; readonly Stream: 'stream' };
export type Body = Values<typeof Body>;

export declare const TlsVersion: { readonly V12: 'tls1.2'; readonly V13: 'tls1.3' };
export type TlsVersion = Values<typeof TlsVersion>;

/** `H1` needs the optional `http1` extension (`Unsupported` without it). */
export declare const HttpVersion: { readonly H1: 'http/1.1'; readonly H2: 'h2'; readonly H3: 'h3' };
export type HttpVersion = Values<typeof HttpVersion>;

export declare const DnsTransport: { readonly Udp: 'udp'; readonly Tcp: 'tcp'; readonly Tls: 'tls'; readonly Https: 'https'; readonly Quic: 'quic' };
export type DnsTransport = Values<typeof DnsTransport>;

export declare const Dnssec: { readonly Off: 'off'; readonly Validate: 'validate' };
export type Dnssec = Values<typeof Dnssec>;

export declare const NetRule: { readonly Connect: 'connect'; readonly Listen: 'listen' };
export type NetRule = Values<typeof NetRule>;

/** How a QUIC connection ended. */
export declare const QuicClose: {
  readonly Local: 'local';
  readonly Peer: 'peer';
  readonly Transport: 'transport';
  readonly Idle: 'idle';
  readonly HandshakeTimeout: 'handshake-timeout';
  readonly StatelessReset: 'stateless-reset';
};
export type QuicClose = Values<typeof QuicClose>;

export declare const IsolateStatus: { readonly Completed: 'completed'; readonly Failed: 'failed'; readonly Terminated: 'terminated' };
export type IsolateStatus = Values<typeof IsolateStatus>;

/** The stage an isolate or a module failed in: context of `IsolateExit` and `ModuleError`. */
export declare const Stage: {
  readonly Resolve: 'resolve';
  readonly Load: 'load';
  readonly Transform: 'transform';
  readonly Compile: 'compile';
  readonly Link: 'link';
  readonly Evaluate: 'evaluate';
  readonly Main: 'main';
};
export type Stage = Values<typeof Stage>;

/** Why a certificate was refused: context of `ErrorKind.CertificateRejected`. Follows rustls' `CertificateError`. */
export declare const CertReason: {
  readonly UnknownIssuer: 'unknown-issuer';
  readonly Expired: 'expired';
  readonly NotValidYet: 'not-valid-yet';
  readonly NotValidForName: 'not-valid-for-name';
  readonly Revoked: 'revoked';
  readonly BadSignature: 'bad-signature';
  readonly BadEncoding: 'bad-encoding';
  readonly Other: 'other';
};
export type CertReason = Values<typeof CertReason>;

/** The protocol a `ProtocolError` or `StreamReset` is about. */
export declare const Protocol: { readonly Tls: 'tls'; readonly H1: 'http/1.1'; readonly H2: 'h2'; readonly H3: 'h3'; readonly Quic: 'quic'; readonly Dns: 'dns' };
export type Protocol = Values<typeof Protocol>;

/**
 * The extensions: the units the runtime is built from (../extensions.md). A build has a subset, a host may be given
 * fewer, and `api.sys.host.extensions()` lists what is there. The value is the extension's name in the manifest.
 * This table, like every table here, is complete in every build: a name whose extension is absent is still a
 * value, and using what it stands for is `Unsupported`.
 */
export declare const Extension: {
  readonly Host: 'host';
  readonly Stdio: 'stdio';
  readonly Time: 'time';
  readonly Random: 'random';
  readonly Fs: 'fs';
  readonly Loop: 'loop';
  readonly Stream: 'stream';
  readonly Net: 'net';
  readonly Tls: 'tls';
  readonly Quic: 'quic';
  readonly H2: 'h2';
  readonly H3: 'h3';
  readonly Http: 'http';
  /** HTTP/1.1 for `api.net.http`. Optional and off in the default build. */
  readonly Http1: 'http1';
  readonly Dns: 'dns';
  readonly Channel: 'channel';
  readonly Isolate: 'isolate';
  readonly Graph: 'graph';
  readonly TypeScript: 'typescript';
};
export type Extension = Values<typeof Extension>;

/**
 * Every failure kind: one meaning each. Names are Rust's `std::io::ErrorKind` where it has one. There is one
 * table (the old `IoErrno` / `HostErrno` split and `StaleHandle` are gone) and no public number: the name is
 * the value. The OS's own number, when there is one, is `error.os`.
 */
export declare const ErrorKind: {
  // files
  readonly NotFound: 'NotFound';
  readonly AlreadyExists: 'AlreadyExists';
  readonly NotADirectory: 'NotADirectory';
  readonly IsADirectory: 'IsADirectory';
  readonly DirectoryNotEmpty: 'DirectoryNotEmpty';
  readonly FilesystemLoop: 'FilesystemLoop';
  readonly InvalidFilename: 'InvalidFilename';
  readonly CrossesDevices: 'CrossesDevices';
  readonly ReadOnlyFilesystem: 'ReadOnlyFilesystem';
  readonly StorageFull: 'StorageFull';
  readonly FileTooLarge: 'FileTooLarge';
  readonly QuotaExceeded: 'QuotaExceeded';
  readonly TooManyOpenFiles: 'TooManyOpenFiles';
  readonly Io: 'Io';
  // authority and arguments
  readonly PermissionDenied: 'PermissionDenied';
  readonly Unsupported: 'Unsupported';
  readonly InvalidInput: 'InvalidInput';
  readonly InvalidData: 'InvalidData';
  // handles and operations
  readonly BadHandle: 'BadHandle';
  readonly ResourceBusy: 'ResourceBusy';
  readonly Canceled: 'Canceled';
  readonly TimedOut: 'TimedOut';
  readonly WouldBlock: 'WouldBlock';
  // network
  readonly ConnectionRefused: 'ConnectionRefused';
  readonly ConnectionReset: 'ConnectionReset';
  readonly BrokenPipe: 'BrokenPipe';
  readonly AddressInUse: 'AddressInUse';
  readonly NotConnected: 'NotConnected';
  readonly MessageTooLong: 'MessageTooLong';
  readonly UnexpectedEof: 'UnexpectedEof';
  // protocols (each carries typed context, see `ErrorContext` in `origine:@std/errors`)
  readonly CertificateRejected: 'CertificateRejected';
  readonly TlsAlert: 'TlsAlert';
  readonly NoApplicationProtocol: 'NoApplicationProtocol';
  readonly ProtocolError: 'ProtocolError';
  readonly StreamReset: 'StreamReset';
  readonly StreamStopped: 'StreamStopped';
  readonly ServerFailure: 'ServerFailure';
  // programs
  readonly Stalled: 'Stalled';
  readonly Unexpected: 'Unexpected';
};
export type ErrorKind = Values<typeof ErrorKind>;

/**
 * The name of a vtable function, `'<namespace>.<function>'` (`Op.TcpConnect === 'tcp.connect'`): what
 * `error.op` holds. Generated from the native tables, one constant per function.
 */
export type Op = `${string}.${string}`;
export declare const Op: Readonly<Record<string, Op>>;

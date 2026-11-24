// `origine:@std/http`: the message-level client (`fetch`) and server. Pure JS over `api.net.http`: pooling, protocol
// selection (HTTP/2, HTTP/3, and HTTP/1.1 where that optional extension is built), redirects and framing are
// native; this module only shapes them.
// Frame-level HTTP/2 (`api.net.h2`) and stream-level HTTP/3 (`api.net.h3`) are used as tables; `origine:@std/h2` and
// `origine:@std/h3` only add the async iteration of a session.

import type {
  Fields,
  HttpClient,
  HttpClientOptions,
  HttpExchange,
  HttpPoolStat,
  HttpRequestHead,
  HttpServer,
  HttpServerOptions,
} from '../api.d.ts';
import type { Body, HttpVersion } from 'origine:@std/abi';
import type { Method, Status } from 'origine:@std/iana';
import type { OrigineError } from 'origine:@std/errors';
import type { Loop, Resource, Subscription } from 'origine:@std/loop';
import type { Stream } from 'origine:@std/stream';

/** Header fields: an ordered list, duplicates kept, names compared case-insensitively. Plain JS data. */
export declare class Headers implements Iterable<readonly [name: string, value: string]> {
  constructor(fields?: Fields);
  readonly length: number;
  append(name: string, value: string): this;
  /** The first value of `name`, or `undefined`. */
  get(name: string): string | undefined;
  getAll(name: string): readonly string[];
  has(name: string): boolean;
  /** The list as the vtable takes it. */
  toFields(): Fields;
  [Symbol.iterator](): IterableIterator<readonly [name: string, value: string]>;
}

export interface FetchInit {
  /** Default `Method.Get`. */
  readonly method?: Method;
  readonly headers?: Headers | Fields;
  /** Bytes, or `Body.Stream` to write the body through `response.exchange` (default `Body.None`). */
  readonly body?: ArrayBuffer | ArrayBufferView | Body;
  /** Milliseconds until the response head; later the request is cancelled and rejects `TimedOut`. */
  readonly timeout?: number;
}

/** One request and its response. Holds a connection slot until it is disposed: `await using res = await client.fetch(url)`. */
export declare class Response extends Resource<HttpExchange> {
  private constructor();
  /** As received: any integer from 100 to 599 may arrive, so this is not narrowed to `Status`. */
  readonly status: number;
  readonly headers: Headers;
  readonly version: HttpVersion;
  /** The URL of the last hop. */
  readonly url: string;
  readonly redirects: number;
  /** The body. Its leases are the flow control: a chunk that is still held holds the peer back. */
  readonly body: Stream<'http'>;
  /** The whole body, at most `limit` bytes (`FileTooLarge` beyond it). */
  bytes(limit: number): Promise<Uint8Array>;
  /** The whole body as UTF-8 text (`InvalidData` if it is not). */
  text(limit: number): Promise<string>;
  /** Trailing fields, once the body was read to its end. */
  trailers(): Promise<Headers | undefined>;
}

export declare class Client extends Resource<HttpClient> {
  private constructor();
  /** Every option is required: versions, trust, resolver, limits, pool and redirect rules are all choices. */
  static create(loop: Loop, options: HttpClientOptions): Client;
  /** Sends a request and resolves when the final response head arrived. */
  fetch(url: string, init?: FetchInit): Promise<Response>;
  stat(): HttpPoolStat;
}

/** A request a server received. Answer it with `respond`, then write and end `body`. */
export declare class Exchange extends Resource<HttpExchange> {
  private constructor();
  readonly request: HttpRequestHead;
  readonly headers: Headers;
  /** Reads the request body, writes the response body. */
  readonly body: Stream<'http'>;
  /** Queues the response head. */
  respond(status: Status, headers?: Headers | Fields): void;
  /** `respond`, the whole body and the end of the stream in one call. */
  send(status: Status, headers: Headers | Fields, body: ArrayBuffer | ArrayBufferView): Promise<void>;
}

export interface ServerHandlers {
  request(exchange: Exchange): void;
  error(error: OrigineError): void;
}

export declare class Server extends Resource<HttpServer> implements AsyncIterable<Exchange> {
  private constructor();
  static create(loop: Loop, options: HttpServerOptions): Server;
  /** Pull: the next request. */
  accept(): Promise<Exchange>;
  subscribe(handlers: ServerHandlers): Subscription;
  /** Stops accepting; requests in flight finish. */
  drain(): Promise<void>;
  [Symbol.asyncIterator](): AsyncIterableIterator<Exchange>;
}

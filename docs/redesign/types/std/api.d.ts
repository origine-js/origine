// `origine:@std/api`: composing and attenuating a vtable. Pure JS.
// `api` is data: a frozen object of frozen groups and function tables (`api.net.quic`, `api.fs`). Narrowing it is building another one.

import type { Api, ApiTables, Namespace, Table } from '../api.d.ts';

/**
 * A new frozen `api` whose namespaces listed in `tables` are replaced (`{ net: { quic } }` replaces `api.net.quic` and leaves the rest of `net`). A table is any object of the namespace's
 * shape: the native one, a wrapper that checks arguments first, or a full JS implementation. This is how a
 * program narrows or virtualises authority before handing `api` to code it trusts less.
 */
export declare function override(api: Api, tables: ApiTables): Api;

/** A new frozen `api` in which every function of the named namespaces throws `PermissionDenied`. */
export declare function deny(api: Api, namespaces: readonly Namespace[]): Api;

/** A table of `namespace`'s shape in which every function throws `PermissionDenied`: the building block of `deny`. */
export declare function denied<N extends Namespace>(api: Api, namespace: N): Table<N>;

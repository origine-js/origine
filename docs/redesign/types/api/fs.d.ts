// `api.d.ts`, one file per extension: fs (`api.fs`).
// The rules and the conventions of the whole vtable are in ../api.d.ts and ../../api.md.

import type { Access, FileKind, FsMode } from 'origine:@std/abi';
import type { BytesLike, Dir, DirList, File, HandleClass, Loop } from './core.d.ts';

export interface OpenOptions {
  readonly read: boolean;
  readonly write: boolean;
  readonly create: boolean;
  /** Fail `AlreadyExists` when the file exists. */
  readonly createNew: boolean;
  readonly truncate: boolean;
  readonly append: boolean;
}

export interface Metadata {
  readonly kind: FileKind;
  /** Size in bytes. */
  readonly len: number;
  /** Milliseconds since the Unix epoch. */
  readonly modified: number;
}

export interface DirEntry {
  readonly name: string;
  readonly kind: FileKind;
}

type Result<M extends FsMode, T> = M extends 'sync' ? T : Promise<T>;

/**
 * The filesystem operations. Two tables have this shape: `api.fs.sync` blocks the isolate thread, `api.fs.on(loop)`
 * runs on `loop`; the names and arguments are the same. Every path is relative to a `Dir` handle, which is the
 * authority: there is no ambient path, no `cwd` and no id. A path cannot leave its directory (`..`, an absolute
 * path and a symlink that leads out are `PermissionDenied`).
 */
export interface FsOps<M extends FsMode> {
  readonly mode: M;
  openDir(dir: Dir, path: string): Result<M, Dir>;
  openFile(dir: Dir, path: string, options: OpenOptions): Result<M, File>;
  createDir(dir: Dir, path: string): Result<M, void>;
  createDirAll(dir: Dir, path: string): Result<M, void>;
  removeFile(dir: Dir, path: string): Result<M, void>;
  removeDir(dir: Dir, path: string): Result<M, void>;
  removeDirAll(dir: Dir, path: string): Result<M, void>;
  rename(dir: Dir, from: string, toDir: Dir, to: string): Result<M, void>;
  /** Follows a final symlink. */
  metadata(dir: Dir, path: string): Result<M, Metadata>;
  symlinkMetadata(dir: Dir, path: string): Result<M, Metadata>;
  /** A listing of the directory at `path`, with its own descriptor and cursor; a child of `dir`. */
  listDir(dir: Dir, path: string): Result<M, DirList>;
  /** The next entries of the listing, at most `max`; empty at the end. */
  next(list: DirList, max: number): Result<M, readonly DirEntry[]>;
  stat(file: File): Result<M, Metadata>;
  /** Reads at the file's position into `buffer`: the count, 0 at the end. Async: read into host memory and copied into `buffer` when the read completes (one extra copy; `buffer` is never detached). */
  read(file: File, buffer: Uint8Array): Result<M, number>;
  readAt(file: File, buffer: Uint8Array, offset: number): Result<M, number>;
  /** The rest of the file, at most `limit` bytes (`FileTooLarge` beyond it). */
  readToEnd(file: File, limit: number): Result<M, Uint8Array>;
  /** Writes at the file's position: the count taken. Async: copied at the call. */
  write(file: File, bytes: BytesLike): Result<M, number>;
  writeAt(file: File, bytes: BytesLike, offset: number): Result<M, number>;
  setLen(file: File, len: number): Result<M, void>;
  syncAll(file: File): Result<M, void>;
  syncData(file: File): Result<M, void>;
}

export interface FsVt {
  readonly Dir: HandleClass<Dir>;
  readonly File: HandleClass<File>;
  readonly DirList: HandleClass<DirList>;
  /** A directory below the embedder's root, with `access` (`PermissionDenied` above the ceiling; never downgraded). */
  root(path: string, access: Access): Dir;
  /** The same directory with less access (`PermissionDenied` when `access` is not a subset). Its own handle, disposed on its own. */
  restrict(dir: Dir, access: Access): Dir;
  access(handle: Dir | File): Access;
  readonly sync: FsOps<'sync'>;
  /** The operations running on `loop`. One table per loop: the same object on every call. */
  on(loop: Loop): FsOps<'async'>;
}

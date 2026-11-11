// `origine:@std/fs`: the one filesystem wrapper, in Rust's `std::fs` vocabulary (camelCase, like the rest of std).
// Pure JS over an `FsOps` table: `api.fs.sync` (blocking) or `api.fs.on(loop)` (on a loop), or any object of that
// shape (a memory fs, an overlay). It replaces both `origine:@std/io` (Zig style) and the snake_case `origine:@std/fs`.

import type { Api, Dir, DirEntry, File as FileHandle, FsOps, Metadata, OpenOptions } from '../api.d.ts';
import type { FsMode } from 'origine:@std/abi';
import type { Loop } from 'origine:@std/loop';

type Result<M extends FsMode, T> = M extends 'sync' ? T : Promise<T>;
type Closing<M extends FsMode> = M extends 'sync' ? Disposable : AsyncDisposable;

/** Contents a write accepts: bytes, or a string encoded as UTF-8. */
export type Contents = string | ArrayBuffer | ArrayBufferView;

interface FileMethods<M extends FsMode> {
  readonly handle: FileHandle;
  metadata(): Result<M, Metadata>;
  /** Reads at the position into `buffer`: the count, 0 at the end. */
  read(buffer: Uint8Array): Result<M, number>;
  readAt(buffer: Uint8Array, offset: number): Result<M, number>;
  /** Fills `buffer` (`UnexpectedEof` when the file ends first). */
  readExact(buffer: Uint8Array): Result<M, void>;
  /** The rest of the file, at most `limit` bytes. */
  readToEnd(limit: number): Result<M, Uint8Array>;
  /** The rest of the file as text (`InvalidData` if it is not UTF-8). */
  readToString(limit: number): Result<M, string>;
  /** Writes once: the count taken. Copies. */
  write(bytes: Contents): Result<M, number>;
  writeAll(bytes: Contents): Result<M, void>;
  writeAt(bytes: Contents, offset: number): Result<M, number>;
  setLen(len: number): Result<M, void>;
  syncAll(): Result<M, void>;
  syncData(): Result<M, void>;
}

/** An open file, released by `using file = fs.open(...)` on a sync table and `await using` on an async one. */
export type File<M extends FsMode> = FileMethods<M> & Closing<M>;

interface FsMethods<M extends FsMode> {
  /** The table every call goes through. */
  readonly ops: FsOps<M>;
  /** The directory every path is relative to: the authority. */
  readonly dir: Dir;
  read(path: string, limit: number): Result<M, Uint8Array>;
  readToString(path: string, limit: number): Result<M, string>;
  /** Creates or truncates `path` and writes `contents`. */
  write(path: string, contents: Contents): Result<M, void>;
  /** The entries of a directory, collected. */
  readDir(path: string): Result<M, readonly DirEntry[]>;
  metadata(path: string): Result<M, Metadata>;
  symlinkMetadata(path: string): Result<M, Metadata>;
  /** `false` only for `NotFound`; every other failure is thrown. */
  tryExists(path: string): Result<M, boolean>;
  copy(from: string, to: string): Result<M, number>;
  createDir(path: string): Result<M, void>;
  createDirAll(path: string): Result<M, void>;
  removeFile(path: string): Result<M, void>;
  removeDir(path: string): Result<M, void>;
  removeDirAll(path: string): Result<M, void>;
  rename(from: string, to: string): Result<M, void>;
  /** Opens for reading. */
  open(path: string): Result<M, File<M>>;
  /** Creates or truncates, for writing. */
  create(path: string): Result<M, File<M>>;
  openWith(path: string, options: OpenOptions): Result<M, File<M>>;
  /** A wrapper confined to the subdirectory `path`: its own handle, disposed with it. */
  subdir(path: string): Result<M, Fs<M>>;
}

export type Fs<M extends FsMode> = FsMethods<M> & Closing<M>;

export declare const Fs: {
  /** Blocking operations on the isolate thread. */
  sync(api: Api, dir: Dir): Fs<'sync'>;
  /** Operations that run on `loop`. */
  on(loop: Loop, dir: Dir): Fs<'async'>;
  /** Over any table of the `FsOps` shape: a memory fs, an overlay, a recorder. */
  over<M extends FsMode>(ops: FsOps<M>, dir: Dir): Fs<M>;
};

//! `native.fsAsync.*`: the async twins of the sync fs natives (`src/api/fs.zig`), taking the same
//! arguments (handles flattened as `fs, id`) and resolving with the same results. The grant is
//! found by the `fs` of the handle; all logic is in `origine_api_fs`.
//!
//! Each native is `native.fsAsync.<camelCase>` in JS (its `path`) and is listed in `registry.rs`.

use std::any::Any;
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::os::fd::{AsFd, IntoRawFd, OwnedFd};
use std::future::Future;
use std::rc::Rc;

use origine_api_core::{NativeError, errno};
use origine_api_fs::{Access, DirListing, Grant, Stat};
use origine_io::fs::Dir;

use crate::decode::{DirRef, FileRef, Limit};
use crate::runtime;
use crate::native;
use crate::native::{ScopeKey, host_mut};
use crate::runtime::{Guest, Op, RuntimeGuest};
use crate::pinned::{self, GuestBuf};
use crate::{ArrayBufferArg, HostState, IntoJs};
use origine_api_core::pin;
use crate::runtime::RuntimeHost as _;

/// Names `subject` (what the caller passed) on whatever `call` fails with, at call time or when its
/// future settles. The name is moved in, so a call that succeeds allocates nothing for it.
fn named<T, F>(
    subject: String,
    call: Result<F, NativeError>,
) -> Result<impl Future<Output = Result<T, NativeError>> + use<T, F>, NativeError>
where
    F: Future<Output = Result<T, NativeError>>,
{
    match call {
        Ok(future) => Ok(async move { future.await.map_err(|err| err.with_subject(subject)) }),
        Err(err) => Err(err.with_subject(subject)),
    }
}

/// The result of `request`: `{ id }`.
#[derive(crate::IntoJs)]
pub struct GrantOpened {
    id: u32,
}

/// `native.fsAsync.request(ioId, root, access)`: opens `root` (relative to the embedder's fs root)
/// as a grant bound to runtime `ioId`. Rejects `BadHandle` (runtime unknown/closed/foreign),
/// `PermissionDenied` (no async fs configured), `InvalidInput`, or the OS error of opening the root.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.request")]
fn fs_async_request<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    key: ScopeKey,
    io: u32,
    root: String,
    access: u32,
) -> Result<Op<'s, impl Future<Output = Result<GrantOpened, NativeError>> + use<>>, NativeError> {
    let (runtime, id, access, base, root) = host_mut(scope)?.prepare_grant(key, io, &root, access)?;
    let slot: Rc<RefCell<Option<Rc<Grant>>>> = Rc::default();
    let filled = Rc::clone(&slot);
    let future = async move {
        let checked = if access.confined { origine_api_fs::confine(&base, &root, true).await } else { Ok(()) };
        let opened = match checked {
            Ok(()) => base.open_dir(&root).await.map_err(NativeError::from),
            Err(err) => Err(err),
        };
        let _ = base.close().await;
        *filled.borrow_mut() = Some(Grant::new(id, access, opened?));
        Ok(GrantOpened { id })
    };
    let hook = Box::new(move |scope: &mut v8::PinScope<'_, '_>| {
        let grant = slot.borrow_mut().take().ok_or(NativeError::Errno(errno::CANCELED))?;
        host_mut(scope)?.register_grant(key, runtime, grant)
    });
    Ok(Op::new(runtime, future).with_hook(hook))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.openFile")]
fn fs_async_open_file(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
    bits: u32,
) -> Result<Op<'static, impl Future<Output = Result<u32, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.open_file(dir.id, &path, bits);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.openDir")]
fn fs_async_open_dir(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<u32, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.open_dir(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

/// `stat(fs, id, path)`: `std::fs::metadata`, follows a final symlink (see `symlinkStat`).
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.stat")]
fn fs_async_stat(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<Stat, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.stat(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.symlinkStat")]
fn fs_async_symlink_stat(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<Stat, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.symlink_stat(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.createDir")]
fn fs_async_create_dir(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.create_dir(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.deleteFile")]
fn fs_async_delete_file(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.delete_file(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.readDir")]
fn fs_async_read_dir(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
) -> Result<Op<'static, impl Future<Output = Result<DirListing, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    Ok(Op::new(runtime, g.read_dir(dir.id)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.readAll")]
fn fs_async_read_all(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    limit: Limit,
) -> Result<Op<'static, impl Future<Output = Result<Vec<u8>, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.read_all(file.id, limit.0)?))
}

/// Writes copy the guest's bytes at call time and never touch its buffer; the `*Move` natives
/// below transfer (detach) it instead and fail `Unsupported` when they cannot.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.writeAll")]
fn fs_async_write_all(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    data: ArrayBufferArg<'_>,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.write_all_with(file.id, Box::new(|| pinned::copy_for_write(&data)))?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.writeMoveAll")]
fn fs_async_write_move_all(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    data: ArrayBufferArg<'_>,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.write_all_with(file.id, Box::new(|| pinned::pin_for_move(&data)))?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.close")]
fn fs_async_close(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.close(file.id)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.closeDir")]
fn fs_async_close_dir(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    Ok(Op::new(runtime, g.close_dir(dir.id)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.createDirPath")]
fn fs_async_create_dir_path(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.create_dir_path(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.deleteDir")]
fn fs_async_delete_dir(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.delete_dir(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.deleteTree")]
fn fs_async_delete_tree(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    path: String,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    let call = g.delete_tree(dir.id, &path);
    Ok(Op::new(runtime, named(path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.rename")]
fn fs_async_rename(
    host: &mut HostState,
    key: ScopeKey,
    dir: DirRef,
    old_path: String,
    new_dir: DirRef,
    new_path: String,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, dir.fs)?;
    if new_dir.fs != dir.fs {
        return Err(NativeError::Errno(errno::BAD_HANDLE));
    }
    let call = g.rename(dir.id, &old_path, new_dir.id, &new_path);
    Ok(Op::new(runtime, named(old_path, call)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileStat")]
fn fs_async_file_stat(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
) -> Result<Op<'static, impl Future<Output = Result<Stat, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_stat(file.id)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileWrite")]
fn fs_async_file_write(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    data: ArrayBufferArg<'_>,
) -> Result<Op<'static, impl Future<Output = Result<usize, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_write_with(file.id, Box::new(|| pinned::copy_for_write(&data)))?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileWriteMove")]
fn fs_async_file_write_move(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    data: ArrayBufferArg<'_>,
) -> Result<Op<'static, impl Future<Output = Result<usize, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_write_with(file.id, Box::new(|| pinned::pin_for_move(&data)))?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.filePwriteAll")]
fn fs_async_file_pwrite_all(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    data: ArrayBufferArg<'_>,
    offset: u64,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_pwrite_all_with(file.id, offset, Box::new(|| pinned::copy_for_write(&data)))?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.filePwriteMoveAll")]
fn fs_async_file_pwrite_move_all(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    data: ArrayBufferArg<'_>,
    offset: u64,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_pwrite_all_with(file.id, offset, Box::new(|| pinned::pin_for_move(&data)))?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileSetLength")]
fn fs_async_file_set_length(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    length: u64,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_set_length(file.id, length)?))
}

#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileSync")]
fn fs_async_file_sync(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::new(runtime, g.file_sync(file.id)?))
}

/// Reads into the guest buffer at completion (it must still be attached); resolves the count.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileRead")]
fn fs_async_file_read<'s>(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    buffer: ArrayBufferArg<'s>,
) -> Result<Op<'s, impl Future<Output = Result<usize, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::reading(runtime, g.file_read(file.id, buffer.len(), None)?, buffer))
}

/// Reads into the guest buffer at completion (it must still be attached); resolves the count.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.filePread")]
fn fs_async_file_pread<'s>(
    host: &mut HostState,
    key: ScopeKey,
    file: FileRef,
    buffer: ArrayBufferArg<'s>,
    offset: u64,
) -> Result<Op<'s, impl Future<Output = Result<usize, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host.grant(key, file.fs)?;
    Ok(Op::reading(runtime, g.file_read(file.id, buffer.len(), Some(offset))?, buffer))
}

// ---- zero-copy reads -------------------------------------------------------------------------

/// The resolution of `fileReadInto` / `filePreadInto` before the glue wraps it: `{ bytes, buffer }`.
pub enum ReadInto {
    /// The guest buffer was pinned: `buffer` is a NEW `ArrayBuffer` over the same store (the
    /// guest's original `ArrayBuffer` stays detached).
    Pinned { bytes: usize, store: v8::SharedRef<v8::BackingStore> },
    /// An empty buffer, which needs no pin: the [`native::Wrap`] resolves
    /// `{ bytes: 0, buffer: <that buffer> }`. Encoded as the bare count until then.
    Copied { bytes: usize },
}

impl<'s> IntoJs<'s> for ReadInto {
    fn into_js(self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        match self {
            ReadInto::Pinned { bytes, store } => {
                // Re-attaches the store the guest's buffer was detached from (see `pinned`).
                let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
                read_result(scope, bytes, buffer.into())
            }
            ReadInto::Copied { bytes } => bytes.into_js(scope),
        }
    }
}

fn read_result<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    bytes: usize,
    buffer: v8::Local<'s, v8::ArrayBufferBase>,
) -> Result<v8::Local<'s, v8::Value>, NativeError> {
    let object = crate::encode::new_object(scope);
    crate::encode::set(scope, object, "bytes", bytes)?;
    crate::encode::set(scope, object, "buffer", buffer)?;
    Ok(object.into())
}

/// The resolution of `fileReadAlloc` / `filePreadAlloc`: a `Uint8Array` of the bytes read.
pub struct AllocRead {
    bytes: usize,
    /// The store the read filled (`None` for a zero-length read).
    store: Option<v8::SharedRef<v8::BackingStore>>,
}

impl AllocRead {
    pub(crate) fn new(bytes: usize, store: Option<v8::SharedRef<v8::BackingStore>>) -> AllocRead {
        AllocRead { bytes, store }
    }
}

impl<'s> IntoJs<'s> for AllocRead {
    fn into_js(self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        let buffer = match &self.store {
            Some(store) if pin::should_compact(self.bytes, store.byte_length()) => compact(scope, store, self.bytes),
            Some(store) => v8::ArrayBuffer::with_backing_store(scope, store),
            None => v8::ArrayBuffer::new(scope, 0),
        };
        v8::Uint8Array::new(scope, buffer, 0, self.bytes).map(Into::into).ok_or_else(|| NativeError::range_error("buffer too large"))
    }
}

/// A new `ArrayBuffer` holding the first `bytes` bytes of `store` (the rest of a short read is
/// dropped with the store).
fn compact<'s>(scope: &mut v8::PinScope<'s, '_>, store: &v8::SharedRef<v8::BackingStore>, bytes: usize) -> v8::Local<'s, v8::ArrayBuffer> {
    let buffer = v8::ArrayBuffer::new(scope, bytes);
    if let (Some(dst), Some(src)) = (buffer.data().filter(|_| bytes > 0), store.data()) {
        // SAFETY: `bytes <= store.byte_length() / 2` (see `should_compact`), so `src` has `bytes`
        // readable bytes, all initialized by the completed read or zeroed by V8; `dst` is the
        // fresh buffer's `bytes` writable bytes. They are separate allocations.
        unsafe { std::ptr::copy_nonoverlapping(src.as_ptr().cast::<u8>(), dst.as_ptr().cast::<u8>(), bytes) };
    }
    buffer
}

/// Starts a read into the guest buffer `buffer` (`offset` `None` = the file position).
fn read_into<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    key: ScopeKey,
    file: FileRef,
    buffer: ArrayBufferArg<'s>,
    offset: Option<u64>,
) -> Result<Op<'s, impl Future<Output = Result<ReadInto, NativeError>> + use<>>, NativeError> {
    let (g, runtime) = host_mut(scope)?.grant(key, file.fs)?;
    let copied = Cell::new(false);
    let started = g.file_read_into_with(
        file.id,
        offset,
        Box::new(|| {
            let (buf, copy) = pinned::pin_for_read(&buffer)?;
            // Zero-copy or not at all: a buffer that cannot be detached is refused, like `net.readInto`.
            if copy && !buffer.is_empty() {
                return Err(NativeError::Errno(errno::UNSUPPORTED));
            }
            copied.set(copy);
            Ok(buf)
        }),
    )?;
    let cell: Rc<RefCell<Vec<u8>>> = Rc::default();
    let out = Rc::clone(&cell);
    let future = async move {
        let (bytes, buf) = started.await?;
        match buf {
            GuestBuf::Copied(mut data) => {
                data.truncate(bytes);
                *out.borrow_mut() = data;
                Ok(ReadInto::Copied { bytes })
            }
            pinned @ GuestBuf::Pinned(_) => {
                let store = pinned.into_store().ok_or(NativeError::Errno(errno::UNEXPECTED))?;
                Ok(ReadInto::Pinned { bytes, store })
            }
        }
    };
    let op = Op::new(runtime, future);
    if !copied.get() {
        return Ok(op);
    }
    // An empty buffer: nothing was detached, so it comes back as it is.
    let target = v8::Global::new(scope, buffer.buffer());
    let (start, len) = (buffer.offset(), buffer.len());
    Ok(op.with_wrap(Box::new(move |scope, _count| {
        let guest = v8::Local::new(scope, &target);
        let data = cell.borrow();
        native::copy_into(guest, start, len, &data)?;
        read_result(scope, data.len(), guest)
    })))
}

/// `fileReadInto(fs, id, buffer)`: one read at the file position straight into the guest buffer
/// (pinned and detached; `Unsupported`, untouched, when it cannot be detached). Resolves
/// `{ bytes, buffer: ArrayBuffer }`, see [`ReadInto`]; `buffer` is a new one over the same store.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileReadInto")]
fn fs_async_file_read_into<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    key: ScopeKey,
    file: FileRef,
    buffer: ArrayBufferArg<'s>,
) -> Result<Op<'s, impl Future<Output = Result<ReadInto, NativeError>> + use<>>, NativeError> {
    read_into(scope, key, file, buffer, None)
}

/// `filePreadInto(fs, id, buffer, offset)`: [`fs_async_file_read_into`] at `offset`.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.filePreadInto")]
fn fs_async_file_pread_into<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    key: ScopeKey,
    file: FileRef,
    buffer: ArrayBufferArg<'s>,
    offset: u64,
) -> Result<Op<'s, impl Future<Output = Result<ReadInto, NativeError>> + use<>>, NativeError> {
    read_into(scope, key, file, buffer, Some(offset))
}

/// Starts a read into a store of `len` bytes allocated by V8 (no guest object exists yet).
fn read_alloc(
    scope: &mut v8::PinScope<'_, '_>,
    key: ScopeKey,
    file: FileRef,
    len: u64,
    offset: Option<u64>,
) -> Result<Op<'static, impl Future<Output = Result<AllocRead, NativeError>> + use<>>, NativeError> {
    let len = usize::try_from(len).map_err(|_| NativeError::Errno(errno::FILE_TOO_LARGE)).and_then(pin::check_alloc_len)?;
    let (g, runtime) = host_mut(scope)?.grant(key, file.fs)?;
    let isolate: &mut v8::Isolate = scope;
    let started = g.file_read_into_with(file.id, offset, Box::new(|| pinned::alloc_for_read(isolate, len)))?;
    Ok(Op::new(runtime, async move {
        let (bytes, buf) = started.await?;
        Ok(AllocRead { bytes, store: buf.into_store() })
    }))
}

/// `fileReadAlloc(fs, id, len)`: allocates a V8 `ArrayBuffer` of `len` bytes (at most 256 MiB,
/// else `FileTooLarge`), reads once at the file position into it and resolves a `Uint8Array`
/// over the first `bytes` bytes of that buffer (empty at end of file).
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.fileReadAlloc")]
fn fs_async_file_read_alloc(
    scope: &mut v8::PinScope<'_, '_>,
    key: ScopeKey,
    file: FileRef,
    len: u64,
) -> Result<Op<'static, impl Future<Output = Result<AllocRead, NativeError>> + use<>>, NativeError> {
    read_alloc(scope, key, file, len, None)
}

/// `filePreadAlloc(fs, id, len, offset)`: [`fs_async_file_read_alloc`] at `offset`.
#[runtime::promise]
#[native(side_effect = "any", path = "fsAsync.filePreadAlloc")]
fn fs_async_file_pread_alloc(
    scope: &mut v8::PinScope<'_, '_>,
    key: ScopeKey,
    file: FileRef,
    len: u64,
    offset: u64,
) -> Result<Op<'static, impl Future<Output = Result<AllocRead, NativeError>> + use<>>, NativeError> {
    read_alloc(scope, key, file, len, Some(offset))
}

/// What the embedder configured (`origine_api_configure`).
pub(crate) struct FsConfig {
    pub root: Option<OwnedFd>,
    pub write: bool,
    pub asynchronous: bool,
}

/// A grant, the scope that owns it and the runtime it is bound to.
pub(crate) struct GrantRecord {
    grant: Rc<Grant>,
    owner: ScopeKey,
    runtime: u32,
}

/// The fs extension's state of one Host.
pub(crate) struct FsState {
    config: FsConfig,
    grants: BTreeMap<u32, Rc<GrantRecord>>,
    next_grant: u32,
}

pub(crate) trait FsHost {
    /// The fs extension's state.
    fn fs(&self) -> &FsState;
    /// The fs extension's state, mutably.
    fn fs_mut(&mut self) -> &mut FsState;
    /// The grant `fs` of `owner` and the runtime it is bound to; `BadHandle` if unknown, foreign
    /// or its runtime is closing.
    fn grant(&self, owner: ScopeKey, fs: u32) -> Result<(Rc<Grant>, u32), NativeError>;
    /// Prepares a grant over `root` (relative to the configured fs root) bound to runtime `io`.
    /// Returns the runtime, the grant id and the future that opens the root; the grant is
    /// registered by [`HostState::register_grant`] when the promise settles.
    fn prepare_grant(
        &mut self,
        owner: ScopeKey,
        io: u32,
        root: &str,
        access: u32,
    ) -> Result<(u32, u32, Access, Dir, String), NativeError>;
    /// Makes a freshly opened grant addressable. Fails with `Canceled` if its runtime went away.
    fn register_grant(&mut self, owner: ScopeKey, runtime: u32, grant: Rc<Grant>) -> Result<(), NativeError>;
}

impl FsHost for HostState {
    fn fs(&self) -> &FsState {
        self.ext(&SLOT).expect("the fs extension is in the registry")
    }

    fn fs_mut(&mut self) -> &mut FsState {
        self.ext_mut(&SLOT).expect("the fs extension is in the registry")
    }

    fn grant(&self, owner: ScopeKey, fs: u32) -> Result<(Rc<Grant>, u32), NativeError> {
        match self.fs().grants.get(&fs) {
            Some(record) if record.owner == owner && self.runtime().open_runtime(owner, record.runtime).is_ok() => {
                Ok((Rc::clone(&record.grant), record.runtime))
            }
            _ => Err(NativeError::Errno(errno::BAD_HANDLE)),
        }
    }

    fn prepare_grant(
        &mut self,
        owner: ScopeKey,
        io: u32,
        root: &str,
        access: u32,
    ) -> Result<(u32, u32, Access, Dir, String), NativeError> {
        let lp = Rc::clone(&self.runtime().open_runtime(owner, io)?.lp);
        let denied = || NativeError::Errno(errno::PERMISSION_DENIED);
        let access = Access::from_bits(access).ok_or(NativeError::Errno(errno::INVALID_INPUT))?;
        let fs = self.fs_mut();
        if !fs.config.asynchronous {
            return Err(denied());
        }
        let base = fs.config.root.as_ref().ok_or_else(denied)?;
        // The embedder's write ceiling: a request above it is rejected, never downgraded.
        if access.write && !fs.config.write {
            return Err(denied());
        }
        origine_api_fs::check_root(root)?;
        let base = base.as_fd().try_clone_to_owned()?;
        let id = fs.next_grant;
        fs.next_grant = id.checked_add(1).ok_or_else(denied)?;
        let dir = Dir::from_fd(&lp, base.into_raw_fd() as isize);
        Ok((io, id, access, dir, if root.is_empty() { ".".to_owned() } else { root.to_owned() }))
    }

    fn register_grant(&mut self, owner: ScopeKey, runtime: u32, grant: Rc<Grant>) -> Result<(), NativeError> {
        self.runtime().open_runtime(owner, runtime).map_err(|_| NativeError::Errno(errno::CANCELED))?;
        self.fs_mut().grants.insert(grant.id(), Rc::new(GrantRecord { grant, owner, runtime }));
        Ok(())
    }
}

struct FsGuest;

impl RuntimeGuest for FsGuest {
    /// Takes the grants of runtime `id` out of reach; they are released (their descriptors close) once its loop is quiet.
    fn canceled(&self, host: &mut HostState, id: u32) -> Vec<Box<dyn Any>> {
        let grants = &mut host.fs_mut().grants;
        let ids: Vec<u32> = grants.iter().filter(|(_, record)| record.runtime == id).map(|(grant, _)| *grant).collect();
        ids.into_iter().filter_map(|grant| grants.remove(&grant)).map(|record| Box::new(record) as Box<dyn Any>).collect()
    }
}

/// The guest the runtime extension calls on cancel.
pub static GUEST: Guest = Guest(&FsGuest);

fn state_new() -> Box<dyn Any> {
    Box::new(FsState { config: FsConfig { root: None, write: false, asynchronous: false }, grants: BTreeMap::new(), next_grant: 1 })
}

/// The fs root and what may be done under it.
fn configure(host: &mut HostState, cfg: &crate::OriginCfg) {
    let root = (cfg.fs_root_fd >= 0)
        .then(|| {
            // SAFETY: the caller of `origine_api_configure` guarantees the descriptor is open for the duration of the call.
            let borrowed = unsafe { std::os::fd::BorrowedFd::borrow_raw(cfg.fs_root_fd) };
            borrowed.try_clone_to_owned().ok()
        })
        .flatten();
    host.fs_mut().config = FsConfig { root, write: cfg.fs_write != 0, asynchronous: cfg.fs_async != 0 };
}

fn shutdown(host: &mut HostState) {
    host.fs_mut().grants.clear();
}

crate::extension! {
    name: "fs",
    natives: [
        fs_async_request,
        fs_async_open_file,
        fs_async_open_dir,
        fs_async_stat,
        fs_async_symlink_stat,
        fs_async_create_dir,
        fs_async_delete_file,
        fs_async_read_dir,
        fs_async_read_all,
        fs_async_write_all,
        fs_async_write_move_all,
        fs_async_close,
        fs_async_close_dir,
        fs_async_create_dir_path,
        fs_async_delete_dir,
        fs_async_delete_tree,
        fs_async_rename,
        fs_async_file_stat,
        fs_async_file_read,
        fs_async_file_pread,
        fs_async_file_read_into,
        fs_async_file_pread_into,
        fs_async_file_read_alloc,
        fs_async_file_pread_alloc,
        fs_async_file_write,
        fs_async_file_write_move,
        fs_async_file_pwrite_all,
        fs_async_file_pwrite_move_all,
        fs_async_file_set_length,
        fs_async_file_sync,
    ],
    hooks: { state_new: state_new, configure: configure, shutdown: shutdown },
    guest: GUEST,
}

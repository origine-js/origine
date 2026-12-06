//! The three TLS stream classes: a `TlsStreamUnshaped` (what `TlsClient.connect` / `TlsServer.accept` resolve)
//! and the shaped `PullTlsStream` / `EventTlsStream`. They are listed in `io`'s `extension!` like the TCP ones
//! (docs/redesign/impl/01-extensions.md E4); their paths stay `tls.*`. The handshake that makes them is in `tls`.

use std::future::Future;

use origine_api_core::{NativeError, errno};
use origine_tls::Version;

use crate::conn::Front;
use crate::decode::ArrayBufferArg;
use crate::pinned::{AllocRead, ReadInto};
use crate::runtime::Op;
use crate::net::SockAddr;
use crate::stream::{self, ShapeOptions, Side};
use crate::{HostState, IntoJs, class};

/// A TLS stream that flows nothing yet (what `TlsClient.connect` / `TlsServer.accept` resolve).
pub struct TlsStreamUnshaped(pub Front);

#[class(path = "tls.TlsStreamUnshaped", side_effect = "any")]
impl TlsStreamUnshaped {
    /// Consumes this object: a `PullTlsStream` over the connection.
    fn pulling<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        options: Option<ShapeOptions>,
    ) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::pulling(scope, &self.0, options)
    }

    /// Consumes this object: an `EventTlsStream` over the connection.
    fn evented<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        options: Option<ShapeOptions>,
    ) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::evented(scope, &self.0, options)
    }

    /// What the handshake settled (a new frozen object each call).
    fn info<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        info(scope, &self.0)
    }

    fn close<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::close(scope, &self.0)
    }

    #[getter]
    fn closed(&self, host: &HostState) -> bool {
        self.0.closed(host)
    }

    #[getter(name = "localAddr")]
    fn local_addr(&self) -> Result<SockAddr, NativeError> {
        self.0.local_addr()
    }

    #[getter(name = "peerAddr")]
    fn peer_addr(&self) -> Result<SockAddr, NativeError> {
        self.0.peer_addr()
    }
}

/// A TLS stream read with promises (the members of `PullTcpStream`, plus `info()`).
pub struct PullTlsStream(pub Front);

#[class(path = "tls.PullTlsStream", side_effect = "any")]
impl PullTlsStream {
    /// One read: a `Uint8Array` of 1 to `length` bytes (allocated), empty after the peer's `close_notify`.
    #[runtime::promise]
    #[method]
    fn read(
        &self,
        scope: &mut v8::PinScope<'_, '_>,
        length: f64,
    ) -> Result<Op<'static, impl Future<Output = Result<AllocRead, NativeError>> + use<>>, NativeError> {
        stream::read(scope, &self.0, length)
    }

    /// One read straight into `buffer` (detached while it runs): `{ bytes, buffer }`.
    #[runtime::promise]
    #[method(name = "readInto")]
    fn read_into<'s>(
        &self,
        host: &mut HostState,
        buffer: ArrayBufferArg<'s>,
    ) -> Result<Op<'s, impl Future<Output = Result<ReadInto, NativeError>> + 'static + use<>>, NativeError> {
        stream::read_into(host, &self.0, buffer)
    }

    /// One read into `buffer` by copy: the byte count, 0 at end of stream.
    #[runtime::promise]
    #[method(name = "readCopy")]
    fn read_copy<'s>(
        &self,
        host: &mut HostState,
        buffer: ArrayBufferArg<'s>,
    ) -> Result<Op<'s, impl Future<Output = Result<usize, NativeError>> + 'static + use<>>, NativeError> {
        stream::read_copy(host, &self.0, buffer)
    }

    /// Consumes this object: an `EventTlsStream`. `WouldBlock` while a read is pending.
    #[method(name = "toEvented")]
    fn to_evented<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::to_evented(scope, &self.0)
    }

    fn info<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        info(scope, &self.0)
    }

    /// `'write'` sends `close_notify`, then ends what is underneath (a half close).
    #[runtime::promise]
    #[method]
    fn end(
        &self,
        host: &mut HostState,
        side: Side,
    ) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
        stream::end(host, &self.0, side)
    }

    fn close<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::close(scope, &self.0)
    }

    #[getter]
    fn closed(&self, host: &HostState) -> bool {
        self.0.closed(host)
    }

    #[getter(name = "localAddr")]
    fn local_addr(&self) -> Result<SockAddr, NativeError> {
        self.0.local_addr()
    }

    #[getter(name = "peerAddr")]
    fn peer_addr(&self) -> Result<SockAddr, NativeError> {
        self.0.peer_addr()
    }
}

/// A TLS stream that pushes events to handlers held natively (the members of `EventTcpStream`, plus `info()`).
pub struct EventTlsStream(pub Front);

#[class(path = "tls.EventTlsStream", side_effect = "any")]
impl EventTlsStream {
    /// Subscribes `handler` to `data`, `end`, `error`, `drain` or `close`; returns a `Registration`.
    fn register<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        event: String,
        handler: v8::Local<'s, v8::Function>,
    ) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::register(scope, &self.0, &event, handler)
    }

    fn pause(&self, scope: &mut v8::PinScope<'_, '_>) -> Result<(), NativeError> {
        stream::set_paused(scope, &self.0, true)
    }

    fn resume(&self, scope: &mut v8::PinScope<'_, '_>) -> Result<(), NativeError> {
        stream::set_paused(scope, &self.0, false)
    }

    #[getter]
    fn paused(&self) -> Result<bool, NativeError> {
        stream::paused(&self.0)
    }

    /// Consumes this object: a `PullTlsStream`. `Unsupported` once a `data` handler started the flow.
    #[method(name = "toPulling")]
    fn to_pulling<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::to_pulling(scope, &self.0)
    }

    fn info<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        info(scope, &self.0)
    }

    #[runtime::promise]
    #[method]
    fn end(
        &self,
        host: &mut HostState,
        side: Side,
    ) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
        stream::end(host, &self.0, side)
    }

    fn close<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        stream::close(scope, &self.0)
    }

    #[getter]
    fn closed(&self, host: &HostState) -> bool {
        self.0.closed(host)
    }

    #[getter(name = "localAddr")]
    fn local_addr(&self) -> Result<SockAddr, NativeError> {
        self.0.local_addr()
    }

    #[getter(name = "peerAddr")]
    fn peer_addr(&self) -> Result<SockAddr, NativeError> {
        self.0.peer_addr()
    }
}

/// What the handshake of the TLS stream behind `front` settled: `{ alpn, version ('tls1.2' | 'tls1.3'), servername,
/// resumed, peer }`, `peer` the peer's certificates in DER, leaf first. `BadHandle` once closed or consumed.
pub fn info<'s>(scope: &mut v8::PinScope<'s, '_>, front: &Front) -> Result<v8::Local<'s, v8::Value>, NativeError> {
    let socket = front.get()?.socket()?;
    let tls = socket.tls().ok_or(NativeError::Errno(errno::BAD_HANDLE))?;
    let info = tls.info();
    let object = crate::encode::new_object(scope);
    crate::encode::set(scope, object, "alpn", info.alpn)?;
    crate::encode::set(scope, object, "version", if info.version == Version::Tls12 { "tls1.2" } else { "tls1.3" })?;
    crate::encode::set(scope, object, "servername", info.servername)?;
    crate::encode::set(scope, object, "resumed", info.resumed)?;
    let mut certs = Vec::with_capacity(info.peer.len());
    for cert in info.peer {
        certs.push(cert.into_js(scope)?);
    }
    let peer = v8::Array::new_with_elements(scope, &certs);
    peer.set_integrity_level(scope, v8::IntegrityLevel::Frozen);
    crate::encode::set(scope, object, "peer", peer)?;
    crate::encode::freeze(scope, object)
}

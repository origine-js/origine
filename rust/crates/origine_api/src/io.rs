//! `api.io`: the I/O runtime as a Rust-defined class.
//!
//! `native.io.create(opts)` makes a runtime (an `io::Loop` plus its task runtime, in the Host) and returns
//! an `Io` instance owning an [`IoCore`] in the cppgc heap. The instance carries its tables as frozen data
//! properties, each an instance of its own class over the same core: `io.timer` ([`IoTimer`]), `io.tcp`
//! ([`IoTcp`]) and `io.udp` ([`IoUdp`]). `io` itself has the loop-wide operations: `run()`, `close()`, `backend`
//! and `closed`. No id reaches the guest: the runtime's number stays inside the core (the glue reads it with
//! `native.io.runtime(io)` for `api.fs.requestAsync`).
//!
//! `close()` cancels the runtime's operations (their promises reject `Canceled`), closes every descriptor made on
//! it, runs the loop until quiet, releases its grants and destroys it. The objects stay allocated until they are
//! collected and answer `BadHandle` (or `closed === true`) from then on.

use std::any::Any;
use std::collections::BTreeMap;
use std::cell::{Cell, RefCell};
use std::future::Future;
use std::rc::{Rc, Weak};
use std::time::Duration;

use origine_api_core::{BackendChoice, NativeError, errno};
use origine_io::Loop;

use crate::conn::{Conn, Kind};
use crate::runtime::Pending;
use crate::native::{ScopeKey, host_mut, host_ref};
use crate::runtime::Op;
use crate::net::{SockAddr, Socket, Use, allowed, bind_datagram, connect_stream};
use crate::stream::{TcpListenerUnshaped, TcpStreamUnshaped};
use crate::runtime::{Guest, Listening, RuntimeGuest};
use crate::sub::{Events, Hub, Idle};
use crate::udp::UdpSocketUnshaped;
use crate::{HostState, class, native};
use crate::runtime::RuntimeHost as _;

/// The shared state of one runtime as its objects see it.
pub(crate) struct IoCore {
    pub(crate) owner: ScopeKey,
    pub(crate) runtime: u32,
    backend: &'static str,
    /// Weak: an object owned by the garbage collector must never keep an event loop alive.
    lp: Weak<Loop>,
    next_timer: Cell<u32>,
    /// The conns made on this runtime, closed with it.
    pub(crate) conns: Rc<RefCell<Vec<Weak<Conn>>>>,
    /// Other objects closed with the runtime (HTTP/2 sessions).
    pub(crate) closers: Closers,
    pub(crate) events: Events,
    pub(crate) refill: Rc<RefCell<Vec<u32>>>,
    pub(crate) idle: Rc<Idle>,
}

impl IoCore {
    /// Whether the runtime is open (not closing or closed).
    pub(crate) fn open(&self, host: &HostState) -> bool {
        host.loop_of(self.owner, self.runtime).is_ok()
    }

    /// The loop of the open runtime; `BadHandle` once it is closing.
    pub(crate) fn lp(&self, host: &HostState) -> Result<Rc<Loop>, NativeError> {
        host.loop_of(self.owner, self.runtime)
    }

    /// The loop, from a task of this runtime (which only runs while the runtime does).
    pub(crate) fn lp_weak(&self) -> Option<Rc<Loop>> {
        self.lp.upgrade()
    }

    /// Registers `conn` to be closed with the runtime.
    pub(crate) fn adopt(&self, conn: &Rc<Conn>) {
        let mut conns = self.conns.borrow_mut();
        if conns.len() >= 64 && conns.len().is_power_of_two() {
            conns.retain(|conn| conn.strong_count() > 0);
        }
        conns.push(Rc::downgrade(conn));
    }
}

/// What the runtime closes when it closes, besides its conns.
pub(crate) trait Closable {
    fn close_now(&self);
}

pub(crate) type Closers = Rc<RefCell<Vec<Weak<dyn Closable>>>>;

impl IoCore {
    /// Registers `object` to be closed with the runtime.
    pub(crate) fn adopt_closer(&self, object: Weak<dyn Closable>) {
        let mut closers = self.closers.borrow_mut();
        if closers.len() >= 64 && closers.len().is_power_of_two() {
            closers.retain(|closer| closer.strong_count() > 0);
        }
        closers.push(object);
    }
}

/// The option bag of `api.io.create(opts)`.
#[derive(crate::FromJs)]
pub struct IoCreateOpts {
    /// `'auto'` (default), `'uring'`, `'kqueue'` or `'threaded'`.
    backend: Option<BackendChoice>,
    /// Queue depth / worker count hint.
    entries: Option<u32>,
}

/// Wraps a value of a class and defines it as the frozen data property `name` of `object`.
fn table<'s, T: class::Class>(
    scope: &mut v8::PinScope<'s, '_>,
    object: v8::Local<'s, v8::Object>,
    name: &str,
    value: T,
) -> Result<(), NativeError> {
    let value = class::wrap(scope, value)?;
    crate::encode::set(scope, object, name, value)
}

/// `native.io.create(opts)`: creates a runtime owned by the calling scope and returns its `Io`. Throws an
/// OrigineError subclass: `PermissionDenied` at the runtime ceiling, `Unsupported` for a backend the embedder excluded
/// or the platform lacks; `TypeError` for a bad option.
#[native(side_effect = "any", path = "io.create")]
fn io_create<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    key: ScopeKey,
    opts: Option<IoCreateOpts>,
) -> Result<v8::Local<'s, v8::Value>, NativeError> {
    let (backend, entries) = opts.map_or((None, None), |opts| (opts.backend, opts.entries));
    let backend = backend.unwrap_or_default();
    let host = host_mut(scope)?;
    let (runtime, running) = host.create_runtime(key, backend, entries)?;
    let lp = host.loop_of(key, runtime)?;
    let core = Rc::new(IoCore {
        owner: key,
        runtime,
        backend: running.name(),
        lp: Rc::downgrade(&lp),
        next_timer: Cell::new(0),
        conns: host.conns_of(runtime),
        closers: host.closers_of(runtime),
        events: Rc::clone(&host.io().events),
        refill: Rc::clone(&host.io().refill),
        idle: host.idle_of(runtime),
    });
    let io = class::wrap(scope, Io(Rc::clone(&core)))?;
    let object = v8::Local::<v8::Object>::try_from(io).map_err(|_| NativeError::Errno(errno::UNEXPECTED))?;
    table(scope, object, "timer", IoTimer(Rc::clone(&core)))?;
    table(scope, object, "tcp", IoTcp(Rc::clone(&core)))?;
    table(scope, object, "udp", IoUdp(core))?;
    crate::encode::freeze(scope, object)
}

/// `native.io.runtime(io)`: the number of the runtime of `io`, for the glue of `api.fs.requestAsync` (whose natives
/// take it). `BadHandle` once the runtime is closing.
#[native(side_effect = "none", path = "io.runtime")]
fn io_runtime(host: &HostState, io: &Io) -> Result<u32, NativeError> {
    io.0.lp(host)?;
    Ok(io.0.runtime)
}

/// The key of the realm's closing hook (`native.io.link`), a private of the global.
const CLOSING: &str = "origine:io.closing";

/// `native.io.link(closing)`: `closing(runtime)` is called when a runtime of this realm starts closing (the glue
/// tells the async fs, whose grants on it stop being an authority). Called once per realm.
#[native(side_effect = "any", path = "io.link")]
fn io_link<'s>(scope: &mut v8::PinScope<'s, '_>, closing: v8::Local<'s, v8::Function>) -> Result<(), NativeError> {
    let name = v8::String::new(scope, CLOSING).ok_or(NativeError::Errno(errno::UNEXPECTED))?;
    let key = v8::Private::for_api(scope, Some(name));
    let global = scope.get_current_context().global(scope);
    global.set_private(scope, key, closing.into());
    Ok(())
}

/// Calls the realm's closing hook, if the glue linked one; what it throws is dropped.
fn closing_hook(scope: &mut v8::PinScope<'_, '_>, runtime: u32) {
    let Some(name) = v8::String::new(scope, CLOSING) else { return };
    let key = v8::Private::for_api(scope, Some(name));
    let global = scope.get_current_context().global(scope);
    let Some(function) = global.get_private(scope, key).and_then(|f| v8::Local::<v8::Function>::try_from(f).ok()) else { return };
    let id = v8::Integer::new_from_unsigned(scope, runtime).into();
    let undefined = v8::undefined(scope).into();
    v8::tc_scope!(let tc, scope);
    let _ = function.call(tc, undefined, &[id]);
}

/// An I/O runtime (`api.io.create`).
pub(crate) struct Io(pub(crate) Rc<IoCore>);

#[class(path = "io.Io", side_effect = "any")]
impl Io {
    /// The backend that runs: what `'auto'` resolved to, never `'auto'`.
    #[getter]
    fn backend(&self) -> &'static str {
        self.0.backend
    }

    /// `close()` was called.
    #[getter]
    fn closed(&self, host: &HostState) -> bool {
        !self.0.open(host)
    }

    /// Resolves once every flowing object of this runtime has closed (immediately when there is none); keeps the
    /// program alive while pending. `BadHandle` once the runtime is closing.
    #[runtime::promise]
    #[method]
    fn run(&self, host: &mut HostState) -> Result<Op<'static, impl Future<Output = Result<(), NativeError>> + use<>>, NativeError> {
        self.0.lp(host)?;
        Ok(Op::new(self.0.runtime, Rc::clone(&self.0.idle).run()))
    }

    /// Closes the runtime (see the module docs). Every call returns the same promise.
    fn close<'s>(&self, scope: &mut v8::PinScope<'s, '_>) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        let runtime = self.0.runtime;
        if let Some(promise) = host_ref(scope)?.io().closings.get(&runtime).cloned() {
            return Ok(v8::Local::new(scope, promise).into());
        }
        let resolver = v8::PromiseResolver::new(scope).ok_or(NativeError::Errno(errno::UNEXPECTED))?;
        let promise = resolver.get_promise(scope);
        let resolver_global = v8::Global::new(scope, resolver);
        let current = scope.get_current_context();
        let context = v8::Global::new(scope, current);
        let promise_global = v8::Global::new(scope, promise);
        let host = host_mut(scope)?;
        let closing = host.begin_close(self.0.owner, runtime, Pending::new(resolver_global, context, runtime, None));
        match closing {
            Ok(canceled) => {
                host.io_mut().closings.insert(runtime, promise_global);
                for pending in canceled {
                    crate::runtime::finish::<()>(scope, pending, Err(NativeError::Errno(errno::CANCELED)));
                }
                closing_hook(scope, runtime);
            }
            Err(error) => {
                let value = class::guest_error(scope, error);
                resolver.reject(scope, value);
            }
        }
        Ok(promise.into())
    }
}

fn duration(ms: f64) -> Result<Duration, NativeError> {
    if !ms.is_finite() || !(0.0..=2_147_483_647.0).contains(&ms) {
        return Err(NativeError::type_error("milliseconds must be finite and between 0 and 2147483647"));
    }
    Ok(Duration::from_secs_f64(ms / 1000.0))
}

/// `io.timer`: sleeps and cancellable timers on the runtime's monotonic clock.
pub(crate) struct IoTimer(Rc<IoCore>);

impl IoTimer {
    /// Starts a timer of `ms` milliseconds: its token and its promise.
    fn start<'s>(&self, scope: &mut v8::PinScope<'s, '_>, ms: f64) -> Result<(u32, v8::Local<'s, v8::Promise>), NativeError> {
        let duration = duration(ms)?;
        let core = &self.0;
        core.lp(host_ref(scope)?)?;
        let token = core.next_timer.get();
        core.next_timer.set(token.checked_add(1).ok_or(NativeError::Errno(errno::UNSUPPORTED))?);
        let resolver = v8::PromiseResolver::new(scope).ok_or(NativeError::Errno(errno::UNEXPECTED))?;
        let promise = resolver.get_promise(scope);
        let resolver_global = v8::Global::new(scope, resolver);
        let current = scope.get_current_context();
        let context = v8::Global::new(scope, current);
        let pending = Pending::new(resolver_global, context, core.runtime, None);
        host_mut(scope)?.start_timer(core.owner, token, duration, pending)?;
        Ok((token, promise))
    }

    /// Milliseconds until `deadline` (a value of `now()`), 0 when it passed.
    fn until(&self, host: &HostState, deadline: f64) -> Result<f64, NativeError> {
        if !deadline.is_finite() || deadline < 0.0 {
            return Err(NativeError::type_error("deadline must be a finite non-negative monotonic time"));
        }
        Ok((deadline - host.timer_now(self.0.owner, self.0.runtime)?).clamp(0.0, 2_147_483_647.0))
    }

    fn timer_object<'s>(&self, scope: &mut v8::PinScope<'s, '_>, ms: f64) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        let (token, promise) = self.start(scope, ms)?;
        let timer = class::wrap(scope, Timer { io: Rc::clone(&self.0), token })?;
        let object = v8::Local::<v8::Object>::try_from(timer).map_err(|_| NativeError::Errno(errno::UNEXPECTED))?;
        crate::encode::set(scope, object, "promise", promise)?;
        crate::encode::freeze(scope, object)
    }
}

#[class(path = "io.IoTimer", side_effect = "any")]
impl IoTimer {
    /// Monotonic milliseconds since the host was created; not a wall clock.
    fn now(&self, host: &HostState) -> Result<f64, NativeError> {
        host.timer_now(self.0.owner, self.0.runtime)
    }

    /// Resolves after `ms` milliseconds; rejects `Canceled` when the runtime closes first.
    fn sleep<'s>(&self, scope: &mut v8::PinScope<'s, '_>, ms: f64) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        Ok(self.start(scope, ms)?.1.into())
    }

    /// Resolves at `deadline`, a value of `now()`.
    #[method(name = "sleepUntil")]
    fn sleep_until<'s>(&self, scope: &mut v8::PinScope<'s, '_>, deadline: f64) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        let ms = self.until(host_ref(scope)?, deadline)?;
        Ok(self.start(scope, ms)?.1.into())
    }

    /// A cancellable sleep: a `Timer` (`promise`, `cancel()`).
    fn timer<'s>(&self, scope: &mut v8::PinScope<'s, '_>, ms: f64) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        self.timer_object(scope, ms)
    }

    /// A cancellable sleep until `deadline`.
    #[method(name = "timerAt")]
    fn timer_at<'s>(&self, scope: &mut v8::PinScope<'s, '_>, deadline: f64) -> Result<v8::Local<'s, v8::Value>, NativeError> {
        let ms = self.until(host_ref(scope)?, deadline)?;
        self.timer_object(scope, ms)
    }
}

/// A cancellable timer (`io.timer.timer(ms)`); its `promise` is a frozen data property.
pub(crate) struct Timer {
    io: Rc<IoCore>,
    token: u32,
}

#[class(path = "io.Timer", side_effect = "any")]
impl Timer {
    /// Cancels the timer (its promise rejects `Canceled`): `true` when it cancelled a pending one, `false` when it
    /// already settled or the runtime is closed.
    fn cancel(&self, scope: &mut v8::PinScope<'_, '_>) -> Result<bool, NativeError> {
        let host = host_mut(scope)?;
        if !self.io.open(host) {
            return Ok(false);
        }
        let pending = host.cancel_timer(self.io.owner, self.io.runtime, self.token)?;
        let canceled = pending.is_some();
        if let Some(pending) = pending {
            crate::runtime::finish::<()>(scope, pending, Err(NativeError::Errno(errno::CANCELED)));
        }
        Ok(canceled)
    }
}

/// `io.tcp`: TCP listeners and connections. Every address is checked against the network ceiling.
pub(crate) struct IoTcp(Rc<IoCore>);

#[class(path = "io.IoTcp", side_effect = "any")]
impl IoTcp {
    /// Binds and listens on `addr` (port 0 picks one, see `localAddr`), synchronously (`listen` rules).
    fn listen(&self, host: &HostState, addr: SockAddr) -> Result<TcpListenerUnshaped, NativeError> {
        self.0.lp(host)?;
        let listener = std::net::TcpListener::bind(allowed(host, addr.0, Use::Listen)?)?;
        listener.set_nonblocking(true)?;
        let conn = Conn::new(&self.0, Kind::Listener, Socket::listener(listener));
        Ok(TcpListenerUnshaped(crate::conn::Front::new(conn)))
    }

    /// Connects to `addr` (one address, no resolving; `connect` rules). Nothing blocks: the loop finishes the
    /// handshake.
    #[runtime::promise]
    #[method]
    fn connect(
        &self,
        host: &mut HostState,
        addr: SockAddr,
    ) -> Result<Op<'static, impl Future<Output = Result<TcpStreamUnshaped, NativeError>> + use<>>, NativeError> {
        let lp = self.0.lp(host)?;
        let addr = allowed(host, addr.0, Use::Connect)?;
        let core = Rc::clone(&self.0);
        Ok(Op::new(self.0.runtime, async move {
            let stream = connect_stream(&lp, addr).await?;
            Ok(TcpStreamUnshaped::new(Conn::new(&core, Kind::Stream, Socket::stream(stream))))
        }))
    }
}

/// `io.udp`: datagram sockets.
pub(crate) struct IoUdp(Rc<IoCore>);

#[class(path = "io.IoUdp", side_effect = "any")]
impl IoUdp {
    /// Binds a datagram socket to `addr` (port 0 picks one), synchronously (`listen` rules).
    fn bind(&self, host: &HostState, addr: SockAddr) -> Result<UdpSocketUnshaped, NativeError> {
        self.0.lp(host)?;
        let socket = bind_datagram(allowed(host, addr.0, Use::Listen)?)?;
        let conn = Conn::new(&self.0, Kind::Datagram, Socket::datagram(socket));
        Ok(UdpSocketUnshaped(crate::conn::Front::new(conn)))
    }
}

/// The descriptors made on a runtime (shared with its `IoCore`), closed with it.
pub(crate) type Conns = Rc<RefCell<Vec<Weak<Conn>>>>;

/// The io extension's state of one Host.
pub(crate) struct IoState {
    /// The network ceiling (what `api.net` and the resolvers may reach); nothing until configured.
    pub(crate) net: origine_api_core::NetRules,
    /// The event hubs of the conns that have handlers (`sub.rs`), by an id that never reaches JS.
    pub(crate) hubs: BTreeMap<u32, Hub>,
    pub(crate) next_hub: u32,
    /// The promise of each runtime's `close()`, which every later call returns.
    pub(crate) closings: BTreeMap<u32, v8::Global<v8::Promise>>,
    pub(crate) events: Events,
    pub(crate) refill: Rc<RefCell<Vec<u32>>>,
    idle: BTreeMap<u32, Rc<Idle>>,
    /// The duck-typed streams protocol engines run over (`sockstream.rs`).
    #[cfg(any(feature = "tls", feature = "http"))]
    pub(crate) js_streams: crate::sockstream::JsStreams,
    /// Per runtime: its descriptors and the other objects closed with it.
    runtimes: BTreeMap<u32, (Conns, Closers)>,
}

impl IoState {
    fn new() -> IoState {
        IoState {
            net: origine_api_core::NetRules::none(),
            hubs: BTreeMap::new(),
            next_hub: 1,
            closings: BTreeMap::new(),
            events: Rc::default(),
            refill: Rc::default(),
            idle: BTreeMap::new(),
            #[cfg(any(feature = "tls", feature = "http"))]
            js_streams: crate::sockstream::JsStreams::default(),
            runtimes: BTreeMap::new(),
        }
    }
}

pub(crate) trait IoHost {
    /// The io extension's state.
    fn io(&self) -> &IoState;
    /// The io extension's state, mutably.
    fn io_mut(&mut self) -> &mut IoState;
    /// The descriptors of runtime `runtime` (shared with its `IoCore`).
    fn conns_of(&mut self, runtime: u32) -> Conns;
    /// The other objects closed with runtime `runtime` (shared with its `IoCore`).
    fn closers_of(&mut self, runtime: u32) -> Closers;
    /// The idle counters of runtime `runtime`.
    fn idle_of(&mut self, runtime: u32) -> Rc<Idle>;
}

impl IoHost for HostState {
    fn io(&self) -> &IoState {
        self.ext(&SLOT).expect("the io extension is in the registry")
    }

    fn io_mut(&mut self) -> &mut IoState {
        self.ext_mut(&SLOT).expect("the io extension is in the registry")
    }

    fn conns_of(&mut self, runtime: u32) -> Conns {
        Rc::clone(&self.io_mut().runtimes.entry(runtime).or_default().0)
    }

    fn closers_of(&mut self, runtime: u32) -> Closers {
        Rc::clone(&self.io_mut().runtimes.entry(runtime).or_default().1)
    }

    fn idle_of(&mut self, runtime: u32) -> Rc<Idle> {
        Rc::clone(self.io_mut().idle.entry(runtime).or_default())
    }
}

struct IoGuest;

impl RuntimeGuest for IoGuest {
    fn canceled(&self, host: &mut HostState, id: u32) -> Vec<Box<dyn Any>> {
        crate::sub::drop_hubs(host, id);
        let io = host.io_mut();
        #[cfg(any(feature = "tls", feature = "http"))]
        io.js_streams.drop_runtime(id);
        let (conns, closers) = io.runtimes.get(&id).map(|(conns, closers)| (Rc::clone(conns), Rc::clone(closers))).unwrap_or_default();
        let conns = std::mem::take(&mut *conns.borrow_mut());
        for conn in conns.iter().filter_map(Weak::upgrade) {
            conn.close();
        }
        let closers = std::mem::take(&mut *closers.borrow_mut());
        for closer in closers.iter().filter_map(Weak::upgrade) {
            closer.close_now();
        }
        Vec::new()
    }

    fn removed(&self, host: &mut HostState, id: u32) {
        let io = host.io_mut();
        io.idle.remove(&id);
        io.runtimes.remove(&id);
    }

    fn listening(&self, host: &HostState, id: u32) -> Listening {
        // Subscription pumps and their in-flight receives only listen; they never keep the host alive.
        host.io().idle.get(&id).map_or(Listening::default(), |idle| Listening { tasks: idle.pumps.get(), ops: idle.recving.get() })
    }
}

/// The guest the runtime extension calls on cancel, removal and the live count.
pub static GUEST: Guest = Guest(&IoGuest);

fn state_new() -> Box<dyn Any> {
    Box::new(IoState::new())
}

/// The network ceiling. Text that does not parse grants nothing (the embedder checks it with
/// `origine_api_net_rules_check` first, to say why).
fn configure(host: &mut HostState, cfg: &crate::OriginCfg) {
    let text = if cfg.net_rules.is_null() {
        &[][..]
    } else {
        // SAFETY: the caller of `origine_api_configure` guarantees `net_rules` points at `net_rules_len` readable bytes for the call.
        unsafe { std::slice::from_raw_parts(cfg.net_rules, cfg.net_rules_len) }
    };
    host.io_mut().net = std::str::from_utf8(text).ok().and_then(|text| origine_api_core::NetRules::parse(text).ok()).unwrap_or_default();
}

fn deliver(scope: &mut v8::PinScope<'_, '_, ()>) -> usize {
    crate::sub::refill(scope);
    crate::sub::deliver_all(scope)
}

fn work(host: &HostState) -> usize {
    host.io().events.borrow().len()
}

fn ready(host: &HostState) -> bool {
    !host.io().events.borrow().is_empty()
}

fn state_drop(host: &mut HostState) {
    let io = host.io_mut();
    io.hubs.clear();
    #[cfg(any(feature = "tls", feature = "http"))]
    io.js_streams.clear();
    io.closings.clear();
    io.events.borrow_mut().clear();
}

fn shutdown(host: &mut HostState) {
    let io = host.io_mut();
    io.hubs.clear();
    io.idle.clear();
}

crate::extension! {
    name: "io",
    natives: [
        io_create,
        io_runtime,
        io_link,
        Io,
        IoTimer,
        Timer,
        IoTcp,
        IoUdp,
        crate::net::net_link,
        crate::stream::net_take,
        crate::stream::net_release,
        crate::udp::net_take_datagram,
        crate::stream::TcpStreamUnshaped,
        crate::stream::PullTcpStream,
        crate::stream::EventTcpStream,
        crate::stream::SendQueue,
        crate::stream::Direct,
        crate::stream::DataEvent,
        crate::stream::Registration,
        crate::stream::TcpListenerUnshaped,
        crate::stream::PullTcpListener,
        crate::stream::EventTcpListener,
        crate::udp::UdpSocketUnshaped,
        crate::udp::PullUdpSocket,
        crate::udp::EventUdpSocket,
        crate::udp::DatagramEvent,
        #[cfg(feature = "tls")] crate::tls_stream::TlsStreamUnshaped,
        #[cfg(feature = "tls")] crate::tls_stream::PullTlsStream,
        #[cfg(feature = "tls")] crate::tls_stream::EventTlsStream,
    ],
    hooks: {
        state_new: state_new,
        configure: configure,
        deliver: deliver,
        work: work,
        ready: ready,
        state_drop: state_drop,
        shutdown: shutdown,
    },
    guest: GUEST,
}

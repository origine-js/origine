//! What an extension contributes to the Rust side: its natives, its lifecycle hooks and its slot
//! (docs/redesign/impl/01-extensions.md section 6). Written with [`crate::extension!`].

use std::any::Any;
use std::sync::OnceLock;
use std::time::Duration;

use crate::OriginCfg;
use crate::host::HostState;
use crate::native::{RawNative, ScopeKey};

/// One extension of the registry.
pub struct Extension {
    pub name: &'static str,
    /// `#[native]` functions and `#[class]` installers. The namespace is the first segment of `path`.
    pub natives: &'static [RawNative],
    pub hooks: Hooks,
    pub slot: &'static Slot,
    /// A `runtime` guest, opaque to core. Read only by `runtime`.
    pub guest: Option<&'static (dyn Any + Send + Sync)>,
}

/// The lifecycle hooks of an extension; every one is optional.
#[derive(Clone, Copy)]
pub struct Hooks {
    /// Once per process, at the first attach, in registry order.
    pub process_init: Option<fn()>,
    /// The extension's per-host state, stored in its slot at attach.
    pub state_new: Option<fn() -> Box<dyn Any>>,
    /// Reads its part of the embedder's ceiling (`origine_api_cfg`), right after attach.
    pub configure: Option<fn(&mut HostState, &OriginCfg)>,
    /// `runtime` only: run ready work without blocking; returns how many promises or callbacks ran.
    pub tick: Option<fn(&mut v8::PinScope<'_, '_, ()>) -> usize>,
    /// `runtime` only: block until there is work, the wake fd fires, or `timeout` (None = forever).
    pub wait: Option<fn(&mut HostState, Option<Duration>)>,
    /// Delivers queued events to JS; returns how many promises or handlers ran.
    pub deliver: Option<fn(&mut v8::PinScope<'_, '_, ()>) -> usize>,
    /// Items that keep the host alive.
    pub work: Option<fn(&HostState) -> usize>,
    /// Whether something can be run or delivered now without waiting.
    pub ready: Option<fn(&HostState) -> bool>,
    /// A realm is gone.
    pub realm_release: Option<fn(&mut HostState, ScopeKey)>,
    /// Teardown phase 1: release every V8 `Global` and queued value it holds.
    pub state_drop: Option<fn(&mut HostState)>,
    /// Teardown phase 2: `runtime` cancels and drains every loop; the others clear what was kept for the drain.
    pub shutdown: Option<fn(&mut HostState)>,
}

impl Hooks {
    /// No hook.
    pub const NONE: Hooks = Hooks {
        process_init: None,
        state_new: None,
        configure: None,
        tick: None,
        wait: None,
        deliver: None,
        work: None,
        ready: None,
        realm_release: None,
        state_drop: None,
        shutdown: None,
    };
}

/// An extension's slot index, set once when the registry is first walked.
#[derive(Default)]
pub struct Slot(OnceLock<usize>);

impl Slot {
    /// A slot without an index yet.
    pub const fn new() -> Slot {
        Slot(OnceLock::new())
    }

    /// Gives the slot its index; later calls change nothing (the registry is a `static`).
    pub(crate) fn set(&self, index: usize) {
        let _ = self.0.set(index);
    }

    /// The index, once the registry was walked.
    pub fn index(&self) -> Option<usize> {
        self.0.get().copied()
    }
}

//! Rust-side state of one Host, kept in the isolate annex slot (`scope.get_slot_mut::<HostState>()`): a small
//! core and one slot per extension (docs/redesign/impl/01-extensions.md section 5).
//!
//! Everything here runs on the isolate thread. V8 is touched only from the C entry points
//! (`lib.rs`) and from natives; tasks hold plain data and never a `Global`: those live in
//! [`crate::runtime::Pending`] records, which are dropped (rejected or cleared) before the isolate goes away.

use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::time::Duration;

use origine_api_core::{NativeError, errno};

use crate::ext::Slot;
use crate::registry::EXTENSIONS;

/// What every extension shares: the isolate this state belongs to and the templates of the Rust-defined classes.
pub struct Core {
    /// The address of the isolate this state belongs to: the key other threads wake it by.
    pub isolate: usize,
    /// The template of each Rust-defined class (`class.rs`), made on first use.
    pub classes: HashMap<TypeId, v8::Global<v8::FunctionTemplate>>,
}

/// Rust-side state of one Host: the core, and one slot per extension in registry order, filled by `state_new`.
pub struct HostState {
    pub core: Core,
    slots: Vec<Option<Box<dyn Any>>>,
}

fn unexpected() -> NativeError {
    NativeError::Errno(errno::UNEXPECTED)
}

impl HostState {
    /// A state with every extension's slot filled; it allows nothing until the `configure` hooks ran.
    pub fn new() -> HostState {
        crate::registry::install();
        let slots = EXTENSIONS.iter().map(|extension| extension.hooks.state_new.map(|new| new())).collect();
        HostState { core: Core { isolate: 0, classes: HashMap::new() }, slots }
    }

    /// The state of the extension whose slot is `slot`. A missing slot or a wrong type means the registry is
    /// wrong: `Errno(UNEXPECTED)`.
    pub fn ext<T: 'static>(&self, slot: &Slot) -> Result<&T, NativeError> {
        let index = slot.index().ok_or_else(unexpected)?;
        self.slots.get(index).and_then(Option::as_ref).and_then(|state| state.downcast_ref()).ok_or_else(unexpected)
    }

    /// [`HostState::ext`], mutably.
    pub fn ext_mut<T: 'static>(&mut self, slot: &Slot) -> Result<&mut T, NativeError> {
        let index = slot.index().ok_or_else(unexpected)?;
        self.slots.get_mut(index).and_then(Option::as_mut).and_then(|state| state.downcast_mut()).ok_or_else(unexpected)
    }

    /// Two slots at once: the borrow checker cannot see they are disjoint.
    pub fn ext2_mut<A: 'static, B: 'static>(&mut self, a: &Slot, b: &Slot) -> Result<(&mut A, &mut B), NativeError> {
        let (first, second) = (a.index().ok_or_else(unexpected)?, b.index().ok_or_else(unexpected)?);
        if first == second {
            return Err(unexpected());
        }
        let (low, high) = if first < second { (first, second) } else { (second, first) };
        if high >= self.slots.len() {
            return Err(unexpected());
        }
        let (head, tail) = self.slots.split_at_mut(high);
        let (low_slot, high_slot) = (head[low].as_mut(), tail[0].as_mut());
        let (first_slot, second_slot) = if first < second { (low_slot, high_slot) } else { (high_slot, low_slot) };
        let first = first_slot.and_then(|state| state.downcast_mut()).ok_or_else(unexpected)?;
        let second = second_slot.and_then(|state| state.downcast_mut()).ok_or_else(unexpected)?;
        Ok((first, second))
    }

    /// Items that keep the host alive: the sum of every extension's `work`.
    pub fn live_items(&self) -> i64 {
        EXTENSIONS.iter().filter_map(|extension| extension.hooks.work).map(|work| work(self)).sum::<usize>() as i64
    }

    /// Whether something can be run or delivered now without waiting.
    pub(crate) fn any_ready(&self) -> bool {
        EXTENSIONS.iter().filter_map(|extension| extension.hooks.ready).any(|ready| ready(self))
    }

    /// Releases every V8 `Global` and queued value (the `state_drop` hooks, last extension first), then cancels
    /// every runtime and runs the loops until quiet (`runtime`'s `shutdown`), then the other `shutdown` hooks.
    /// Idempotent. The detach function calls it before `Runtime.destroy`.
    pub fn drop_all(&mut self) {
        for extension in EXTENSIONS.iter().rev() {
            if let Some(state_drop) = extension.hooks.state_drop {
                state_drop(self);
            }
        }
        self.core.classes.clear();
        let Some((runtime, others)) = EXTENSIONS.split_first() else { return };
        if let Some(shutdown) = runtime.hooks.shutdown {
            shutdown(self);
        }
        for extension in others.iter().rev() {
            if let Some(shutdown) = extension.hooks.shutdown {
                shutdown(self);
            }
        }
    }
}

impl Default for HostState {
    fn default() -> HostState {
        HostState::new()
    }
}

impl Drop for HostState {
    fn drop(&mut self) {
        self.drop_all();
    }
}

/// One turn of the async machinery on the isolate thread (the body of `origine_api_poll`): the `tick` hooks run
/// tasks and loops and settle finished promises, then the `deliver` hooks deliver queued events. With `block` it
/// waits (`timeout` `None` = forever) when that made no progress. Returns the live items.
pub fn poll(scope: &mut v8::PinScope<'_, '_, ()>, block: bool, timeout: Option<Duration>) -> i64 {
    let mut ran = turn(scope);
    if block && ran == 0 {
        let Some(host) = scope.get_slot_mut::<HostState>() else { return 0 };
        if let Some(wait) = EXTENSIONS.iter().find_map(|extension| extension.hooks.wait) {
            wait(host, timeout);
        }
        ran += turn(scope);
    }
    let _ = ran;
    scope.get_slot::<HostState>().map_or(0, HostState::live_items)
}

/// The `tick` hooks, then the `deliver` hooks, each in registry order; returns how many promises or handlers ran.
fn turn(scope: &mut v8::PinScope<'_, '_, ()>) -> usize {
    let mut ran = 0;
    for tick in EXTENSIONS.iter().filter_map(|extension| extension.hooks.tick) {
        ran += tick(scope);
    }
    for deliver in EXTENSIONS.iter().filter_map(|extension| extension.hooks.deliver) {
        ran += deliver(scope);
    }
    ran
}

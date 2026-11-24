# `loop`, `handle`, `timer` (Rust, `rust/crates/ext/loop/`)

Starts from `io.rs` and `host.rs`. `IoCore` stays the per-loop core; the `Io` class becomes the `Loop` kind with
no members; `IoTimer`, `IoTcp`, `IoUdp` and the `Timer` class with `promise` / `cancel` are deleted.

## State added to `IoCore`

| Field | Purpose |
| --- | --- |
| `owner: Owner` | the handles this loop owns directly (conventions 5); nested ones are owned by their own owners |
| `leases: RefCell<HashMap<*const u8, LeaseEntry>>` | live leases (conventions 8); leases are owned by the loop |
| `refs: Cell<u32>` | handles marked with `ref` |
| `failed_refs: Cell<u32>` | ref'd handles whose resource failed (a stream after `error`, a listener whose accept failed fatally); maintained by the core's `fail` path and by `unref`/dispose |
| `run: RefCell<Option<(Global<PromiseResolver>, Global<Promise>)>>` | the pending `run()` |
| `object: RefCell<Option<Global<Object>>>` | the `Loop` handle itself, for `api.io.handle.loop` |

## `api.io.loop`

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `create(options?)` | sync | The body of `io_create` (`io.rs`): decode `{ backend?, entries? }` (`IoCreateOpts`), `HostState::create_runtime(owner, choice, entries)`, build the `IoCore`, wrap it as a `Loop` handle. Adopt it into the **host's** `Owner` (a loop has no owning loop). | `Unsupported`: backend excluded or unavailable. `QuotaExceeded`: the ceiling's runtime count (today reported as `Unsupported`; decided: a count is a quota). `entries` not a positive integer: `TypeError`. `backend` default `Backend.Auto`. |
| `backend(loop)` | sync fast | `IoCore.backend` name, already resolved (`Io::backend`). | Never `'auto'`. |
| `run(loop)` | async (not an operation) | 1 `live`. 2 if `refs == 0` return an already resolved promise. 3 if `run` is set return its promise. 4 otherwise create a resolver, store it, return its promise. Resolution happens in `unref` / dispose when `refs` reaches 0 (resolve from the completion queue, not inline). | It is **not** counted in `stat.ops` and is not work by itself: `refs > 0` is. Replaces `Idle::run` / `Io::run` and the "flowing objects" bookkeeping (`Idle.pumps` stays only to exclude pumps from work). Disposing the loop resolves a pending `run`. T: resolves at once with no refs; resolves when the last ref'd handle is disposed. |
| `stat(loop)` | sync | Frozen `{ handles, refs, ops, leases, failed }`: `handles` = open handles in the loop's whole owner subtree (each `Owner` keeps a `count` it updates on adopt / release and reports up), `ops` = live Pendings of this loop, `leases` = `leases.len()`, `failed` = `failed_refs`. | `BadHandle` on a disposed loop. Update `LoopStat` in `types/api.d.ts` (`failed` added). |
| `[Symbol.asyncDispose]` | async | The body of `Io::close`: 1 return the stored promise if closing. 2 owner teardown (conventions 5: every child, newest first, started at once). 3 detach every lease. 4 resolve `run`. 5 `HostState::begin_close` and let `step_draining` finish; the promise resolves when the runtime is gone (`closings`). | Never rejects. Operations in flight reject `Canceled` (`cancel_runtime`). T: a pending `accept` rejects `Canceled`; a second dispose returns the same promise. |

## `api.io.handle`

`Owned` handles all implement one Rust trait so these four functions are written once.

```rust
pub trait Owned { fn io(&self) -> &Rc<IoCore>; fn flags(&self) -> &HandleFlags; fn ops(&self) -> &Ops; }
pub struct HandleFlags { disposed: Cell<bool>, reffed: Cell<bool> }
pub struct Ops(RefCell<Vec<(u64 /* pending id */, AbortHandle)>>);
```

The argument decoder for `Owned` tries each registered owned kind's `TypeId` (a table built from the
extensions' `kinds` with `owned: true`).

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `disposed(h)` | sync fast | `flags.disposed.get()` (owner teardown sets it on every descendant). Takes **any** resource handle, loop-owned or not (`Dir`, `File`, `Port`, `Graph`, `Context`, `Module`): the decoder accepts every registered kind with a dispose symbol. | Never throws for a resource handle; `TypeError` for anything else. Update `HandleVt.disposed` in `types/api.d.ts` to `(handle: AsyncResource<string> \| SyncResource<string>)`. |
| `cancel(h)` | sync | 1 `live`. 2 drain `ops`: abort each task, `take_pending(id)` and settle it with `Canceled` through the completion queue. 3 return how many. | The read side returns to `Idle` if a pull was cancelled. Nothing queued is dropped. A subscription is not an operation and is not touched. T: a cancelled `read` rejects `Canceled` and the next `read` gets the bytes that had arrived. |
| `ref(h)` | sync | 1 `live`. 2 if not `reffed`: set it, `io.refs += 1`. | Idempotent. |
| `unref(h)` | sync | If `reffed`: clear it, `io.refs -= 1`; at 0 resolve `run`. | Idempotent; allowed on a disposed handle (no-op). Teardown calls the same code. |
| `loop(h)` | sync | Return `io.object`. | `BadHandle` when the loop is disposed. |

## `api.io.timer`

Core: `TimerCore { io, flags, ops, armed: RefCell<Option<AbortHandle>>, sink: RefCell<Option<Global<Function>>> }`.

| Function | Way | Method | Notes |
| --- | --- | --- | --- |
| `create(loop)` | sync | New core, new `Timer` handle, rooted. No task yet. | |
| `wait(timer, ms)` | async | 1 `live`; `ResourceBusy` if a wait is pending or the timer is armed. 2 validate `ms` with the existing `duration(ms)` (`io.rs`): finite, 0 to 2^31-1, fractions allowed. 3 spawn `rt.sleep(d)` as an operation (the body of `HostState::start_timer`), recorded in `ops`. | `ms` invalid: `TypeError`. A zero wait never resolves synchronously. Cancelled or disposed: `Canceled`. Delete `timers: BTreeMap<(u32,u32), …>` in `HostState`: the handle's `ops` replaces the token table. |
| `waitUntil(timer, deadline)` | async | `wait` with `max(0, deadline - monotonic())` (`IoTimer::until`). | A past deadline is a zero wait. |
| `arm(timer, sink, ms, every)` | event | 1 `live`; `ResourceBusy` if armed or a wait is pending. 2 decode `sink` (`fire` required). 3 spawn a detached task (`spawn_detached`, excluded from work like a pump): sleep `ms`, push a `TimerFire` event for this core on the host's event queue (`sub.rs` `Events`), then if `every > 0` loop sleeping `every`. 4 store the abort handle. | `every` not 0 and below 1: `TypeError` (no busy loop). Delivery calls `sink.fire()` with the handler rules of conventions 7. If the previous `fire` has not been delivered yet when the next is due, skip it (never queue more than one fire per timer). T: an armed, ref'd timer keeps `run()` pending; unref'd it does not. |
| `disarm(timer)` | sync | Abort the task, drop the sink, drop an undelivered fire event. | No-op when not armed. |
| `[Symbol.asyncDispose]` | async | `disarm`, cancel a pending wait (`Canceled`), standard teardown; the promise resolves on the next turn. | |

## Keep-alive and `Stalled`

| Item | Method | Notes |
| --- | --- | --- |
| work | `live_items` (`host.rs`) becomes: for each loop, `ops` (live Pendings) + `refs`, plus loops that are draining, plus each extension's `work()`. Remove the completions/events terms from the *count* (they are only "there is something to deliver now", which `any_ready` already covers). | Subscriptions and their in-flight receives stay excluded (`Idle.pumps`, `Idle.recving`), as today. |
| `Stalled` | In `Host.settle` (`src/api/host.zig`), where `error.Stalled` is returned today: ask Rust for the four counts (`origine_ext_stall_report(isolate, *out)` returning ops, refs, live subscriptions and failed refs), build an `OrigineError` of kind `Stalled` with `op = 'loop.run'` and that context, and reject `main`'s result with it. | T: `await new Promise(() => {})` in `main` exits with `Stalled (0 operations, 0 refs, 0 subscriptions, 0 failed)`; the same with an un-ref'd subscription reports `1 subscriptions`. |
| exit code | `src/main.zig` `runInit`: a fulfilled `main` with a number that is an integer 0..=255 is the exit code; `undefined` is 0; anything else is a `TypeError` reported as a failure. A rejection prints `format(error)` for an `OrigineError`, otherwise `String(error)`, to stderr and exits 1. | The printing is done by the shell, not by a std module. |

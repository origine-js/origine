# Stage 0: the extension system

Design: [../extensions.md](../extensions.md). This stage changes no public behaviour: today's surface is moved
into extensions, so every later stage lands inside one.

## Layout

| New | Made from |
| --- | --- |
| `rust/crates/origine_ext/` (support crate) | `origine_api`'s shared files: `native.rs`, `class.rs`, `gc.rs`, `decode.rs`, `encode.rs`, `host.rs`, `pinned.rs`, `message.rs`, `abi_gen.rs`, `sys.rs`; plus `origine_api_core` and `origine_api_macros` as they are |
| `rust/crates/ext/loop/` | `io.rs` |
| `rust/crates/ext/stream/` | `conn.rs`, `sub.rs`, `stream.rs` (stream parts), `sockstream.rs` |
| `rust/crates/ext/net/` | `net.rs`, `udp.rs`, `stream.rs` (listener parts) |
| `rust/crates/ext/tls/` | `tls.rs` |
| `rust/crates/ext/h2/` | `h2.rs`, `fields.rs` |
| `rust/crates/ext/http/` | `http.rs` (today the session natives; rewritten in stage 5) |
| `rust/crates/ext/dns/` | `dns.rs` |
| `rust/crates/ext/channel/` | `channel.rs` |
| `rust/crates/ext/fs/` | `fs.rs` and `origine_api_fs` |
| `rust/crates/ext/typescript/` | the `typescript` feature of the root crate (`origine_oxc`) |
| `src/ext/host/`, `graph/`, `isolate/` | `src/api/{env,threading}.zig`; `{graph,context}.zig`; `{isolate,thread_isolate,snapshot}.zig` |
| `src/ext/fs/` | `src/api/fs.zig` (sync natives) |
| `src/ext/index.zig` | new: one `@import` per Zig extension in the tree |
| `build/extensions.bzl` | `FEATURES` of `build/bazel/features.bzl` |

`HostState` (`host.rs`) loses its feature-specific fields (`http`, `js_streams`, `h2_hubs`, `hubs`, `chan_waits`,
`port_factory`, ...). It keeps what every extension uses (the runtimes table, `pending`, `completions`, `wake`,
`classes`) and gains `slots: Vec<Option<Box<dyn Any>>>`, one per enabled extension, indexed by the extension's
position in the manifest.

## The descriptor

| Item | Way | Method | Notes |
| --- | --- | --- | --- |
| `struct Extension` (Rust, `origine_ext`) | data | `#[repr(C)]`-free plain struct of `&'static` slices: `name`, `requires`, `optional`, `namespaces: &[Namespace]`, `kinds: &[KindInfo]`, `std: &[StdModule]`, `enums: &[EnumInfo]`, `errors: &[ErrorInfo]`, `hooks: Hooks`, `slot_init: fn(&mut HostState) -> Box<dyn Any>`. | No trait objects per function: natives stay `RawNative` (name, callback, side effect) as today. |
| `extension!` macro | compile time | A declarative macro (`macro_rules!`, not a proc macro: it only builds the struct and a `pub static EXTENSION`). The `api` list expands to `&[NATIVE_<NAME>, …]` constants the `#[native]` attribute already generates. | Add a `#[test]` in the macro's expansion that fails if the crate has a `NATIVE_*` constant not in the list (move the scan from `registry.rs`). |
| `Extension` (Zig, `src/ext/ext.zig`) | comptime | A struct with the same fields; `namespace(name, State, table)` wraps a `binding.object` table; `kind(T)` records a kind defined in Rust that this extension's Zig natives unwrap through the C ABI (`fs`). | Zig cannot define cppgc classes, so a Zig extension's kinds are either Rust-backed (`fs`) or plain records (`graph`, `context`, `isolate`, `snapshot` use the registry ids of `src/api/registry.zig` inside a Rust-made handle object; see below). |
| Zig-owned handles | decided | A generic Rust kind `ZigHandle { ext: u16, id: u32, sync_dispose: extern fn(ext, id) }` in `origine_ext`, one class per (extension, kind name) made on demand. Zig creates one with `origine_ext_handle_new(isolate, ctx, class_id, id)` and unwraps with `origine_ext_handle_id(value, class_id) -> u32` (0 = not that kind). | This keeps `Registry(T)` (`src/api/registry.zig`) as the Zig-side table, and gives Zig extensions real classes and the dispose symbol without Zig touching cppgc. Add both functions to `rust/crates/origine_api/include/origine_api.h` and `src/api/api_abi.zig` (contracts surface B). |

## The manifest and the generator

| Item | Way | Method | Notes |
| --- | --- | --- | --- |
| `build/extensions.bzl` | data | `EXTENSIONS = [...]` plain list of names; a second literal `KNOWN = {name: {"lang": "rust"\|"zig"\|"both", "crate": …, "links": […]}}` for every extension in the tree. | `KNOWN` is the build-side mirror of `links`; a check target compares it with the descriptors' `requires` (generated dump) so the two cannot drift. |
| reading it | build | Bazel `load`s it. `build/bazel/build.py` already reads `features.bzl` as a plain literal: point it at this file. `build.zig` does not read it: it receives the enabled names through `origine_config.extensions` (a comma-separated string option written by `build.py`, defaulting to the full list written in `build.zig` behind one constant). | Decided: Bazel is the source; `build.zig` gets the list as an option so it stays usable without Bazel. |
| `gen_extensions` | build step | Extend `src/gen_contracts.zig` (it already generates the errno tables and their `.d.ts`). Inputs: the enabled names. Outputs: `extensions.rs`, `enabled.zig`, `origine:@std/abi` source, `types/index.d.ts`. | `extensions.rs`: `pub static EXTENSIONS: &[&Extension] = &[&ext_loop::EXTENSION, …];`. `enabled.zig`: `pub const names = .{ "host", … };` consumed by `src/ext/index.zig`, which does `if (enabled("fs")) @import("fs/ext.zig").extension`. |
| order check | generator | Topologically validate `requires` against the list order; an error is `error: extension 'quic' requires 'tls', which is not enabled` (or `… is listed after it`). | No auto-enable and no auto-reorder. |
| Rust crates | build | The root crate depends on every extension crate **optionally**; the generator's list selects them. With Bazel: the root's `deps` is built from `EXTENSIONS`. With Cargo: one feature per extension named `ext-<name>`, generated into `rust/Cargo.toml`'s `[features]` from `KNOWN` (the only Cargo features left). | No `#[cfg(feature)]` inside an extension except for its own `optional` peers: `#[cfg(ext = "tls")]`, set by the build as `--cfg ext="tls"` for each enabled name. |

## Lifecycle hooks

| Hook | Way | Method | Notes |
| --- | --- | --- | --- |
| `process_init()` | once per process | Called from `origine_api_attach_isolate`'s first call (a `Once`), in manifest order. | `tls`: install the rustls crypto provider (today done lazily in `origine_tls`; verify where). |
| std collection | snapshot time | `src/api/init_loader.zig` `std_modules` becomes the concatenation of every enabled extension's `std`, core first. Rust extensions export theirs through `origine_ext_std_count/get(index, *out{id, source, len})`. | The snapshot's external references are the pure natives of those modules, in the same order. Add the manifest hash to the runtime fingerprint (`src/api/init_cache.zig`). |
| `host_init(host, ceiling)` | per host | `Host.create` (`src/api/host.zig`): attach the Rust side unconditionally (`origine_api_attach_isolate`; delete `ensureRust`), then for each enabled extension call its hook with its ceiling (`Config.ceiling.<name>`, or the extension's default). Rust: fills `HostState.slots[i]`. | A ceiling that does not validate fails `Host.create` with the extension's name. `configureRust`'s hand-written `OriginCfg` becomes per-extension config passed through one function `origine_ext_configure(isolate, index, bytes)` with the ceiling serialized by the Zig descriptor's `ceiling` type (`extern struct`). |
| bind | per realm | `Host.install`: create `api` as an `ObjectTemplate` instance with a **lazy data property** per namespace (`SetLazyDataProperty`); the getter callback builds the namespace table from the extension's `RawNative`s (the body of `installRustNatives`, without the `needs` filter) plus the kinds' classes, freezes it and returns it. | Replaces `glue_script.ensure`, `bindCapability`, `native.bind`. The table has a null prototype. `api` is frozen after creation (lazy data properties stay lazy under `SetIntegrityLevel(frozen)`: verify with a test; if not, define them as accessors with `ReadOnly \| DontDelete` and cache the value in a private slot). |
| `poll` | per turn | `host::turn` (`host.rs`) keeps its fixed core steps (`tick_all`, `step_draining`, completions) and then calls each extension's `deliver(scope) -> usize` in manifest order (`channel::service`, `sub::deliver_all`, the H2 hubs). `live_items` becomes the sum of each extension's `work(&HostState) -> Work { ops, refs }`. | `Host.settle` (`host.zig`) is unchanged except that `Stalled` is built from the summed counts (section "Keep-alive" of [03-loop.md](03-loop.md)). |
| `host_deinit` | per host | Reverse manifest order, before `Runtime.destroy` (as `module.zig`'s `destroy` is today). | An extension's teardown may still call V8 (it owns `Global`s). |

## What stage 0 deletes

`rust/crates/origine_api/src/registry.rs`; `needs` in `#[native]` and `enum Needs`; every `#[cfg(feature = …)]`
in `origine_api`; the `http` / `tls` / `dns` / `quic` features in both `Cargo.toml`s; `FEATURES` and `if_feature`
(`build/bazel/features.bzl`; `COMPRESSION` stays); the per-feature options in `build.zig`; `Config.modules`,
`Config.fs`, `Config.net`, `Config.runtime`, `Config.isolates` as fixed fields (they become
`Config.ceiling.<name>`); `src/api/std/modules.zig`; `netFlag` in `src/main.zig` (the `net` extension declares
`--net-connect` / `--net-listen`, and `main.zig` loops over the enabled extensions' `flags`).

The JS glue (`src/js/glue/`) **stays in stage 0** and is deleted namespace by namespace as later stages replace
what it wraps; its `Module` enum shrinks with it.

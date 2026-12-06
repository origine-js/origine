/* C ABI of the Rust `origine_api` crate (guest API natives written against the `v8` crate), linked
 * from liborigine_native. Zig (src/api/host.zig) calls it; the semantics are in
 * docs/async-host-contract.md.
 *
 * CONTRACT (docs/contracts.md, surfaces B and C): this header is the source of truth.
 *   - Rust: rust/crates/origine_api/src/abi_gen.rs is generated from it (`just gen-contracts`) and
 *     lib.rs / registry.rs use its structs and must define its functions with these exact
 *     signatures (compile-time checked).
 *   - Zig: src/api/api_abi.zig declares the same structs and prototypes; `just check-contracts`
 *     compiles a generated C file (src/api/api_abi_check.c) against this header with clang.
 * Generator rules: name every function parameter; keep one declaration per line. */
#ifndef ORIGINE_API_H
#define ORIGINE_API_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* What the embedder allows (`origine_api_configure`). */
typedef struct origine_api_cfg {
  uint32_t max_runtimes;
  uint32_t backends_mask; /* bit 1 << k allows io backend kind k (1 uring, 2 kqueue, 4 threaded) */
  uint32_t default_entries;
  int32_t fs_root_fd; /* a directory descriptor the Rust side duplicates; -1 = no fs */
  uint8_t fs_write;
  uint8_t fs_async;
  const uint8_t *net_rules; /* the network ceiling, as text (see origine_api_core::net_rules); borrowed during the call */
  size_t net_rules_len;
} origine_api_cfg;

/* What V8 may assume about a native (mirrors binding.SideEffect in src/api/binding.zig). */
enum origine_api_side_effect { ORIGINE_API_SIDE_NONE = 0, ORIGINE_API_SIDE_RECEIVER = 1, ORIGINE_API_SIDE_ANY = 2 };

/* A v8::FunctionCallback: the argument is `const v8::FunctionCallbackInfo *`. */
typedef void (*origine_api_callback)(const void *info);

/* One guest-visible native. `path` is "namespace.name" (static, NUL-terminated); Zig installs
 * `callback` as `native.<namespace>.<name>`. */
typedef struct origine_api_native {
  const char *path;
  origine_api_callback callback;
  uint32_t side_effect; /* enum origine_api_side_effect */
} origine_api_native;

/* The natives registry. Written as `#[native(path = "...")]` in Rust; Zig installs whatever it lists. */
size_t origine_api_natives_count(void);
/* Fills `out` with entry `index` (< count); returns 0, or -1 when out of range. */
int origine_api_natives_get(size_t index, origine_api_native *out);

/* One extension of the Rust registry, in registry order: its name and the range of the natives
 * registry (origine_api_natives_get) that is its own. Zig matches its descriptors with `rust = true` by name. */
typedef struct origine_api_ext {
  const char *name; /* static, NUL-terminated */
  size_t first_native;
  size_t native_count;
} origine_api_ext;

size_t origine_api_ext_count(void);
/* Fills `out` with extension `index` (< count); returns 0, or -1 when out of range. */
int origine_api_ext_get(size_t index, origine_api_ext *out);

/* Attaches the Rust per-isolate state to a live isolate; false when already attached. */
bool origine_api_attach_isolate(void *isolate);
/* Drops it; call before the isolate is disposed. */
void origine_api_detach_isolate(void *isolate);
/* Sets the ceilings and the fs root of the attached Host (once, after attach). `cfg` is read. */
void origine_api_configure(void *isolate, const origine_api_cfg *cfg);
/* Checks network rule text: 0 when it parses, else the length of the message written to `message` (at most `message_cap` bytes, no NUL). */
size_t origine_api_net_rules_check(const uint8_t *rules, size_t rules_len, uint8_t *message, size_t message_cap);
/* Waits for work and runs it; returns the number of live items or -1 on error. timeout_ns < 0 =
 * forever (still returns on origine_api_wake). */
int64_t origine_api_poll(void *isolate, uint8_t block, int64_t timeout_ns);
/* 1 when any runtime has live tasks or ops, or a promise waits to settle. */
uint8_t origine_api_has_work(void *isolate);
/* An fd that becomes readable when poll(block = 0) would progress; -1 when there is none. */
int64_t origine_api_pollable(void *isolate);
/* Interrupts a blocking origine_api_poll. Thread-safe. */
void origine_api_wake(void *isolate);
/* A realm of `isolate` is gone (`scope_key` is the address of its Zig `ScopeState`): runs every extension's
 * realm_release hook, last extension first. No-op when nothing is attached. */
void origine_api_realm_release(void *isolate, size_t scope_key);
/* Closes the channel end `handle` (an unknown handle is ignored). Thread-safe; for the thread of an
 * isolate that is going away, for the ends it was given. */
void origine_api_channel_close(uint32_t handle);
/* Discards the stashed value `id` (an unknown id is ignored), closing the ports in it. Thread-safe. */
void origine_api_stash_discard(uint64_t id);

#ifdef __cplusplus
}
#endif
#endif

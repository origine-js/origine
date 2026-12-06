//! The guest-visible `api` (host, fs, io, graph, context) and the typed binding layer behind it.
//!
//! - `Host` owns authority and drives the init -> `main(api)` lifecycle.
//! - `binding` / `Call` are the DX for writing JS-native functions as ordinary typed
//!   Zig functions; see src/api/binding.zig.
//! - The guest side lives in src/js/ (`glue/` and the `origine:@std/*` modules).
pub const Host = @import("api/host.zig").Host;
pub const NetConfig = @import("api/host.zig").NetConfig;
pub const loopback_rules = @import("api/host.zig").loopback_rules;
pub const checkNetRules = @import("api/host.zig").checkNetRules;
pub const tls_enabled = @import("ext/index.zig").has("tls");
pub const http_enabled = @import("ext/index.zig").has("http");
pub const dns_enabled = @import("ext/index.zig").has("dns");
pub const Config = @import("api/host.zig").Config;
pub const ThreadIsolate = @import("ext/isolate/thread_isolate.zig").ThreadIsolate;
pub const IsolateConfig = @import("api/host.zig").IsolateConfig;
pub const ThreadIsolateOutcome = @import("ext/isolate/thread_isolate.zig").Outcome;
pub const FsConfig = @import("api/host.zig").FsConfig;
pub const RuntimeConfig = @import("api/host.zig").RuntimeConfig;
pub const EnvPair = @import("ext/host/env.zig").Pair;
pub const Errno = @import("api/errno.zig").Errno;
pub const errnoOf = @import("api/errno.zig").of;
pub const errnoOfFs = @import("api/errno.zig").ofFs;
pub const Error = @import("api/errno.zig").Error;
pub const narrowError = @import("api/errno.zig").narrow;
/// `errno.zig` itself, for `isBinding` / `requireBinding` (named to avoid the `errno` cell).
pub const binding_errors = @import("api/errno.zig");
pub const errno_module_source = @import("api/errno.zig").module_source;
pub const binding = @import("api/binding.zig");
pub const Call = @import("api/call.zig").Call;
pub const std_io_id = @import("ext/fs/std/io.zig").id;
pub const std_io_source = @import("ext/fs/std/io.zig").source;
pub const glue = @import("api/glue.zig");
pub const init_loader = @import("api/init_loader.zig");
pub const json_module = @import("api/json_module.zig");
pub const std_modules = @import("api/init_loader.zig").std_modules;
/// The default extensions (`Config.extensions`), for tests that add their own.
pub const extensions = @import("ext/index.zig").all;
/// The C ABI of the Rust registry (`origine_api.h`), for the test that matches it with the descriptors.
pub const abi = @import("api/api_abi.zig");
pub const Extension = @import("ext/ext.zig").Extension;
pub const module = @import("api/module.zig");
pub const transformer = @import("api/transform/transformer.zig");
pub const oxc = @import("api/transform/oxc.zig");
pub const transformers = @import("api/transform/transformers.zig");
pub const init_cache = @import("api/init_cache.zig");
pub const cache_dir = @import("api/cache_dir.zig");
/// The module graph natives, for tests that drive them without a guest in the realm.
pub const graph_api = @import("ext/graph/graph.zig");

//! Loops, timers and the promises of async natives. Rust only: no namespace and no std module; it
//! exists so the Zig and Rust halves match by name and so `requires` can name it.
const ext = @import("../ext.zig");

pub const extension: ext.Extension = .{
    .name = "runtime",
    .rust = true,
};

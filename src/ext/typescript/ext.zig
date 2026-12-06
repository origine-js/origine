//! The oxc TypeScript/JSX transformer's std module.
const ext = @import("../ext.zig");
const std_oxc = @import("../../api/std/transformer/oxc.zig");

const std_modules = std_oxc.modules();

pub const extension: ext.Extension = .{
    .name = "typescript",
    .requires = &.{"graph"},
    .std = &std_modules,
};

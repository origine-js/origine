//! Channels. Installed by `native.threading.attach`, never by `native.bind`.
const ext = @import("../ext.zig");

pub const extension: ext.Extension = .{
    .name = "channel",
    .rust = true,
    .requires = &.{"runtime"},
    .namespaces = &.{.{ .name = "channel", .bindable = false, .rust = "channel" }},
};

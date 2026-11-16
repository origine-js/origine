# Vendored rules_zig 0.17.0

Source: the Bazel Central Registry's pin for rules_zig 0.17.0
(`https://github.com/hermeticbuild/rules_zig/releases/download/v0.17.0/rules_zig-0.17.0.tar.gz`,
integrity `sha256-PBMU9MuQ9VNyBo+xmqKl+HJNlCQNpFUE2zX0jXqIwqk=`).

Local changes:

- The registry's `module_dot_bazel_version.patch`.
- The Zig library files are declared action inputs (formerly `build/bazel/rules_zig-sdk-inputs.patch`).
- `zig_target_toolchain` takes `cpu`, passed to Zig as `-mcpu`.

Rebuilt from the above after the original vendored copy was lost.

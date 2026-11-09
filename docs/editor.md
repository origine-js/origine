# Editor support (Zed)

Both language servers read what Bazel knows; nothing needs Cargo or `zig build`. Committed settings: `.zed/settings.json`.

- **Rust.** `just rust-project` runs rules_rust's `gen_rust_project` over `//rust/...` and writes `rust-project.json`
  (gitignored: absolute paths): every local crate and registry dependency, the proc-macro dylibs Bazel built
  (`origine_api_macros`) and generated sources (rusty_v8's `binding.rs`, through `RUSTY_V8_SRC_BINDING_PATH`).
  rust-analyzer loads it through `linkedProjects`; `checkOnSave` is off (use `just check-rust`). Re-run after
  changing a BUILD file or dependency.
- **Zig.** `just zls` writes `.zls/build_config.json` (the module graph of `//build/bazel/zls`: `@v8`, `@managed`,
  `@io`, `@engine`, `@util`, `@diagnostics`, `@mimalloc`, `@lz4`, `@safe`, the generated `origine_config` and
  `build_options`) and `zls.json` (ZLS's `build_runner_path`: `build/bazel/zls/build_runner.zig`, which prints that JSON).
  Re-run after changing a Zig target. ZLS runs its build runner only where a `build.zig` exists: the root one now;
  at the cutover replace it with `build/bazel/zls/stub_build.zig` (a `build` function with no steps, never run).
  rules_zig's own `zls_completion` also wants a Bazel-managed ZLS, which has no release for Zig 0.17 yet, so this uses
  the ZLS you installed.

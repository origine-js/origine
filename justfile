default:
    @just --list

# Rebuild V8 (fetch, patch, ninja). Plain `zig build` reuses the last archive; run this
# after changing V8 or its patches. Pass `-Dv8_debug=true` for a debug V8.
build-v8 *args:
    zig build build-v8 {{args}}

# Bazel builds origine (build/bazel/build.py): `build [dev|release-fast|release-balanced|release-small|v8-debug] [-x feature-profile] [-F features] [-C compression]`; `just show` lists them all.
build *args:
    uv run --script build/bazel/build.py build {{args}}

# Build, then run: `just run [options] -- <init.js> args`.
run *args:
    uv run --script build/bazel/build.py run {{args}}

# Pick a build profile (or edit a copy of one), features and compression in a TUI, then build, run or print the command.
interactive:
    uv run --script build/bazel/build.py interactive

alias i := interactive

# Print the build profiles, features, compression and every module's mode.
show *args:
    uv run --script build/bazel/build.py show {{args}}

# Run every examples/**/init.{js,ts} on a Bazel build and list the failures.
examples *args:
    uv run --script build/bazel/build.py examples {{args}}

# Working on V8 or its patches: rebuild a debug V8 (quick incremental compiles), then run.
v8-dev *args:
    zig build build-v8 -Dv8_debug=true
    zig build run -Dv8_debug=true -- {{args}}

# Fetch V8 and apply patches, then edit lib/v8_zig/.lp-cache/v8-*/.
patch-v8:
    zig build patch-v8

# Every Bazel test (`//:tests`): the Zig suites, Rust crates, contracts and REPL smoke test.
test *args:
    bazel test {{args}} //:tests

# The networking crates' tests (origine_tls, origine_h2, origine_dns); h2 links nghttp2 and rustls links AWS-LC, both built by Bazel.
test-net *args:
    bazel test {{args}} //rust/crates/origine_tls:tls_test //rust/crates/origine_h2:h2_test //rust/crates/origine_dns:dns_test

# Exercise the REPL in a real pseudo-terminal (Tab, suggestions, history, colors).
test-repl *args:
    bazel test {{args}} //src:repl_terminal_smoke

# Everything CI-style: cross-language contracts, Rust lints + Miri, then formatting and JS/TS lint.
check: check-contracts check-rust check-format check-types check-size

oxlint := "oxlint@1.89.0"
oxfmt := "oxfmt@0.74.0"
js_paths := "bench examples src/js src/ext src/repl"
typescript := "typescript@7.0.2"
tsc := typescript

# Rust: clippy with warnings denied (`--config=clippy` in .bazelrc, over every local crate; Cargo's [workspace.lints]
# are applied through //rust:lints: every `unsafe` needs a `// SAFETY:` comment, enforced by
# clippy::undocumented_unsafe_blocks and friends in rust/Cargo.toml) and Miri over the crates'
# tests (still Cargo). the extension crates (the V8 glue) cannot run under Miri because it links V8; its pure-Rust logic
# lives in origine_api_core, which is Miri-tested. Miri runs origine_io against its pure-Rust fake of the C API (cfg(miri)).
check-rust:
    bazel build --config=clippy //rust/... //rust/crates/ext/io:io_test
    cd rust && MIRIFLAGS="-Zmiri-disable-isolation" cargo miri test --offline --locked -p origine_io -p origine_oxc -p origine_repl -p origine_api_core -p origine_api_fs -p origine_api_macros

# The default release build (release-balanced) stays within the binary budget (docs/http-design.md): 70 MB, stripped
# (Bun's size). `limit` is in MB (10^6 bytes). Other profile: `uv run --script build/bazel/build.py check-size release-small`.
check-size limit="70":
    uv run --script build/bazel/build.py check-size --limit {{limit}}

# Formatting (rustfmt, zig fmt, oxfmt) and JS/TS lint (oxlint, configured in .oxlintrc.json).
check-format:
    cd rust && cargo fmt --check -p origine_native $(for d in crates/*; do printf ' -p %s' "$(basename $d)"; done)
    zig fmt --check build.zig src
    vpx {{oxfmt}} --check {{js_paths}}
    vpx {{oxlint}} -D warnings {{js_paths}}

# Regenerate the committed files derived from another language's declarations (bindgen over the C
# headers, errno table and oxc ABI check from Zig). See docs/contracts.md.
gen-contracts:
    bazel run //build/bazel/contracts:gen

# Fail when a generated contract file is stale, or when Zig/C/Rust declarations of the same ABI
# differ: regenerates (Bazel actions) and diffs, compiles the Zig-generated C checks against the
# headers, checks exported symbol prefixes and registered natives, and runs the Zig tests that compare
# c_api.zig, op.zig and backend.zig with origine_io.h. (The Rust-side comparisons are compile-time
# checks in `check-rust`.)
check-contracts:
    bazel test //build/bazel/contracts:contracts //:test-io

# TypeScript: the declarations of `types/` (@origine/types) against their own tests (positive cases and
# `@ts-expect-error` negatives), the examples and benchmarks that run on origine, and a check that
# every public name of the JS runtime is declared. Needs network on the first run (the runner fetches tsc).
check-types:
    types/scripts/check-surface.sh
    vpx {{tsc}} -p types/tests
    vpx {{tsc}} -p types/tests/repl
    vpx {{tsc}} -p types/tests/tsconfig.examples.json

# Apply the formatters (rustfmt, zig fmt, oxfmt).
format:
    cd rust && cargo fmt -p origine_native $(for d in crates/*; do printf ' -p %s' "$(basename $d)"; done)
    zig fmt build.zig src
    vpx {{oxfmt}} {{js_paths}}

# Bazel (migration in progress; docs/bazel-migration-progress.md). Everything above uses Bazel except
# `build-v8`, `v8-dev`, `patch-v8` (the Zig/GN V8 build) and until cutover.

# Editor support (Zed; docs/editor.md). rust-analyzer reads rust-project.json (every local crate, proc macros and
# generated sources through Bazel); ZLS reads .zls/build_config.json (the Zig modules) through zls.json.
rust-project *args:
    bazel run @rules_rust//tools/rust_analyzer:gen_rust_project -- {{args}} //rust/...

zls:
    python3 build/bazel/zls/write_config.py

# Fetch the pinned V8 source and apply its patch series, without compiling it; prints where it is.
bazel-patch-v8:
    bazel fetch --repo=@v8
    @echo "$(bazel info output_base)/external/$(bazel mod dump_repo_mapping '' | python3 -c 'import json, sys; print(json.load(sys.stdin)["v8"])')"

# Build V8 with Bazel; source and patch changes invalidate its actions.
bazel-build-v8 *args:
    bazel build @v8//:icu/v8 {{args}}

# Regenerate the registry crate specs from rust/Cargo.lock (Cargo supplies metadata only).
bazel-sync-rust-deps:
    uv run --script build/bazel/sync-rust-deps.py

bazel-check-rust-deps:
    uv run --script build/bazel/sync-rust-deps.py --check

# Move V8 and the Chromium sources of its DEPS (ICU, libc++, LLVM, ...) in MODULE.bazel to a V8 release.
bazel-bump-v8 version:
    uv run --script build/bazel/bump_v8.py {{version}}

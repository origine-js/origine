#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
"""CONTRACT (docs/contracts.md, surface F): every `#[no_mangle]` / `#[unsafe(no_mangle)]` fn in the
Rust crates must have a name starting with a prefix that rust/build.zig keeps global
(`KEPT_SYMBOL_PREFIXES` in build/bazel/exports.bzl); anything else is hidden by the pre-link step and Zig cannot call it.
(origine_api_macros only generates `origine_api_native_*` items.) The prefixes are read from
build/bazel/exports.bzl (run by Bazel as //build/bazel/contracts:check_exports).

usage: check-exports.py   (from anywhere; prints violations, exits 1 if any)
"""

import ast
import re
import sys
from pathlib import Path

# Not resolve(): under Bazel this is the runfiles tree, whose symlinks must not lead back to the source tree.
ROOT = Path(__file__).absolute().parent.parent.parent

NO_MANGLE = re.compile(r"^\s*#\[(unsafe\()?no_mangle")
FN = re.compile(r"fn ([A-Za-z_0-9]+)")


def kept_prefixes() -> list[str]:
    tree = ast.parse((ROOT / "build" / "bazel" / "exports.bzl").read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "KEPT_SYMBOL_PREFIXES" for t in node.targets):
            return list(ast.literal_eval(node.value))
    return []


def sources() -> list[Path]:
    files: list[Path] = []
    for base in (ROOT / "rust" / "crates", ROOT / "rust" / "src"):
        for path in sorted(base.rglob("*.rs")):
            posix = path.as_posix()
            if "/src" not in posix or "/target/" in posix:
                continue
            if "origine_api_macros" in posix:
                continue
            files.append(path)
    return files


def main() -> int:
    prefixes = kept_prefixes()
    if not prefixes:
        print("check-exports: KEPT_SYMBOL_PREFIXES not found in build/bazel/exports.bzl", file=sys.stderr)
        return 2
    bad = False
    for path in sources():
        armed = False
        for line in path.read_text().splitlines():
            if NO_MANGLE.match(line):
                armed = True
                continue
            if not armed:
                continue
            match = FN.search(line)
            if match is None:
                continue
            name = match.group(1)
            armed = False
            if not any(name.startswith(prefix) for prefix in prefixes):
                print(
                    f"{path}: #[no_mangle] fn {name} does not start with a kept prefix "
                    f"({' '.join(prefixes)})"
                )
                bad = True
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

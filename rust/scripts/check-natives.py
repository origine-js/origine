#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
"""CONTRACT (docs/contracts.md, surface B): the guest glue (src/js/glue/*.js) must use exactly the
natives the Rust registry declares (`#[native(path = "namespace.name")]` in
rust/crates/origine_api and rust/crates/ext/*, and the class installers of `#[class(path = "namespace.Class")]`).
  - every registered `namespace.name` is referenced in the glue (as `native.ns.name`, or `ops.name`
    or `file("name", ..)`/`dir("name", ..)` for the async fs ops, which glue/fs.js reaches through `makeAsyncOps(native.fsAsync, ..)`);
  - every `native.<registered namespace>.<name>` the glue mentions is registered;
  - every `#[native]` fn and `#[class]` impl is named exactly once in an `extension!` of its crate (rustc does
    not report the unused constant the macros emit, so nothing else would);
  - the optional extensions agree: the names of build.zig's `optional` table are the keys of `KNOWN` in
    build/extensions.bzl, the root Cargo features (minus `default`) are the union of their `cargo` lists, and
    every one has a descriptor in src/ext/index.zig.

usage: check-natives.py   (from anywhere; prints violations, exits 1 if any)
"""

import ast
import re
import sys
from pathlib import Path

# Not resolve(): under Bazel this is the runfiles tree, whose symlinks must not lead back to the source tree.
ROOT = Path(__file__).absolute().parent.parent.parent
CRATES = ROOT / "rust" / "crates"
# The extensions: `origine_api` until each is peeled, then one crate each under `crates/ext/`.
SOURCES = [CRATES / "origine_api" / "src", *sorted(CRATES.glob("ext/*/src"))]
GLUE = ROOT / "src" / "js" / "glue"

ATTRIBUTE = re.compile(r"^#\[(native|class)\(")
PATH = re.compile(r'path = "([A-Za-z0-9]+\.[A-Za-z0-9]+)"')


def registered() -> list[str]:
    paths: set[str] = set()
    for source in sorted(path for root in SOURCES for path in root.glob("*.rs")):
        for line in source.read_text().splitlines():
            if ATTRIBUTE.match(line):
                paths.update(PATH.findall(line))
    return sorted(paths)


EXTENSION = re.compile(r"extension!\s*\{.*?natives:\s*\[(.*?)\],\s*hooks:", re.S)
NATIVE_FN = re.compile(r"^#\[native\(.*?\bfn (\w+)", re.S | re.M)
CLASS_IMPL = re.compile(r"^#\[class\(.*?^impl (\w+)", re.S | re.M)


def unlisted() -> list[str]:
    declared: list[tuple[str, str]] = []
    listed: list[tuple[str, str]] = []
    for source in sorted(path for root in SOURCES for path in root.glob("*.rs")):
        text = source.read_text()
        module = source.stem
        declared.extend((module, name) for name in NATIVE_FN.findall(text) + CLASS_IMPL.findall(text))
        for block in EXTENSION.findall(text):
            for entry in re.sub(r"#\[[^\]]*\]", "", block).split(","):
                segments = entry.strip().split("::")
                if segments != [""]:
                    listed.append((segments[-2] if len(segments) > 1 else module, segments[-1]))
    problems = [
        f"{module}::{name} is listed {listed.count((module, name))} times in extension! (must be once)"
        for module, name in declared
        if listed.count((module, name)) != 1
    ]
    problems.extend(
        f"extension! lists {module}::{name}, which is no #[native] fn or #[class] type"
        for module, name in listed
        if (module, name) not in declared
    )
    return problems


def known() -> dict:
    """`KNOWN` of build/extensions.bzl, read without running it."""
    for node in ast.parse((ROOT / "build" / "extensions.bzl").read_text()).body:
        if isinstance(node, ast.Assign) and any(getattr(target, "id", None) == "KNOWN" for target in node.targets):
            return ast.literal_eval(node.value)
    return {}


def manifest() -> list[str]:
    """Disagreements between the manifest and the files that mirror it."""
    names = known()
    problems = []
    if not names:
        return ["build/extensions.bzl has no KNOWN"]
    table = re.search(r"const optional = \[_\]struct \{.*?\}\{(.*?)\n\};", (ROOT / "build.zig").read_text(), re.S)
    zig = re.findall(r'\.name = "(\w+)"', table.group(1)) if table else []
    if zig != list(names):
        problems.append(f"build.zig optional is {zig}, KNOWN is {list(names)}")
    cargo = (ROOT / "rust" / "Cargo.toml").read_text()
    features = cargo.split("[features]", 1)[1].split("\n[", 1)[0]
    declared = {match for match in re.findall(r"^(\w+)\s*=", features, re.M) if match != "default"}
    wanted = {feature for info in names.values() for feature in info["cargo"]}
    if declared != wanted:
        problems.append(f"rust/Cargo.toml features are {sorted(declared)}, the cargo lists of KNOWN are {sorted(wanted)}")
    index = (ROOT / "src" / "ext" / "index.zig").read_text()
    problems.extend(
        f"{name} is in KNOWN but has no descriptor in src/ext/index.zig"
        for name in names
        if f'@import("{name}/ext.zig")' not in index
    )
    return problems


def glue_lines() -> list[str]:
    lines: list[str] = []
    for source in sorted(GLUE.rglob("*")):
        if source.is_file():
            lines.extend(source.read_text(errors="replace").splitlines())
    return lines


def main() -> int:
    paths = registered()
    if not paths:
        print("check-natives: no registered natives found", file=sys.stderr)
        return 2
    lines = glue_lines()
    status = 0
    for problem in manifest() + unlisted():
        print(f"check-natives: {problem}", file=sys.stderr)
        status = 1
    for path in paths:
        namespace, name = path.split(".", 1)
        used = any(
            re.search(rf"native\.{namespace}\.{name}\b", line)
            or re.search(rf"\bops\.{name}\b", line)
            or re.search(rf"^\s*\.{name}\(", line)
            # glue/fs.js names the async ops as strings: file("fileRead", ...), dir("openDir", ...)
            or re.search(rf"\b(?:file|dir)\(['\"]{name}['\"]", line)
            for line in lines
        )
        if not used:
            print(
                f"check-natives: {path} is registered in Rust but never used by src/js/glue",
                file=sys.stderr,
            )
            status = 1
    for namespace in sorted({path.split(".", 1)[0] for path in paths}):
        mentioned = {
            match
            for line in lines
            for match in re.findall(rf"native\.{namespace}\.([A-Za-z0-9]+)", line)
        }
        for name in sorted(mentioned):
            if f"{namespace}.{name}" not in paths:
                print(
                    f"check-natives: the glue uses native.{namespace}.{name}, "
                    "which no #[native(path = ...)] registers",
                    file=sys.stderr,
                )
                status = 1
    return status


if __name__ == "__main__":
    sys.exit(main())

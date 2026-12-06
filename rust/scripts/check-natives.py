#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
"""CONTRACT (docs/contracts.md, surface B): the guest glue (src/js/glue/*.js) must use exactly the
natives the Rust registry declares (`#[native(path = "namespace.name")]` in
rust/crates/origine_api, and the class installers of `#[class(path = "namespace.Class")]`).
  - every registered `namespace.name` is referenced in the glue (as `native.ns.name`, or `ops.name`
    or `file("name", ..)`/`dir("name", ..)` for the async fs ops, which glue/fs.js reaches through `makeAsyncOps(native.fsAsync, ..)`);
  - every `native.<registered namespace>.<name>` the glue mentions is registered;
  - every `#[native]` fn and `#[class]` impl is named exactly once in an `extension!` of its crate (rustc does
    not report the unused constant the macros emit, so nothing else would).

usage: check-natives.py   (from anywhere; prints violations, exits 1 if any)
"""

import re
import sys
from pathlib import Path

# Not resolve(): under Bazel this is the runfiles tree, whose symlinks must not lead back to the source tree.
ROOT = Path(__file__).absolute().parent.parent.parent
API = ROOT / "rust" / "crates" / "origine_api" / "src"
GLUE = ROOT / "src" / "js" / "glue"

ATTRIBUTE = re.compile(r"^#\[(native|class)\(")
PATH = re.compile(r'path = "([A-Za-z0-9]+\.[A-Za-z0-9]+)"')


def registered() -> list[str]:
    paths: set[str] = set()
    for source in sorted(API.glob("*.rs")):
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
    for source in sorted(API.glob("*.rs")):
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
    for problem in unlisted():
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

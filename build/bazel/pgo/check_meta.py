"""Fails unless Google's builtin PGO metadata names the V8 commit MODULE.bazel pins (argv: meta.json MODULE.bazel)."""
import json
import re
import sys


# Reads both files and returns the process exit code; retains nothing.
def main(meta_path: str, module_path: str) -> int:
    with open(meta_path) as file:
        meta = json.load(file)
    with open(module_path) as file:
        module = file.read()
    pinned = re.search(r'name = "v8",\s+sources = \{\s+"\.": "https://chromium\.googlesource\.com/v8/v8\.git@([0-9a-f]{40})"', module)
    if not pinned:
        print("MODULE.bazel: no `v8` git_source with a `.` source", file=sys.stderr)
        return 1
    if meta.get("revision") != pinned.group(1):
        print(f"Google's profile is for V8 {meta.get('version')} at {meta.get('revision')}, not the pinned {pinned.group(1)}", file=sys.stderr)
        return 1
    if "x64" not in meta.get("profile", []):
        print("Google published no x64 profile", file=sys.stderr)
        return 1
    return 0


sys.exit(main(sys.argv[1], sys.argv[2]))

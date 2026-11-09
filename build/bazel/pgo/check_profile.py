"""Fails unless the measured builtin profile still fits the build.

argv: manifest.json builtins.profile MODULE.bazel .bazelrc then the V8 patches (the V8 source series and the
Bazel overlay). The manifest (lib/v8_zig/build-tools/scripts/train-pgo.py) records the V8 commit, the profile's
digest, the Bazel `@v8//` options and a digest of every patch that shapes builtin graphs; any difference means
retraining (`just bazel-train-pgo`, docs: lib/v8_zig/docs/builtin-pgo.md).
"""
import hashlib
import json
import re
import sys
from pathlib import Path


# Borrows the patch paths through return; returns copied digests by `<series>/<name>`, as the trainer
# records them (the profile flags of overlay patch 0008 change no graph and are left out).
def patch_digests(paths: list[str]) -> dict[str, str]:
    series = {"build-tools/patches/v8": "lib/v8_zig/build-tools/patches/v8", "bazel/patches/v8": "build/bazel/patches/v8"}
    digests = {}
    for path in paths:
        name = Path(path).name
        for marker, prefix in series.items():
            if marker in path and name != "0008-mksnapshot-pgo.patch":
                digests[f"{prefix}/{name}"] = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    return digests


# Reads the files named by argv and returns the exit code; retains nothing.
def main(argv: list[str]) -> int:
    manifest = json.loads(Path(argv[0]).read_text())
    problems = []
    if hashlib.sha256(Path(argv[1]).read_bytes()).hexdigest() != manifest["profile_sha256"]:
        problems.append("builtins.profile differs from its manifest")
    pinned = re.search(r'name = "v8",\s+sources = \{\s+"\.": "https://chromium\.googlesource\.com/v8/v8\.git@([0-9a-f]{40})"', Path(argv[2]).read_text())
    if not pinned or pinned.group(1) != manifest["revision"]:
        problems.append(f"trained for V8 {manifest['revision']}, MODULE.bazel pins {pinned and pinned.group(1)}")
    flags = sorted(
        line.split(None, 1)[1].strip() for line in Path(argv[3]).read_text().splitlines()
        if re.match(r"build\s+--@v8//", line)
    )
    configuration = manifest["configuration"]
    if flags != configuration["v8_flags"]:
        problems.append(f"@v8 options changed: trained with {configuration['v8_flags']}, now {flags}")
    patches = patch_digests(argv[4:])
    for name in sorted(set(patches) | set(configuration["patches"])):
        if patches.get(name) != configuration["patches"].get(name):
            problems.append(f"patch {name} changed since the profile was trained")
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


sys.exit(main(sys.argv[1:]))

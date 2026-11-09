#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.8"
# dependencies = []
# ///
"""Generated cross-language contract files (docs/contracts.md): a thin wrapper around Bazel, which owns them.

  contracts.py gen     bazel run //build/bazel/contracts:gen    (rewrite the committed generated files)
  contracts.py check   bazel test //build/bazel/contracts:contracts   (regenerate and diff each file,
                       compile the Zig-generated C checks against the headers, exported-symbol
                       prefixes, registered natives)

The file list and the steps are in build/bazel/contracts/BUILD.bazel; `just gen-contracts` and
`just check-contracts` call Bazel directly.
"""

import subprocess
import sys

COMMANDS = {
    "gen": ["bazel", "run", "//build/bazel/contracts:gen"],
    "check": ["bazel", "test", "//build/bazel/contracts:contracts"],
}

if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit("usage: contracts.py gen|check")
    sys.exit(subprocess.call(COMMANDS[sys.argv[1]]))

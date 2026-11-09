"""`bazel run //build/bazel/contracts:gen`: copies each generated contract file over the committed one.

Arguments are `<runfile path>=<path in the checkout>` pairs (build/bazel/contracts/BUILD.bazel).
"""

import os
import shutil
import sys
from pathlib import Path

root = Path(os.environ["BUILD_WORKSPACE_DIRECTORY"])
runfiles = Path(__file__).absolute().parents[3]  # <name>.runfiles/_main/build/bazel/contracts/gen.py
for pair in sys.argv[1:]:
    source, _, target = pair.partition("=")
    shutil.copyfile(runfiles / source, root / target)
    print(f"gen-contracts: {target}")

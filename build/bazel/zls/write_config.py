#!/usr/bin/env python3
"""`just zls`: writes what ZLS needs to resolve `@import("@v8")` & co. without build.zig.

  .zls/build_config.json   the module graph, from `bazel run //build/bazel/zls:print_build_config`
  zls.json                 ZLS's workspace config: the build runner that prints that file (build_runner.zig)

Both are generated (absolute paths) and gitignored. Run it again when a Zig target, module or dependency
changes. ZLS also needs a build.zig in the workspace root to start the runner (stub_build.zig after the cutover).
"""

import json
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[3]
(root / ".zls").mkdir(exist_ok=True)
# The config names the generated modules' files in bazel-out: build them first.
subprocess.run(["bazel", "build", "--noshow_progress", "//src:origine_config", "//src:build_options"], cwd=root, check=True)
printed = subprocess.run(
    ["bazel", "run", "--ui_event_filters=-info", "--noshow_progress", "//build/bazel/zls:print_build_config"],
    cwd=root, check=True, stdout=subprocess.PIPE, text=True,
).stdout
config = json.loads(printed)  # fails loudly when the printer wrote something else
(root / ".zls" / "build_config.json").write_text(json.dumps(config, indent=2) + "\n")
(root / "zls.json").write_text(
    json.dumps({"build_runner_path": str(root / "build/bazel/zls/build_runner.zig"), "enable_build_on_save": False}, indent=2) + "\n"
)
modules = config["modules"]
print(f"zls: {len(modules)} modules, {sum(len(m['import_table']) for m in modules.values())} imports -> .zls/build_config.json, zls.json", file=sys.stderr)

"""The single target description of the C/C++ toolchain, the SDK probes and the ThinLTO probe.

Only macOS arm64 is supported; adding a platform adds an entry here and a platform/toolchain pair.
The deployment target and CPU come from `@origine_macos_sdk` (`MODULE.bazel`, or MACOSX_DEPLOYMENT_TARGET and ORIGINE_CPU).
"""

load("@origine_macos_sdk//:sdk_root.bzl", _CPU = "CPU", "DEPLOYMENT_TARGET", "SDK_ROOT")

ARCH = "arm64"
CPU = _CPU
ZIG_CPU = CPU.replace("-", "_")  # Zig spells the same CPU with underscores
TARGET = "{}-apple-macos{}".format(ARCH, DEPLOYMENT_TARGET)
SDK = SDK_ROOT

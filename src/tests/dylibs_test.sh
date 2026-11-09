#!/bin/sh
# The program's initial dyld graph: only libSystem (libc++ is linked statically).
# CoreFoundation and Security are loaded lazily by lib/v8_zig/binding/darwin-frameworks.cc; a
# `-framework` flag or dylib from any dependency would load them at every startup.
set -eu
binary=$1
libs=$(otool -L "$binary" | tail -n +2 | awk '{print $1}')
unexpected=$(printf '%s\n' "$libs" | grep -v -x -e '/usr/lib/libSystem.B.dylib' || true)
if [ -n "$unexpected" ]; then
  echo "$binary loads dylibs besides /usr/lib/libSystem.B.dylib:" >&2
  echo "$unexpected" >&2
  exit 1
fi

#!/usr/bin/env bash
# Builds a project: build.sh <project> <name> <device> <arch> <system version> <platform> [<Palm creator code>]
# The .exe and .cab, or the .prc, go to build/<device> in the project. Exit code 3 means the tools are not installed.
set -euo pipefail

echo "SB-STARTED"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tools="${SB_TOOLCHAIN:-$HOME/.local/share/sb-editor/toolchain}"
if [ ! -f "$tools/version" ]; then exit 3; fi

case "$1" in
  [A-Za-z]:* | \\\\*) project="$(wslpath -u "$1")" ;;
  *) project="$1" ;;
esac
name="$2" device="$3" arch="$4" version="$5" platform="$6" creator="${7:-}"
if [ "$platform" = palmos ] && [ ! -f "$tools/grimpalm/version" ]; then exit 3; fi

export PATH="$tools/cmake/bin:$PATH" GRIMACE_LLVM_ROOT="$tools/llvm" GRIMPALM_LLVM_ROOT="$tools/llvm"
id="$(printf '%s' "$project" | sha256sum | cut -c1-16)"
cache="${SB_BUILD_CACHE:-$HOME/.cache/sb-editor}"
work="$cache/$id/$device"
# CMake keeps old settings, so start clean when the tools or settings change.
stamp="$(cat "$tools/version" "$tools/grimpalm/version" 2>/dev/null) $here $*"
if [ "$(cat "$work/stamp" 2>/dev/null)" != "$stamp" ]; then rm -rf "$work"; fi
mkdir -p "$work"
# Each project takes about 50 MB here, so forget the ones not built for two weeks.
touch "$cache/$id"
find "$cache" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +

# Build from a copy, so symbols in the project's path cannot confuse CMake. The copied files are
# always new, so every warning is shown each time.
rm -rf "$work/src" "$work/packages"
cp -r "$project/src" "$work/src"
echo "SB-SOURCE $work/src/"

if [ "$platform" = palmos ]; then
  settings=(-S "$here/palm" -DCMAKE_TOOLCHAIN_FILE="$tools/grimpalm/cmake/toolchain.cmake" -DGRIMPALM_ARCH="$arch" -DSB_CREATOR="$creator")
else
  settings=(-S "$here" -DCMAKE_TOOLCHAIN_FILE="$tools/grimace/cmake/toolchain.cmake"
    -DGRIMACE_ARCH="$arch" -DGRIMACE_CE_VERSION="$version" -DGRIMACE_PLATFORM="$platform")
fi
cmake -B "$work" "${settings[@]}" -DSB_SOURCE="$work/src" -DSB_NAME="$name" > "$work/configure.log" 2>&1 || { cat "$work/configure.log"; exit 1; }
printf '%s' "$stamp" > "$work/stamp"
cmake --build "$work" --parallel 4 2>&1

out="$project/build/$device"
mkdir -p "$out"
if [ "$platform" = palmos ]; then
  cp "$work/$name.prc" "$out/$name.prc"
else
  cmake --build "$work" --target packages 2>&1
  cp "$work/$name.exe" "$out/$name.exe"
  cp "$work"/packages/*.cab "$out/$name.cab"
fi

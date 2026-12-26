#!/usr/bin/env bash
# Installs the build tools for SB Editor: Grimace for Windows CE, Grimpalm for Palm OS, their LLVM and CMake.
# Runs in Ubuntu (WSL on Windows). Everything goes in one folder, and no admin rights are needed.
set -euo pipefail

GRIMACE_COMMIT=67f48f17e835cfb4e1b920b8c8615fb19a64e846
GRIMPALM_COMMIT=9a5a04b65e0b0647f1907e920046d92feffd0c11
LLVM_VERSION=v8
LLVM_SHA256=0559bb17ed47c1f4902b0bb98e1754fec86dd311f95b350997204439e70f429c
CMAKE_VERSION=3.31.6
CMAKE_SHA256=5a1133ff103c71eb5120e2cc3de922733e7d8a26a98ae716397e8676adb367bf

HOME_DIR="${SB_TOOLCHAIN:-$HOME/.local/share/sb-editor/toolchain}"
WANTED="$GRIMACE_COMMIT $LLVM_VERSION $CMAKE_VERSION"

if [ "$(uname -m)" != x86_64 ]; then
  echo "The compiler is only available for x86-64 Linux." >&2
  exit 1
fi
for tool in curl git make python3 tar xz sha256sum; do
  if ! command -v "$tool" >/dev/null; then
    echo "Missing: $tool. Run: sudo apt install curl git make python3 tar xz-utils coreutils" >&2
    exit 1
  fi
done

# Grimpalm sits in its own folder, so adding it does not download the big compiler again.
add_grimpalm() {
  if [ "$(cat "$HOME_DIR/grimpalm/version" 2>/dev/null)" = "$GRIMPALM_COMMIT" ]; then return; fi
  echo "Downloading Grimpalm"
  local new="$HOME_DIR/grimpalm.new"
  rm -rf "$new"
  get_commit "$new" https://github.com/grimace-sdk/grimpalm.git "$GRIMPALM_COMMIT"
  echo "$GRIMPALM_COMMIT" > "$new/version"
  rm -rf "$HOME_DIR/grimpalm"
  mv "$new" "$HOME_DIR/grimpalm"
}

get_commit() { # folder url commit
  git init -q "$1"
  git -C "$1" fetch -q --depth 1 "$2" "$3"
  git -C "$1" -c advice.detachedHead=false checkout -q FETCH_HEAD
}

if [ "$(cat "$HOME_DIR/version" 2>/dev/null)" = "$WANTED" ]; then
  add_grimpalm
  echo "The build tools are installed in $HOME_DIR"
  exit 0
fi

mkdir -p "$(dirname "$HOME_DIR")"
work="$(mktemp -d "$HOME_DIR.new.XXXXXX")"
trap 'rm -rf "$work"' EXIT

fetch() { # url sha256 folder
  echo "Downloading $1"
  curl -fsSL --retry 3 -o "$work/download" "$1"
  echo "$2  $work/download" | sha256sum --check --quiet
  mkdir "$work/$3"
  tar -xf "$work/download" -C "$work/$3" --strip-components=1
  rm "$work/download"
}

fetch "https://github.com/grimace-sdk/llvm-builds/releases/download/$LLVM_VERSION/llvm-$LLVM_VERSION-linux-x86_64.tar.xz" "$LLVM_SHA256" llvm
fetch "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-linux-x86_64.tar.gz" "$CMAKE_SHA256" cmake

echo "Downloading Grimace"
get_commit "$work/grimace" https://github.com/grimace-sdk/grimace.git "$GRIMACE_COMMIT"

echo "$WANTED" > "$work/version"
rm -rf "$HOME_DIR"
mv "$work" "$HOME_DIR"
trap - EXIT
add_grimpalm
echo "Installed in $HOME_DIR"

#!/usr/bin/env bash
# Builds the optional macOS helper (Fn key + focused-text context).
# Needs the Xcode command line tools: xcode-select --install
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "The native helper is macOS-only; nothing to build on $(uname -s)." >&2
  exit 1
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$here/build"
mkdir -p "$out"

build_arch() {
  local arch="$1"
  local output_arch="$2"
  swiftc -O -swift-version 5 -target "$arch-apple-macos12" "$here/main.swift" -o "$out/vocalis-helper-$output_arch"
}

copy_helper_atomically() {
  local source="$1"
  local temporary="$out/.vocalis-helper.$$.tmp"
  rm -f "$temporary"
  cp "$source" "$temporary"
  chmod 755 "$temporary"
  mv -f "$temporary" "$out/vocalis-helper"
}

case "${1:-native}" in
  native)
    case "$(uname -m)" in
      arm64)
        build_arch arm64 arm64
        copy_helper_atomically "$out/vocalis-helper-arm64"
        ;;
      x86_64)
        build_arch x86_64 x64
        copy_helper_atomically "$out/vocalis-helper-x64"
        ;;
      *)
        echo "Unsupported macOS architecture: $(uname -m)" >&2
        exit 1
        ;;
    esac
    echo "Built $out/vocalis-helper ($(uname -m))"
    ;;
  universal)
    build_arch arm64 arm64
    build_arch x86_64 x64
    temporary="$out/.vocalis-helper.$$.tmp"
    rm -f "$temporary"
    lipo -create "$out/vocalis-helper-arm64" "$out/vocalis-helper-x64" -output "$temporary"
    chmod 755 "$temporary"
    mv -f "$temporary" "$out/vocalis-helper"
    echo "Built $out/vocalis-helper (arm64 + x86_64), plus architecture-specific copies"
    ;;
  release)
    # Keep both release helpers separate from the live development helper.
    build_arch arm64 arm64
    build_arch x86_64 x64
    echo "Built $out/vocalis-helper-arm64 and $out/vocalis-helper-x64"
    ;;
  *)
    echo "Usage: $0 [native|universal|release]" >&2
    exit 2
    ;;
esac

#!/usr/bin/env bash
# electron-builder notarizes and staples the app inside each dmg, but not the dmg itself. This
# notarizes and staples every dmg in the release folder, so a downloaded installer opens without
# a Gatekeeper prompt. Uses the same App Store Connect API key as electron-builder:
# APPLE_API_KEY (path to the .p8), APPLE_API_KEY_ID, APPLE_API_ISSUER.
set -euo pipefail

dir="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/release}"
: "${APPLE_API_KEY:?Set APPLE_API_KEY to the path of the App Store Connect API key (.p8)}"
: "${APPLE_API_KEY_ID:?Set APPLE_API_KEY_ID}"
: "${APPLE_API_ISSUER:?Set APPLE_API_ISSUER}"

shopt -s nullglob
dmgs=("$dir"/Vocalis-*.dmg)
[[ ${#dmgs[@]} -gt 0 ]] || { echo "No dmg in $dir"; exit 1; }
for dmg in "${dmgs[@]}"; do
  echo "Notarizing ${dmg##*/}…"
  xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait --timeout 30m
  xcrun stapler staple "$dmg"
done

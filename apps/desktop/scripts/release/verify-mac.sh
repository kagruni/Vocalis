#!/usr/bin/env bash
# Checks a finished macOS build before anything is published:
# every app is signed with a Developer ID under the hardened runtime, the bundled helper too,
# notarized and stapled, with the privacy strings macOS shows, and every dmg is accepted by
# Gatekeeper. Usage: scripts/release/verify-mac.sh [release dir]
set -euo pipefail

dir="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/release}"
failures=0
check() {
  local what="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "  ok    $what"; else echo "  FAIL  $what"; failures=$((failures + 1)); fi
}
signed_with_runtime() {
  local info
  info="$(codesign -dv --verbose=4 "$1" 2>&1)"
  grep -q 'Authority=Developer ID Application' <<<"$info" && grep -q 'flags=.*runtime' <<<"$info" && ! grep -q 'TeamIdentifier=not set' <<<"$info"
}
matching_architecture() {
  [[ "$(lipo -archs "$1/Contents/MacOS/Vocalis")" == "$(lipo -archs "$1/Contents/Resources/vocalis-helper")" ]]
}
matching_hook_architecture() {
  local app="$1"
  local hook="$app/Contents/Resources/app.asar.unpacked/node_modules/uiohook-napi/build/Release/uiohook_napi.node"
  [[ -f "$hook" ]] && [[ "$(lipo -archs "$app/Contents/MacOS/Vocalis")" == "$(lipo -archs "$hook")" ]]
}
has_plist_key() {
  /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist"
}

shopt -s nullglob
apps=("$dir"/mac*/Vocalis.app)
dmgs=("$dir"/Vocalis-*.dmg)
[[ ${#apps[@]} -gt 0 ]] || { echo "No Vocalis.app under $dir/mac*/"; exit 1; }

for app in "${apps[@]}"; do
  echo "${app#"$dir"/}"
  check "signature is valid (deep, strict)" codesign --verify --deep --strict "$app"
  check "Developer ID, hardened runtime, Team ID" signed_with_runtime "$app"
  check "helper signed the same way" signed_with_runtime "$app/Contents/Resources/vocalis-helper"
  check "helper architecture matches app" matching_architecture "$app"
  check "accepted by Gatekeeper" spctl --assess --type execute "$app"
  check "notarization ticket stapled" xcrun stapler validate "$app"
  check "microphone usage string" has_plist_key "$app" NSMicrophoneUsageDescription
  check "audio capture usage string" has_plist_key "$app" NSAudioCaptureUsageDescription
  check "update feed baked in" test -f "$app/Contents/Resources/app-update.yml"
  check "key hook outside the archive" test -f "$app/Contents/Resources/app.asar.unpacked/node_modules/uiohook-napi/build/Release/uiohook_napi.node"
  check "key hook architecture matches app" matching_hook_architecture "$app"
  check "unused key-hook binaries removed" test ! -d "$app/Contents/Resources/app.asar.unpacked/node_modules/uiohook-napi/prebuilds"
done

for dmg in "${dmgs[@]}"; do
  echo "${dmg#"$dir"/}"
  check "notarization ticket stapled" xcrun stapler validate "$dmg"
  check "accepted by Gatekeeper" spctl --assess --type open --context context:primary-signature "$dmg"
done

if [[ $failures -gt 0 ]]; then
  echo "$failures check(s) failed; nothing should be published from this build."
  exit 1
fi
echo "All checks passed."

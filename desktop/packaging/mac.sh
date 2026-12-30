#!/usr/bin/env bash
set -euo pipefail
arch=${1:?Specify arm64 or x64}
version=$(node -p 'require("./package.json").version')
export PULSE_APP="$PWD/release/Pulse-darwin-$arch/Pulse.app"
expected=arm64
if [[ "$arch" == x64 ]]; then expected=x86_64; fi
check_app() {
  test "$(lipo -archs "$1/Contents/MacOS/Pulse")" = "$expected"
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist")" = "$version"
  codesign --verify --deep --strict "$1"
}
# Re-seal the renamed Electron bundle locally. No Developer ID or notarization.
codesign --force --deep --sign - --timestamp=none "$PULSE_APP"
check_app "$PULSE_APP"
mkdir -p release/packages
image="release/packages/Pulse-$version-mac-$arch.dmg"
dmgbuild -s desktop/packaging/mac.py "Pulse $version" "$image"
hdiutil verify "$image"
mount=$(mktemp -d)
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"' EXIT
test "$(readlink "$mount/Applications")" = /Applications
check_app "$mount/Pulse.app"

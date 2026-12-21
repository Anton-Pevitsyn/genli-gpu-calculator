#!/bin/bash
set -euo pipefail

src="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$src/dist}"
bundle="$out/GenLiCalculator.app"
mkdir -p "$bundle/Contents/MacOS"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sdk="$(xcrun --sdk macosx --show-sdk-path)"
for arch in arm64 x86_64; do
  xcrun swiftc -swift-version 5 -O -sdk "$sdk" -target "$arch-apple-macos12.0" \
    -framework AppKit -framework WebKit "$src/GenLiCalculator.swift" -o "$work/$arch"
done
lipo -create "$work/arm64" "$work/x86_64" -output "$bundle/Contents/MacOS/GenLiCalculator"
cp "$src/macos-Info.plist" "$bundle/Contents/Info.plist"
plutil -lint "$bundle/Contents/Info.plist"
lipo -verify_arch arm64 x86_64 "$bundle/Contents/MacOS/GenLiCalculator"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
ditto -c -k --sequesterRsrc --keepParent "$bundle" "$out/GenLiCalculator-macOS.zip"

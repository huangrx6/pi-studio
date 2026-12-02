#!/usr/bin/env bash
# Build an unsigned iOS .ipa of remote/app for SideStore / AltStore sideloading.
# Requires macOS with full Xcode.app and CocoaPods installed.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR="$ROOT_DIR/remote/app"
OUT_DIR="$ROOT_DIR/release"
OUT_IPA="${1:-$OUT_DIR/PiStudio-Remote-unsigned.ipa}"

mkdir -p "$(dirname "$OUT_IPA")"
cd "$APP_DIR"

if ! xcodebuild -version >/dev/null 2>&1; then
  if [[ -d "/Applications/Xcode.app/Contents/Developer" ]]; then
    export DEVELOPER_DIR="/Applications/Xcode.app/Contents/Developer"
  else
    echo "ERROR: Full Xcode.app is required to run xcodebuild (CommandLineTools alone cannot build iOS apps)." >&2
    echo "Install Xcode from the App Store, or build the unsigned .ipa via GitHub Actions (.github/workflows/mobile-release.yml)." >&2
    exit 1
  fi
fi

export NODE_BINARY="${NODE_BINARY:-$(command -v node)}"

echo "==> [1/4] Generating native iOS project (expo prebuild)..."
CI=1 npx expo prebuild --platform ios --clean --no-install

echo "==> [2/4] Installing CocoaPods dependencies..."
(cd ios && pod install)

WORKSPACE="$(ls -d ios/*.xcworkspace | head -n 1)"
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
DERIVED_DATA="$APP_DIR/ios/build-unsigned"

echo "==> [3/4] Building unsigned Release .app (scheme: $SCHEME)..."
rm -rf "$DERIVED_DATA"
xcodebuild \
  -workspace "$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration Release \
  -sdk iphoneos \
  -derivedDataPath "$DERIVED_DATA" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  AD_HOC_CODE_SIGNING_ALLOWED=NO \
  build

APP_BUNDLE="$(find "$DERIVED_DATA/Build/Products/Release-iphoneos" -maxdepth 1 -name "*.app" | head -n 1)"
if [[ -z "$APP_BUNDLE" || ! -d "$APP_BUNDLE" ]]; then
  echo "ERROR: Built .app bundle not found." >&2
  exit 1
fi

echo "==> [4/4] Packaging $OUT_IPA..."
TMP_PKG="$(mktemp -d)"
trap 'rm -rf "$TMP_PKG"' EXIT
mkdir -p "$TMP_PKG/Payload"
cp -R "$APP_BUNDLE" "$TMP_PKG/Payload/"
rm -f "$OUT_IPA"
(cd "$TMP_PKG" && zip -qry "$OUT_IPA" Payload)

echo ""
echo "Done! Unsigned IPA ready for SideStore / AltStore:"
echo "  $OUT_IPA"

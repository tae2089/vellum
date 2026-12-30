#!/usr/bin/env bash
# Builds, signs and (with a notarytool keychain profile) notarizes Vellum.app.
#
#   VELLUM_SIGN_IDENTITY="Developer ID Application: …"  default: the only one installed
#   VELLUM_NOTARY_PROFILE="<profile>"                   omit to skip notarization
#
# Create the profile once. It asks for the password and keeps it in the keychain:
#   xcrun notarytool store-credentials <profile>
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

VERSION="$(node -p 'require("./package.json").version')"
IDENTITY="${VELLUM_SIGN_IDENTITY:-Developer ID Application}"
PROFILE="${VELLUM_NOTARY_PROFILE:-}"
export MACOSX_DEPLOYMENT_TARGET=13.0 CGO_ENABLED=1
export CGO_CFLAGS="-mmacosx-version-min=13.0" CGO_LDFLAGS="-mmacosx-version-min=13.0"

APP=bin/Vellum.app
DMG="bin/Vellum-${VERSION}.dmg"
rm -rf bin
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

pnpm -w sync:rhwp
pnpm --filter "@vellum-sdk/desktop..." build
# Without its engine a format opens to an empty page, so do not ship such a build.
for engine in pdfium.mjs pdfium.wasm vellum_core.mjs vellum_core.wasm rhwp.js rhwp_bg.wasm; do
  if [ ! -s "dist/vellum-assets/wasm/$engine" ]; then
    echo "Missing engine file: $engine. Run 'pnpm build:wasm' first." >&2
    exit 1
  fi
done
for arch in arm64 amd64; do
  GOOS=darwin GOARCH="$arch" go build -tags production -trimpath -ldflags "-s -w" -o "bin/vellum-$arch" .
done
lipo -create -output "$APP/Contents/MacOS/Vellum" bin/vellum-arm64 bin/vellum-amd64
rm bin/vellum-arm64 bin/vellum-amd64

cp macos/Vellum.icns "$APP/Contents/Resources/"
cp macos/Info.plist "$APP/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$APP/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$VERSION" "$APP/Contents/Info.plist"

codesign --force --options runtime --timestamp --sign "$IDENTITY" "$APP"
codesign --verify --strict --verbose=2 "$APP"

# Notarize the app before it goes into the image, so a copied app also carries its ticket.
if [ -n "$PROFILE" ]; then
  ditto -c -k --keepParent "$APP" bin/notarize.zip
  xcrun notarytool submit bin/notarize.zip --keychain-profile "$PROFILE" --wait
  xcrun stapler staple "$APP"
  rm bin/notarize.zip
fi

mkdir bin/image
cp -R "$APP" bin/image/
ln -s /Applications bin/image/Applications
# hdiutil sometimes fails once and works when run again, and the app is already notarized here.
for attempt in 1 2 3; do
  hdiutil create -ov -volname Vellum -srcfolder bin/image -format UDZO "$DMG" && break
  if [ "$attempt" = 3 ]; then exit 1; fi
  sleep 5
done
rm -r bin/image
codesign --force --timestamp --sign "$IDENTITY" "$DMG"

if [ -n "$PROFILE" ]; then
  xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
  xcrun stapler staple "$DMG"
  spctl --assess --type execute --verbose=2 "$APP"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"
else
  echo "Not notarized: other Macs will block this build. Set VELLUM_NOTARY_PROFILE."
fi
echo "Built $DMG"

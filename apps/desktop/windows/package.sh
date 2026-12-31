#!/usr/bin/env bash
# Builds Vellum for Windows on any system. Each file runs by itself, without an
# installer. The files are not signed, so Windows warns on the first start.
#
#   VELLUM_SMOKE=1   also build the copies that windows/smoke.mjs drives
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

VERSION="$(node -p 'require("../../package.json").version')"
WAILS="$(go list -m -f '{{.Version}}' github.com/wailsapp/wails/v3)"
export GOOS=windows CGO_ENABLED=0
OUT=bin/windows
rm -rf "$OUT"
mkdir -p "$OUT"
trap 'rm -f rsrc_windows_*.syso "$OUT"/*.json "$OUT"/*.manifest' EXIT

./build-web.sh
sed "s/@VERSION@/$VERSION/g" windows/info.json > "$OUT/info.json"
sed "s/@VERSION@/$VERSION/g" windows/app.manifest > "$OUT/app.manifest"

for target in amd64:x64 arm64:arm64; do
  arch="${target%:*}" name="${target#*:}"
  # Go adds rsrc_windows_<arch>.syso to the program: icon, version and manifest.
  GOOS= GOARCH= go run "github.com/wailsapp/wails/v3/cmd/wails3@$WAILS" generate syso \
    -arch "$arch" -icon windows/Vellum.ico -info "$OUT/info.json" \
    -manifest "$OUT/app.manifest" -out "rsrc_windows_$arch.syso"
  build() { GOARCH="$arch" go build -trimpath -ldflags "-s -w -H windowsgui" "$@" .; }
  build -tags production -o "$OUT/Vellum-$VERSION-windows-$name.exe"
  if [ -n "${VELLUM_SMOKE:-}" ]; then
    mkdir -p bin/smoke
    build -tags production,smoke -o "bin/smoke/vellum-$name.exe"
    GOARCH="$arch" go test -c -o "bin/smoke/tests-$name.exe" .
  fi
done
echo "Built $(ls "$OUT"/*.exe)"

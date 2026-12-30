#!/usr/bin/env bash
# Puts the signing certificate and notary login in a keychain that lasts for one CI job.
set -euo pipefail

for name in MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD APPLE_ID APPLE_TEAM_ID APPLE_APP_PASSWORD; do
  if [ -z "${!name:-}" ]; then
    echo "Missing repository secret: $name" >&2
    exit 1
  fi
done

KEYCHAIN="$RUNNER_TEMP/vellum.keychain-db"
CERTIFICATE="$RUNNER_TEMP/certificate.p12"
LOCK="$(uuidgen)"
trap 'rm -f "$CERTIFICATE"' EXIT
base64 --decode <<< "$MACOS_CERTIFICATE_P12" > "$CERTIFICATE"

security create-keychain -p "$LOCK" "$KEYCHAIN"
security set-keychain-settings -lut 7200 "$KEYCHAIN"
security unlock-keychain -p "$LOCK" "$KEYCHAIN"
security import "$CERTIFICATE" -k "$KEYCHAIN" -f pkcs12 -P "$MACOS_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$LOCK" "$KEYCHAIN" > /dev/null
security list-keychains -d user -s "$KEYCHAIN" login.keychain-db
xcrun notarytool store-credentials vellum-notary --keychain "$KEYCHAIN" \
  --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD"

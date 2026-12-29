#!/bin/bash
# Build, consistently sign (preserving macOS TCC permissions across rebuilds),
# and install Ruyi.app into /Applications/Ruyi.app.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CERT_NAME="${RUYI_SIGN_IDENTITY:-Ruyi Local Dev}"
KEYCHAIN="$(security default-keychain -d user | tr -d '[:space:]"')"
APP_SRC="$ROOT/dist/mac/Ruyi.app"
APP_DST="/Applications/Ruyi.app"
ENTITLEMENTS="$ROOT/packaging/entitlements.mac.plist"

ensure_local_cert() {
  if security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -Fq "\"$CERT_NAME\""; then
    echo "Using existing code-signing identity: $CERT_NAME"
    return 0
  fi

  if security find-certificate -c "$CERT_NAME" "$KEYCHAIN" >/dev/null 2>&1; then
    echo "Found certificate \"$CERT_NAME\" in $KEYCHAIN (checking trust)…"
    return 0
  fi

  echo "Creating local self-signed code-signing certificate \"$CERT_NAME\" (valid 10 years)…"
  local tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN

  cat >"$tmp/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no

[dn]
CN = $CERT_NAME

[ext]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF

  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$tmp/key.pem" \
    -out "$tmp/cert.pem" \
    -days 3650 \
    -config "$tmp/cert.cnf" >/dev/null 2>&1

  if openssl pkcs12 -export -legacy \
    -inkey "$tmp/key.pem" \
    -in "$tmp/cert.pem" \
    -out "$tmp/cert.p12" \
    -passout pass:ruyi-local >/dev/null 2>&1; then
    true
  else
    openssl pkcs12 -export \
      -inkey "$tmp/key.pem" \
      -in "$tmp/cert.pem" \
      -out "$tmp/cert.p12" \
      -passout pass:ruyi-local >/dev/null 2>&1
  fi

  security import "$tmp/cert.p12" \
    -k "$KEYCHAIN" \
    -P "ruyi-local" \
    -T /usr/bin/codesign \
    -T /usr/bin/security >/dev/null

  echo "Marking \"$CERT_NAME\" trusted for code signing in your login keychain (macOS may prompt once)…"
  security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$tmp/cert.pem"
}

echo "[1/4] Ensuring persistent local signing identity…"
ensure_local_cert

echo "[2/4] Packing Ruyi.app with local Electron…"
cd "$ROOT"
npx electron-builder --dir -c.electronDist=node_modules/electron/dist

echo "[3/4] Signing Ruyi.app with \"$CERT_NAME\" (stable TCC identity)…"
codesign --force --deep --sign "$CERT_NAME" --entitlements "$ENTITLEMENTS" "$APP_SRC"
codesign --verify --deep --strict "$APP_SRC"
echo "Designated requirement:"
codesign -d -r - "$APP_SRC" 2>&1 || true

echo "[4/4] Installing to $APP_DST…"
osascript -e 'tell application "Ruyi" to quit' 2>/dev/null || true
sleep 1
rm -rf "$APP_DST"
ditto "$APP_SRC" "$APP_DST"
open -a "$APP_DST"
echo "Done! Installed and launched $APP_DST."

#!/usr/bin/env bash
# Build a styled macOS DMG from an already-built .app bundle.
# Usage: make-dmg.sh <path/to/App.app> <output.dmg>
set -euo pipefail

APP_PATH="${1:?usage: make-dmg.sh <App.app> <output.dmg>}"
OUT_PATH="${2:?usage: make-dmg.sh <App.app> <output.dmg>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
BG="$ROOT/src-tauri/icons/dmg-background.tiff"
ICON="$ROOT/src-tauri/icons/icon.icns"

APP_PATH="$(cd "$(dirname "$APP_PATH")" && pwd)/$(basename "$APP_PATH")"
OUT_PATH="$(cd "$(dirname "$OUT_PATH")" && pwd)/$(basename "$OUT_PATH")"
APP_NAME="$(basename "$APP_PATH")"

STAGE="$(mktemp -d)"
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

cp -R "$APP_PATH" "$STAGE/"
xattr -cr "$STAGE/$APP_NAME" 2>/dev/null || true

bash "$HERE/dmg/bundle_dmg.sh" \
  --volname "小宠" \
  --volicon "$ICON" \
  --background "$BG" \
  --window-pos 400 120 \
  --window-size 540 408 \
  --icon-size 80 \
  --text-size 12 \
  --icon "$APP_NAME" 140 175 \
  --app-drop-link 400 175 \
  --hide-extension "$APP_NAME" \
  "$OUT_PATH" "$STAGE"

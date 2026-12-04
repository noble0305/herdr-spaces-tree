#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${1:-https://github.com/YOUR_USERNAME/herdr-spaces-tree.git}"
HERDR_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
TMP_DIR=""

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

if [[ -z "$SCRIPT_DIR" || ! -f "$SCRIPT_DIR/layouts/spaces-tree.json" ]]; then
  TMP_DIR="$(mktemp -d)"
  echo "Cloning $REPO_URL..."
  git clone --depth 1 "$REPO_URL" "$TMP_DIR"
  SCRIPT_DIR="$TMP_DIR"
fi

mkdir -p "$HERDR_HOME/layouts" "$HERDR_HOME/mods"
cp "$SCRIPT_DIR/layouts/spaces-tree.json" "$HERDR_HOME/layouts/spaces-tree.json"
rm -rf "$HERDR_HOME/mods/sheet-side-tree"
cp -R "$SCRIPT_DIR/mods/sheet-side-tree" "$HERDR_HOME/mods/sheet-side-tree"

echo "Installed spaces-tree layout and sheet-side-tree mod to $HERDR_HOME"

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$HERDR_HOME/mods/sheet-side-tree"
  herdr-app do layout.switch --name spaces-tree
  echo "Switched Herdr layout to 'spaces-tree'."
else
  echo "Note: 'herdr-app' not found in PATH. Switch layout manually in Herdr."
fi

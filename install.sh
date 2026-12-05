#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${1:-https://github.com/noble0305/herdr-spaces-tree.git}"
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
rm -rf "$HERDR_HOME/mods/my-menu"
cp -R "$SCRIPT_DIR/mods/my-menu" "$HERDR_HOME/mods/my-menu"
rm -rf "$HERDR_HOME/mods/files-plus"
cp -R "$SCRIPT_DIR/mods/files-plus" "$HERDR_HOME/mods/files-plus"
rm -rf "$HERDR_HOME/mods/quota-bar"
cp -R "$SCRIPT_DIR/mods/quota-bar" "$HERDR_HOME/mods/quota-bar"
rm -rf "$HERDR_HOME/mods/sheet-tabs-tree"
cp -R "$SCRIPT_DIR/mods/sheet-tabs-tree" "$HERDR_HOME/mods/sheet-tabs-tree"
rm -rf "$HERDR_HOME/mods/new-menu-plus"
cp -R "$SCRIPT_DIR/mods/new-menu-plus" "$HERDR_HOME/mods/new-menu-plus"
rm -rf "$HERDR_HOME/mods/changes-plus"
cp -R "$SCRIPT_DIR/mods/changes-plus" "$HERDR_HOME/mods/changes-plus"
rm -rf "$HERDR_HOME/mods/sheet-pane-plus"
cp -R "$SCRIPT_DIR/mods/sheet-pane-plus" "$HERDR_HOME/mods/sheet-pane-plus"
rm -rf "$HERDR_HOME/mods/model-switcher"
cp -R "$SCRIPT_DIR/mods/model-switcher" "$HERDR_HOME/mods/model-switcher"

echo "Installed spaces-tree layout, sheet-side-tree, sheet-tabs-tree, sheet-pane-plus, model-switcher, new-menu-plus, my-menu, files-plus, changes-plus and quota-bar mods to $HERDR_HOME"

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$HERDR_HOME/mods/sheet-side-tree"
  herdr-app check "$HERDR_HOME/mods/my-menu"
  herdr-app check "$HERDR_HOME/mods/files-plus"
  herdr-app check "$HERDR_HOME/mods/quota-bar"
  herdr-app check "$HERDR_HOME/mods/sheet-tabs-tree"
  herdr-app check "$HERDR_HOME/mods/new-menu-plus"
  herdr-app check "$HERDR_HOME/mods/changes-plus"
  herdr-app check "$HERDR_HOME/mods/sheet-pane-plus"
  herdr-app check "$HERDR_HOME/mods/model-switcher"
  herdr-app do layout.switch --name spaces-tree
  echo "Switched Herdr layout to 'spaces-tree'."
else
  echo "Note: 'herdr-app' not found in PATH. Switch layout manually in Herdr."
fi

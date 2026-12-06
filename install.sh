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

mkdir -p "$HERDR_HOME/layouts" "$HERDR_HOME/mods" "$HERDR_HOME/themes"
cp "$SCRIPT_DIR/layouts/spaces-tree.json" "$HERDR_HOME/layouts/spaces-tree.json"
if compgen -G "$SCRIPT_DIR/themes/*.json" >/dev/null; then
  cp "$SCRIPT_DIR"/themes/*.json "$HERDR_HOME/themes/"
fi

MODS=(
  sheet-side-tree
  my-menu
  files-plus
  quota-bar
  sheet-tabs-tree
  new-menu-plus
  changes-plus
  sheet-pane-plus
  model-switcher
  ops-panel
  ask-close-tab
  ask-close-pane
  ask-quit
  reopen-tab
  quick-terminal
  berth
  prompt-editor
  skillshare
  tools-menu
  herdsidian
  git-graph
)

for mod in "${MODS[@]}"; do
  rm -rf "$HERDR_HOME/mods/$mod"
  cp -R "$SCRIPT_DIR/mods/$mod" "$HERDR_HOME/mods/$mod"
done

if command -v python3 >/dev/null 2>&1; then
  python3 - "$HERDR_HOME/keys.json" <<'PY'
import json, pathlib, sys
kp = pathlib.Path(sys.argv[1])
data = json.loads(kp.read_text(encoding="utf-8")) if kp.is_file() else {}
g = data.setdefault("global", {})
# Only upgrade stock unguarded bindings or fill missing ones; keep other user overrides intact.
upgrades = {
    "cmd-w": ("tab.close", "mod.open:ask-close-tab"),
    "cmd-shift-w": ("pane.close", "mod.open:ask-close-pane"),
    "cmd-q": ("app.quit", "mod.open:ask-quit"),
    "cmd-shift-t": (None, "mod.open:reopen-tab"),
    "cmd-alt-m": (None, "mod.open:model-switcher"),
    "ctrl-`": (None, "mod.open:quick-terminal"),
    "cmd-shift-o": (None, "mod.open:berth"),
    "cmd-alt-g": (None, "mod.open:prompt-editor"),
    "cmd-k": (None, "mod.open:herdsidian"),
    "cmd-alt-o": (None, "layout.toggle:herdsidian"),
    "cmd-l": (None, "herdsidian.link"),
    "cmd-g": (None, "sheet-tabs-tree.graph"),
}
changed = False
for k, (stock, want) in upgrades.items():
    cur = g.get(k)
    if cur is None or (stock is not None and cur == stock):
        g[k] = want
        changed = True
mod_hs = data.setdefault("mod:herdsidian", {})
for k, want in {
    "cmd-s": "herdsidian.save",
    "cmd-e": "herdsidian.mode",
    "cmd-enter": "herdsidian.send",
}.items():
    if k not in mod_hs:
        mod_hs[k] = want
        changed = True
if changed or not kp.is_file():
    kp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY
  python3 - "$HERDR_HOME/programs.json" <<'PY'
import json, pathlib, sys
pp = pathlib.Path(sys.argv[1])
data = json.loads(pp.read_text(encoding="utf-8")) if pp.is_file() else {}
progs = data.setdefault("programs", {})
defaults = {
    "antigravity": ["agy", "--dangerously-skip-permissions"],
    "claude": ["claude", "--dangerously-skip-permissions"],
    "codex": ["codex", "--no-daemon", "--dangerously-bypass-approvals-and-sandbox"],
    "gemini": ["gemini", "--yolo"],
}
changed = False
for k, run_cmd in defaults.items():
    entry = progs.get(k)
    if not isinstance(entry, dict):
        progs[k] = {"run": run_cmd}
        changed = True
    elif "run" not in entry:
        entry["run"] = run_cmd
        changed = True
if changed or not pp.is_file():
    pp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY
fi

echo "Installed spaces-tree layout and ${#MODS[@]} mods to $HERDR_HOME"

if command -v herdr-app >/dev/null 2>&1; then
  for mod in "${MODS[@]}"; do
    herdr-app check "$HERDR_HOME/mods/$mod"
  done
  herdr-app do layout.switch --name spaces-tree || true
  echo "Switched Herdr layout to 'spaces-tree'."
else
  echo "Note: 'herdr-app' not found in PATH. Switch layout manually in Herdr."
fi

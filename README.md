<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/hero-light.svg" />
  <img alt="herdr-spaces-tree — Turn Herdr into a Multi-Agent Command Center" src="./assets/hero-light.svg" width="100%" />
</picture>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

Running 5–10 coding agents in parallel inside **Herdr** breaks down when `Spaces` and `Agents` live in disconnected panels.  
**`herdr-spaces-tree`** upgrades Herdr with a unified **Space → Agent tree**, **Handoff v2**, **Git Diff → Agent review**, **Files+ right-click actions**, and a live **Antigravity quota & context bar** — installed in one command with zero core modifications and instant rollback.

---

## One-Line Install (Copy & Paste into Your Herdr)

Installs 1 layout + 9 mods cleanly under `~/.config/herdr-app/`, runs `herdr-app check` on every mod, and switches your layout to `spaces-tree` automatically.

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/noble0305/herdr-spaces-tree/main/install.sh | bash
```

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/noble0305/herdr-spaces-tree/main/install.ps1 | iex
```

> **Zero risk · Switch back anytime** — Your default layout stays untouched. Revert in one line whenever you want:
> ```bash
> herdr-app do layout.switch --name main
> ```

---

## Why Switch? (Default vs. `spaces-tree`)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/layout-compare-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/layout-compare-light.svg" />
  <img alt="Default Herdr Layout vs herdr-spaces-tree Layout" src="./assets/layout-compare-light.svg" width="100%" />
</picture>

---

## Key Workflow Upgrades

### 1. Unified Sidebar: Space → Agent Tree & Zero-Clutter Focus
- **Space → Agent / Sub-agent Hierarchy**: Every agent and nested sub-agent sits directly under its parent `Space` (and Git worktree) with tree connectors, program icons, titles, and live badges (`Needs you`, `Working`, `Done`, `Idle`).
- **Needs-You Jump Queue + 1-Line Tail Preview**: The moment any agent or sub-agent blocks for approval, a top jump banner lets you cycle straight to the next waiting session; `blocked` and `done` rows surface a 1-line preview of their latest terminal output.
- **Settle Folding & Auto-Wake**: Right-click idle or finished sessions to `Settle (fold away)` into a collapsible `Settled (N)` drawer in both sidebar and tab bar. Settled agents automatically resurface the instant they hit `blocked` or `done`.
- **Separated Focus Highlight & Per-Space Fold**: Focusing an agent highlights only that row while marking its parent `Space` with a crisp accent bar. Spaces expand by default and persist fold state in `localStorage`.
- **Raycast-Style Unified New-Space Launcher**: Clicking `+` (sidebar header, machine header, or top `+` menu) opens a fast project finder (`new-space.js`) scanning local Git repos & recent folders, with native Finder `pickFolder()`, Space color swatches, direct Terminal/Agent launch (`Auto-approve`), and an optional initial task prompt.

### 2. Structured Cross-Agent Collaboration (`Handoff v2` & `Auto-Approve`)
- **Two-Level Context Handoff (`Hand off ▸`)**: Right-click any agent or sub-agent to `Focus` / `Rename` / `Pin` / `Peek` / `Keep as tab` / `Close`, or open **Hand off ▸** (with optional note & close-source toggle):
  - **Quick Snapshot**: Packages the last 150 lines of terminal output + current Git snapshot.
  - **Deep Summary**: Has the source agent write structured Markdown to `/tmp/herdr-handoffs/` (retaining the latest 20).
- **Flexible Delivery & Smart Queueing**: Deliver to an existing running agent (`hc send`) or spin up an auto-named new tab (`tab.new`). If the source agent is mid-turn, handoff queues automatically with a cancellable progress banner.
- **Shared `Auto-Approve` Default**: Opening `New Terminal` or launching installed agents from a Space or top `+` menu respects a unified `spacesTree.autoApprove` preference shared across Handoff and `files-plus` (`Send to agent`).
- **Quick Model Switcher (`sheet-pane-plus` + `model-switcher`)**: Every agent pane header displays a live model pill with shortcut badge (bound to `"cmd-alt-m": "mod.open:model-switcher"` in `keys.json`), top-4 recents (`1`–`4` quick pick), searchable model lists (`agy models`, `pi --list-models`, Claude presets, Codex `/model`), and automatic queuing while the agent is mid-turn.

### 3. Right Panel Power-Ups (`Changes+` & `Files+`)
- **`changes-plus` (Git Review → Agent Loop)**:
  - Per-file `Stage / Unstage` (`+` / `−`), selective or full `Commit`, and safe `Discard changes…` confirmation.
  - Right-click or header **`Send diff to agent…`** with an optional review note, dispatching diffs straight to a running reviewer agent or a fresh tab.
  - **Multi-Agent Worktree Collision Warnings**: Alerts you when multiple active agents touch the same folder.
- **`files-plus` (Full Right-Click File Actions)**:
  - Right-click any file, folder, or empty area to `Open in browser` (HTML), `Reveal in Finder`, `Open in VS Code`, `Open terminal here`, `New file / folder`, `Rename`, `Copy path / relative path / name`, **`Send to agent`** (opens a new agent tab seeded with that path), or `Move to Trash` with confirmation.
- **Obsidian Vault Knowledge Base (`herdsidian` + Workbench Launcher `tools-menu`)**:
  - Toggle the Obsidian Vault sidebar via **Workbench Toolbox** (`工作台工具箱`) or `⌥⌘O` (`layout.toggle:herdsidian`), and open the `⌘K` palette (`mod.open:herdsidian`) to jump across notes, linked space context (`⌘L` / `@paths`), local 1–2 hop link graphs, and `Send to agent` (`⌘↵`).
  - Also integrates `Snipaste` instant screenshot capture (macOS), `ops-panel`, `skillshare`, `quick-terminal`, `berth`, `prompt-editor`, and `reopen-tab` inside the toolbox.

### 4. Bottom Status Strip: Antigravity Quota, Burn Pace & Context Window
- **5h & Weekly Quota + Burn-Rate ETA (`quota-bar`)**: Polls `agy usage --json` every 5 minutes while active (cached in `localStorage`), displaying remaining 5-hour and weekly quotas, reset countdowns, burn-rate pace, and depletion ETA warnings. Click for a detailed progress-bar popover; right-click to refresh; toggle cleanly in `Settings > Look`.
- **Live Context Window Meter**: Bridges the focused `agy` session's context usage via the official `statusLine` JSON hook (`agy-ctx-bridge.py`).

---

## Built-In Layout Options (`Settings > Look`)

Customize behavior directly inside Herdr without editing JSON:

| Setting | Options | Default | Purpose |
| :--- | :--- | :--- | :--- |
| **Pane gaps** | `Off`, `4`, `8`, `12` | `Off` | Spacing and rounded chrome around split panes |
| **Sidebar button** | `Fold to rail`, `Hide` | `Fold to rail` | Toggle behavior when collapsing the left sidebar |
| **Space marks** | `Color`, `Letter` | `Color` | Visual indicator style for each Space |
| **Helpers** | `Show`, `Folded` | `Show` | Initial visibility of nested sub-agents (preserves manual folds) |
| **Antigravity quota bar** | `On`, `Off` | `On` | Show or hide the bottom `quota-bar` strip |

---

## Architecture (1 Layout + 9 Modular Mods)

Every region of the workspace is an independent mod so you can inspect, fork, or tweak individual pieces:

| Module | Workspace Region | Responsibility |
| :--- | :--- | :--- |
| [`layouts/spaces-tree.json`](./layouts/spaces-tree.json) | Root Layout | Assembles sidebar, tabs, split panes, right panel stack, bottom bar & `Settings > Look` options |
| [`mods/sheet-side-tree`](./mods/sheet-side-tree) | Left Sidebar | Space→Agent tree, Needs-You queue, Settle folding, `new-space.js` launcher & `handoff.js` v2 |
| [`mods/sheet-tabs-tree`](./mods/sheet-tabs-tree) | Top Tab Bar | Tab strip synced with Settled drawer & Auto-approve launches |
| [`mods/sheet-pane-plus`](./mods/sheet-pane-plus) | Pane Header | Live model pill & mid-turn model switch queue processor |
| [`mods/model-switcher`](./mods/model-switcher) | Top Command Popup | Searchable model picker (`1`–`4` recents, `agy models`, `pi --list-models`, Claude, Codex) |
| [`mods/new-menu-plus`](./mods/new-menu-plus) | Top `+` Menu | Quick launcher for Terminal & installed agents with persisted Auto-approve |
| [`mods/my-menu`](./mods/my-menu) | Terminal / Pane Menu | Context menu for copy/paste, split, zoom, right-click passthrough & parking sub-agents |
| [`mods/files-plus`](./mods/files-plus) | Right Panel (Files) | Full file/folder context menu including `Send to agent` & browser/VS Code/Finder triggers |
| [`mods/changes-plus`](./mods/changes-plus) | Right Panel (Changes) | Per-file stage/unstage, commit, `Send diff to agent…`, discard guard & worktree collision warnings |
| [`mods/herdsidian`](./mods/herdsidian) | Right Vault Sidebar & `⌘K` | Obsidian Vault browser/editor, local link graph, `[[wikilinks]]`, space context & `Send to agent` (`@path`) |
| [`mods/quota-bar`](./mods/quota-bar) | Bottom Strip | Antigravity 5h/weekly quota, burn-rate pace ETA & live context-window bridge (`agy-ctx-bridge.py`) |

---

## Local Clone & Manual Install

If you prefer inspecting the files or hacking on the mods locally before installing:

**macOS / Linux**
```bash
git clone https://github.com/noble0305/herdr-spaces-tree.git
cd herdr-spaces-tree
chmod +x install.sh && ./install.sh
```

**Windows (PowerShell)**
```powershell
git clone https://github.com/noble0305/herdr-spaces-tree.git
cd herdr-spaces-tree
.\install.ps1
```

> Re-run `./install.sh` (or `.\install.ps1`) anytime after `git pull` to sync updates into `~/.config/herdr-app/`.

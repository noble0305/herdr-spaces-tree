# herdr-spaces-tree

Custom **Herdr** layout that displays agents (and nested sub-agents) as an expandable tree directly under each `Space` in the left sidebar, replacing the separate bottom `Agents` panel.

## Features

- **Space → Agent Tree**: Agents are nested under their parent `Space` (and worktrees) with tree connectors, program icons, titles, and live status indicators (`Needs you`, `Working`, `Done`, `Idle`).
- **Unified New-Space Launcher**: Clicking `+` (sidebar header, machine header, or top `+` menu) opens a Raycast-style project finder + structured creator (`new-space.js`) that scans local Git repos & recent folders, supports native Finder `pickFolder()`, Space naming & color swatch picker, direct Terminal/Agent launch (with `Auto-approve`), and an optional initial task prompt.
- **Needs-You Queue & Inline Preview**: When any agent or sub-agent is blocked (`Needs you`), a top jump banner appears to cycle directly to the next waiting session, while `blocked`/`done` rows show a compact 1-line tail preview of their latest terminal output.
- **Default Expanded + Per-Space Fold**: Spaces with agents expand by default and can be folded/unfolded individually (state persisted in `localStorage`).
- **Separated Focus Highlight**: Focusing an agent highlights only that agent row, while the parent space shows a subtle accent bar instead of a full selected background.
- **Root Space & `+` New-Tab Auto-Approve**: Right-click any space or click the top `+` button (`sheet-tabs-tree` / `new-menu-plus`) to open `New Terminal` or launch any installed agent directly with `Auto-approve` enabled by default (persisted in `spacesTree.autoApprove`, shared with Handoff and `files-plus` `Send to agent`).
- **Agent / Sub-agent Context Menu & Structured Handoff (`Handoff v2`)**: Right-click any agent or sub-agent to `Focus` / `Rename` / `Pin` / `Peek` / `Keep as tab` / `Close`, or drill into **Hand off ▸** (in-place 2-level menu + optional custom dialog with note & close-source toggle): supports **Quick snapshot** (150-line terminal tail + Git snapshot) and **Deep summary** (source agent writes structured Markdown to `/tmp/herdr-handoffs/`, keeping the latest 20), delivers to either **running agents** (`hc send`) or **new auto-named tabs** (`tab.new`), and automatically queues with a cancellable progress banner if the source agent is currently working.
- **Files Panel Right-Click Menu** (`files-plus` mod): right-click any file / folder / empty area in the right-side Files panel for Open in browser (html), Reveal in Finder, Open in VS Code, Open terminal here, New file / folder, Rename, Copy path / relative path / name, Send to agent (opens a new agent tab with the path as its first message), and Move to Trash (with confirmation).
- **Antigravity Quota & Context Bar** (`quota-bar` mod): displays remaining 5h and weekly Antigravity quotas (with reset countdowns) in the bottom bar using the official `agy usage --json` subcommand (5-minute active-window polling, `localStorage` cache, click for detail popup with progress bars, right-click to refresh, toggleable in Settings > Look), plus live context-window usage for the focused `agy` session via the official `statusLine` JSON bridge (`agy-ctx-bridge.py`).

## Quick Install

### Windows (PowerShell)

```powershell
git clone https://github.com/noble0305/herdr-spaces-tree.git
cd herdr-spaces-tree
.\install.ps1
```

Or one-line install:

```powershell
irm https://raw.githubusercontent.com/noble0305/herdr-spaces-tree/main/install.ps1 | iex
```

### macOS / Linux

```bash
git clone https://github.com/noble0305/herdr-spaces-tree.git
cd herdr-spaces-tree
chmod +x install.sh && ./install.sh
```

Or one-line install:

```bash
curl -fsSL https://raw.githubusercontent.com/noble0305/herdr-spaces-tree/main/install.sh | bash
```

## Switch Back to Default Layout

```bash
herdr-app do layout.switch --name main
```

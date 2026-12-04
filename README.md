# herdr-spaces-tree

Custom **Herdr** layout that displays agents (and nested sub-agents) as an expandable tree directly under each `Space` in the left sidebar, replacing the separate bottom `Agents` panel.

## Features

- **Space → Agent Tree**: Agents are nested under their parent `Space` (and worktrees) with tree connectors, program icons, titles, and live status indicators (`Needs you`, `Working`, `Done`, `Idle`).
- **Default Expanded + Per-Space Fold**: Spaces with agents expand by default and can be folded/unfolded individually (state persisted in `localStorage`).
- **Separated Focus Highlight**: Focusing an agent highlights only that agent row, while the parent space shows a subtle accent bar instead of a full selected background.
- **Root Space Context Menu**: Right-click any space to open `New Terminal` or launch any installed agent directly as a new tab in that space.
- **Agent / Sub-agent Context Menu & Handoff**: Right-click any agent or sub-agent to `Focus` / `Rename` / `Pin` / `Peek` / `Keep as tab` / `Close`, or **Hand off** its recent terminal context (`hc read --lines 120`) and working directory directly to another installed agent via `tab.new`.

## Quick Install

> Replace `YOUR_USERNAME` with your GitHub username after pushing this repository.

### Windows (PowerShell)

```powershell
git clone https://github.com/YOUR_USERNAME/herdr-spaces-tree.git
cd herdr-spaces-tree
.\install.ps1
```

Or one-line install:

```powershell
irm https://raw.githubusercontent.com/YOUR_USERNAME/herdr-spaces-tree/main/install.ps1 | iex
```

### macOS / Linux

```bash
git clone https://github.com/YOUR_USERNAME/herdr-spaces-tree.git
cd herdr-spaces-tree
chmod +x install.sh && ./install.sh
```

Or one-line install:

```bash
curl -fsSL https://raw.githubusercontent.com/YOUR_USERNAME/herdr-spaces-tree/main/install.sh | bash
```

## Switch Back to Default Layout

```bash
herdr-app do layout.switch --name main
```

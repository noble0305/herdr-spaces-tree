<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/hero-light.svg" />
  <img alt="herdr-spaces-tree — 把 Herdr 升级为多 Agent 指挥中心" src="./assets/hero-light.svg" width="100%" />
</picture>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

当你在 **Herdr** 里同时跑 5～10 个 Coding Agent 时，原本分离的 `Spaces` 和 `Agents` 面板很快就会让人失去全局掌控感。  
**`herdr-spaces-tree`** 为 Herdr 提供一套即装即用的定制布局：整合 **Space → Agent 树状侧边栏**、**Handoff v2 跨 Agent 交接**、**Git Diff → Agent 审查闭环**、**Files+ 右键增强菜单** 以及底部 **Antigravity 配额与上下文状态条**——一条命令安装，不修改 Herdr 核心源码，随时一行回退。

---

## 一行命令安装（直接复制到你的 Herdr）

安装脚本会将 1 套 Layout 与 9 个 Mod 干净部署到 `~/.config/herdr-app/`，逐一执行 `herdr-app check` 校验，并自动切换为 `spaces-tree` 布局。

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/noble0305/herdr-spaces-tree/main/install.sh | bash
```

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/noble0305/herdr-spaces-tree/main/install.ps1 | iex
```

> **零风险 · 随时一键切回原布局** — 不会覆盖你的默认配置，随时可切回 `main`：
> ```bash
> herdr-app do layout.switch --name main
> ```

---

## 布局对比（默认布局 vs `spaces-tree`）

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/layout-compare-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/layout-compare-light.svg" />
  <img alt="默认 Herdr 布局与 herdr-spaces-tree 布局对比" src="./assets/layout-compare-light.svg" width="100%" />
</picture>

---

## 核心工作流升级亮点

### 1. 统一侧边栏：Space → Agent 树与零干扰聚焦
- **Space → Agent / Sub-agent 树形层级**：每个 Agent 与嵌套子 Agent 直接挂在所属 `Space`（及 Git worktree）下方，带树形连接线、程序图标、标题与实时状态徽标（`Needs you`、`Working`、`Done`、`Idle`）。
- **Needs-You 阻塞跳转队列 + 单行终端预览**：任意 Agent 或子 Agent 等待人工确认时，顶部弹出跳转条直接切到下一个阻塞会话；`blocked` 与 `done` 行内展示最新 1 行终端输出预览。
- **Settle 折叠与自动唤醒**：右键空闲或已完成的会话点击 `Settle (fold away)`，可收进侧边栏和顶部标签栏的 `Settled (N)` 折叠抽屉；一旦被折叠的 Agent 触发 `blocked` 或 `done` 会自动弹出提醒。
- **聚焦高亮分离 + Space 独立折叠**：选中某个 Agent 时仅高亮该行本身，父级 `Space` 只保留左侧细指示条；有运行中 Agent 的 Space 默认展开，手动折叠状态持久化保存在 `localStorage`。
- **Raycast 风格统一新建 Space 启动器**：点击 `+`（侧边栏顶部、机器标题栏或顶部 `+` 菜单）打开快速项目搜索器（`new-space.js`），自动扫描本地 Git 仓库与近期目录，支持原生 Finder `pickFolder()`、Space 名称与配色选择、直接启动终端/Agent（默认 `Auto-approve`）以及预设首条任务提示词。

### 2. 结构化跨 Agent 协作（`Handoff v2` 与共享 `Auto-Approve`）
- **两级右键交接菜单（`Hand off ▸`）**：右键任意 Agent 或子 Agent 可执行 `Focus` / `Rename` / `Pin` / `Peek` / `Keep as tab` / `Close`，或展开 **Hand off ▸**（支持补充交接备注与完成后自动关闭源会话）：
  - **Quick Snapshot**：提取最近 150 行终端输出 + 当前 Git 状态快照。
  - **Deep Summary**：让源 Agent 将结构化交接文档写入 `/tmp/herdr-handoffs/`（自动保留最近 20 份）。
- **灵活投递与忙时自动排队**：可选择投递给正在运行的目标 Agent（`hc send`），或自动新建带命名标签的会话（`tab.new`）。若源 Agent 仍在执行当前轮次，Handoff 会自动排队并显示可取消的进度条。
- **全局共享 `Auto-Approve` 默认开关**：从 Space 右键或顶部 `+` 菜单打开 `New Terminal` / 启动已安装的 Agent 时，统一读取 `spacesTree.autoApprove`（与 Handoff、`files-plus` 的 `Send to agent` 共用）。
- **快捷模型切换（`sheet-pane-plus` + `model-switcher`）**：每个 Agent 窗格顶部都会显示实时模型胶囊及快捷键角标（在 `keys.json` 绑定 `"cmd-alt-m": "mod.open:model-switcher"`），支持最近 4 个常用模型（`1`–`4` 快捷键直选）、可搜索模型列表（`agy models`、`pi --list-models`、Claude 预设、Codex `/model`），并在 Agent 生成中途自动排队切换。

### 3. 右侧面板增强（`Changes+` 与 `Files+`）
- **`changes-plus`（Git 审查 → Agent 闭环）**：
  - 支持单文件 `Stage / Unstage`（`+` / `−`）、部分或全量 `Commit`，以及带二次确认的 `Discard changes…`。
  - 支持右键或面板顶栏 **`Send diff to agent…`**（可附带 Review 说明，直接发给运行中的审查 Agent 或新开标签）。
  - **同目录多 Agent Worktree 冲突预警**：当多个活跃 Agent 指向同一个本地目录时主动提示防踩踏。
- **`files-plus`（文件面板完整右键操作）**：
  - 右键文件、目录或空白区可执行：`Open in browser`（HTML）、`Reveal in Finder`、`Open in VS Code`、`Open terminal here`、`New file / folder`、`Rename`、`Copy path / relative path / name`、**`Send to agent`**（携带该文件路径新开 Agent 标签）以及带确认的 `Move to Trash`。
- **Obsidian 知识库联动（`herdsidian` + 工作台工具箱 `tools-menu`）**：
  - 通过左下角「工作台工具箱」或快捷键 `⌥⌘O`（`layout.toggle:herdsidian`）随时展开/收起右侧 Obsidian Vault 知识库面板，支持 `⌘K` 全局检索、`[[Wikilinks]]` 局部图谱、笔记阅读编辑（`⌘E` / `⌘S`）、`⌘L` 按 Space 关联笔记及一键发送 `@path` 给聚焦 Agent（`⌘↵`）。
  - 工具箱内一并集成一键触发本地 `Snipaste` 截图（macOS）、`ops-panel`、`skillshare`、`quick-terminal`、`berth`、`prompt-editor` 与 `reopen-tab`。

### 4. 底部状态栏：Antigravity 配额、消耗速率与上下文窗口
- **5 小时 / 周配额 + 消耗速率预警（`quota-bar`）**：通过官方 `agy usage --json` 子命令轮询（活跃窗口每 5 分钟刷新并缓存于 `localStorage`），展示 5 小时与每周剩余配额、重置倒计时、当前消耗速率及预计耗尽时间；点击弹出详细进度条，右键手动刷新，可在 `Settings > Look` 一键开关。
- **实时 Context Window 占用**：通过官方 `statusLine` JSON 桥接脚本（`agy-ctx-bridge.py`）实时显示当前聚焦 `agy` 会话的上下文窗口占用率。

---

## 内置布局开关（`Settings > Look`）

无需手改配置文件，直接在 Herdr 设置中切换：

| 设置项 | 可选项 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| **Pane gaps** | `Off`, `4`, `8`, `12` | `Off` | 分屏窗格之间的间距与圆角风格 |
| **Sidebar button** | `Fold to rail`, `Hide` | `Fold to rail` | 点击收起左侧边栏时的表现 |
| **Space marks** | `Color`, `Letter` | `Color` | Space 左侧标记样式 |
| **Helpers** | `Show`, `Folded` | `Show` | 嵌套子 Agent 的初始展开状态（保留手动折叠记录） |
| **Antigravity quota bar** | `On`, `Off` | `On` | 显示或隐藏底部 `quota-bar` 状态栏 |

---

## 模块架构（1 套 Layout + 9 个独立 Mod）

工作台每个区域均已模块化拆分，方便按需查看、Fork 或单独微调：

| 模块 | 对应区域 | 核心职责 |
| :--- | :--- | :--- |
| [`layouts/spaces-tree.json`](./layouts/spaces-tree.json) | 根布局 | 编排侧边栏、标签栏、分屏面板、右侧堆叠面板、底栏及 `Settings > Look` 选项 |
| [`mods/sheet-side-tree`](./mods/sheet-side-tree) | 左侧边栏 | Space→Agent 树、Needs-You 队列、Settle 折叠、`new-space.js` 启动器与 `handoff.js` v2 |
| [`mods/sheet-tabs-tree`](./mods/sheet-tabs-tree) | 顶部标签栏 | 与 Settled 抽屉及 Auto-approve 启动状态同步的标签栏 |
| [`mods/sheet-pane-plus`](./mods/sheet-pane-plus) | 窗格顶栏 | 实时模型胶囊显示及生成中途切模型自动排队处理 |
| [`mods/model-switcher`](./mods/model-switcher) | 顶部命令弹窗 | 可搜索模型选择器（`1`–`4` 最近使用、`agy models`、`pi --list-models`、Claude、Codex） |
| [`mods/new-menu-plus`](./mods/new-menu-plus) | 顶部 `+` 菜单 | 终端与各已安装 Agent 快速启动器（记忆 Auto-approve 偏好） |
| [`mods/my-menu`](./mods/my-menu) | 终端 / 窗格右键 | 复制粘贴、分屏、缩放、右键事件透传与子 Agent 收回父会话 |
| [`mods/files-plus`](./mods/files-plus) | 右侧 Files 面板 | 完整文件右键菜单，含 `Send to agent` 及浏览器 / VS Code / Finder 联动 |
| [`mods/changes-plus`](./mods/changes-plus) | 右侧 Changes 面板 | 单文件暂存/取消暂存、提交、`Send diff to agent…`、丢弃确认与 Worktree 冲突提醒 |
| [`mods/herdsidian`](./mods/herdsidian) | 右侧知识库与 `⌘K` | Obsidian Vault 浏览/编辑、双向链接图谱、`[[wikilinks]]`、按 Space 关联与 `@path` 发给 Agent |
| [`mods/quota-bar`](./mods/quota-bar) | 底部状态栏 | Antigravity 5h/周配额、消耗速率预警与实时上下文占用桥接（`agy-ctx-bridge.py`） |

---

## 本地克隆与手动安装

如果你想先查看源码或本地魔改后再安装：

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

> 后续每次 `git pull` 拉取更新后，重新执行一次 `./install.sh`（或 `.\install.ps1`）即可同步覆盖 `~/.config/herdr-app/`。

// tools-menu: clickable workbench launcher showing Chinese names, concise hints,
// and live shortcut badges from keys.json so nothing relies on memorizing keys.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, keys, layout, notify, panes, props, run, shared, spaces, theme, window } from "herdr";

const SNIPASTE_CMD = [
  'BIN="/Applications/Snipaste.app/Contents/MacOS/Snipaste"',
  '[ -x "$BIN" ] || BIN="$HOME/Applications/Snipaste.app/Contents/MacOS/Snipaste"',
  '[ -x "$BIN" ] || exit 127',
  '(if ! pgrep -xq Snipaste; then open -g -a Snipaste; sleep 0.6; else sleep 0.12; fi; "$BIN" snip) >/dev/null 2>&1 </dev/null &',
].join("; ");

function triggerSnipaste() {
  if (checking()) return;
  exec("sh", ["-c", SNIPASTE_CMD]).then(r => {
    if (r && r.code === 127) {
      notify({ title: "未找到 Snipaste", body: "请确认已安装 /Applications/Snipaste.app", level: "warning" });
    }
  }).catch(() => {});
}

function formatShortcut(rawKeys, mac) {
  if (!rawKeys) return "";
  const stroke = String(rawKeys).split(/\s+/)[0];
  if (!stroke) return "";
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([["escape", "Esc"], ["`", " `"]]);
  const parts = stroke.split("-");
  const held = new Set();
  let key;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const lower = part.toLowerCase();
    const mod = modifier.get(lower);
    if (mod) held.add(mod);
    else if (i === parts.length - 1) {
      if (/^[A-Z]$/.test(part)) held.add("shift");
      key = lower;
    }
  }
  if (!key) return stroke;
  const label = keyLabels.get(key) ?? key.toUpperCase();
  return [...Object.keys(labels).filter(m => held.has(m)).map(m => labels[m]), label].join(mac ? "" : "+");
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const r = findNode(child, id);
    if (r) return r;
  }
  return null;
}

export default class ToolsMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  close() {
    closeOverlay(props().overlay);
  }

  items() {
    const allKeys = keys();
    const mac = window()?.platform === "macos";
    const keyFor = (action) => formatShortcut(allKeys.find(k => k.action === action)?.keys, mac);
    const closedCount = (shared("closedTabs.ledger") ?? []).length;
    const ssNode = findNode(layout(), "skillshare-panel");
    const hsNode = findNode(layout(), "herdsidian");
    const panel = findNode(layout(), "panel");
    const body = findNode(layout(), "panel-body");
    const activePanel = panel && !panel.hidden ? body?.active : null;
    const hasAgentPane = panes().some(p => p.focused && p.program?.agent && p.terminal);
    const hasSpaces = spaces().length > 0;

    return [
      { section: "快捷弹窗工具" },
      ...(mac ? [{
        id: "snipaste",
        label: "Snipaste 截图",
        desc: "立即触发本地 Snipaste 选区截图",
        icon: "mods/tools-menu/snip.svg",
        shortcut: "",
        beforeClose: () => triggerSnipaste(),
      }] : []),
      {
        id: "quick-terminal",
        label: "临时悬浮终端",
        desc: "居中持久 Shell，不打乱当前分屏",
        icon: "mods/workspace-chrome/terminal.svg",
        shortcut: keyFor("mod.open:quick-terminal"),
        run: () => run("mod.open", { name: "quick-terminal" }),
      },
      {
        id: "prompt-editor",
        label: "多行 Prompt 编辑器",
        desc: "写长指令、保留草稿、Enter 发送",
        icon: "mods/workspace-chrome/square-pen.svg",
        shortcut: keyFor("mod.open:prompt-editor"),
        run: () => run("mod.open", { name: "prompt-editor" }),
      },
      {
        id: "berth",
        label: "本地端口面板 (Berth)",
        desc: "查看服务/Docker 端口与 HTTP 状态",
        icon: "mods/workspace-chrome/server.svg",
        shortcut: keyFor("mod.open:berth"),
        run: () => run("mod.open", { name: "berth" }),
      },
      ...(hsNode ? [{
        id: "herdsidian-palette",
        label: "Herdsidian 知识搜索",
        desc: "检索 Obsidian 笔记、Agent 上下文与外观",
        icon: "mods/workspace-chrome/search.svg",
        shortcut: keyFor("mod.open:herdsidian"),
        run: () => run("mod.open", { name: "herdsidian" }),
      }] : []),
      {
        id: "herdr-customize",
        label: "工作台定制中心",
        desc: "主题配色 / 快捷键 / Mod 管理",
        icon: "mods/workspace-chrome/settings.svg",
        shortcut: keyFor("mod.open:herdr-customize"),
        run: () => run("mod.open", { name: "herdr-customize" }),
      },
      { section: "会话与右侧面板" },
      {
        id: "model-switcher",
        label: "切换当前 Agent 模型",
        desc: hasAgentPane ? "切换或排队切换模型" : "请先聚焦一个 Agent 终端",
        icon: "mods/workspace-chrome/clock.svg",
        shortcut: keyFor("mod.open:model-switcher"),
        run: () => run("mod.open", { name: "model-switcher" }),
      },
      {
        id: "reopen-tab",
        label: closedCount > 0 ? `撤回关闭标签页 (${closedCount})` : "撤回关闭标签页",
        desc: "还原刚关掉的 Tab 并续接会话",
        icon: "mods/workspace-chrome/archive.svg",
        shortcut: keyFor("mod.open:reopen-tab"),
        run: () => run("mod.open", { name: "reopen-tab" }),
      },
      ...(hsNode ? [
        {
          id: "panel-herdsidian",
          label: hsNode.hidden ? "打开 Obsidian 笔记 (Herdsidian)" : "收起 Obsidian 笔记 (Herdsidian)",
          desc: "Vault 笔记 / 本地双向图谱 / @路径发给 Agent",
          imgIcon: "mods/herdsidian/herdsidian.svg",
          shortcut: keyFor("layout.toggle:herdsidian"),
          active: !hsNode.hidden,
          run: () => run("layout.toggle", { id: "herdsidian" }),
        },
      ] : []),
      ...(hasSpaces ? [
        {
          id: "panel-graph",
          label: activePanel === "graph" ? "收起 Git 分支图 (Git Graph)" : "打开 Git 分支图 (Git Graph)",
          desc: "彩色分支泳道 / WIP 行 / 双击切分支 / 右键 reset",
          icon: "mods/git-graph/icons/graph.svg",
          shortcut: keyFor("sheet-tabs-tree.graph"),
          active: activePanel === "graph",
          run: () => {
            if (activePanel === "graph") run("layout.hide", { id: "panel" });
            else {
              run("layout.select", { stack: "panel-body", child: "graph" });
              run("layout.show", { id: "panel" });
            }
          },
        },
        {
          id: "panel-ops",
          label: activePanel === "ops" ? "收起 Ops 任务面板" : "打开 Ops 任务面板",
          desc: "agent-ops / second-brain / 仓库待办",
          icon: "mods/workspace-chrome/layers.svg",
          shortcut: "",
          active: activePanel === "ops",
          run: () => {
            if (activePanel === "ops") run("layout.hide", { id: "panel" });
            else {
              run("layout.select", { stack: "panel-body", child: "ops" });
              run("layout.show", { id: "panel" });
            }
          },
        },
      ] : []),
      ...(ssNode ? [
        {
          id: "panel-skills",
          label: ssNode.hidden ? "打开 Skills / MCP 面板" : "收起 Skills / MCP 面板",
          desc: "skillshare 跨工具同步与审计",
          imgIcon: "mods/skillshare/mark.svg",
          shortcut: "",
          active: !ssNode.hidden,
          run: () => run("layout.toggle", { id: "skillshare-panel" }),
        },
      ] : []),
    ];
  }

  activate(entry) {
    if (!entry || entry.section || checking()) return;
    if (entry.beforeClose) entry.beforeClose();
    this.close();
    if (entry.run) entry.run();
  }

  render(cx) {
    const t = theme();
    const all = this.items();
    const clickables = all.filter(x => !x.section);
    if (this.at >= clickables.length) this.at = 0;

    return v_flex()
      .id("tools-menu-popup")
      .track_focus(this.focus)
      .size_full()
      .min_h(0)
      .p(6)
      .bg(t.popover)
      .text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.close();
          cx.stop_propagation();
          return;
        }
        if (e.key === "down") {
          this.at = (this.at + 1) % clickables.length;
        } else if (e.key === "up") {
          this.at = (this.at + clickables.length - 1) % clickables.length;
        } else if (e.key === "enter") {
          this.activate(clickables[this.at]);
          cx.stop_propagation();
          return;
        } else {
          return;
        }
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().px(8).pt(4).pb(6).items_center().justify_between()
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child("工作台工具箱"))
        .child(div().text_size(10.5).text_color(t.dim).child("点击或 ↑↓ Enter")))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .children(all.map((it) => {
          if (it.section) {
            return div().px(8).pt(6).pb(2).text_size(10.5).font_medium().text_color(t.dim).child(it.section);
          }
          const idx = clickables.indexOf(it);
          const focusedRow = idx === this.at;
          return h_flex()
            .id(`tm-${it.id}`)
            .px(8)
            .py(6)
            .gap(9)
            .rounded(7)
            .items_center()
            .cursor_pointer()
            .when(focusedRow, el => el.bg(t.selected))
            .when(!focusedRow && it.active, el => el.bg(t.raised))
            .hover(s => s.bg(t.hover))
            .on_click(() => this.activate(it))
            .child(it.imgIcon
              ? image(it.imgIcon).size(15).flex_none()
              : svg(it.icon).size(15).flex_none().text_color(it.active ? t.accent : t.muted))
            .child(v_flex().flex_1().min_w(0).gap(1)
              .child(div().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(it.label))
              .child(div().truncate().text_size(10.5).text_color(t.dim).child(it.desc)))
            .when(Boolean(it.shortcut), el => el.child(div().px(6).py(2).rounded(5).flex_none()
              .bg(t.raised).border_1().border_color(t.border)
              .text_size(10.5).text_color(t.muted).child(it.shortcut)));
        })));
  }
}

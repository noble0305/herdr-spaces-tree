import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { closeOverlay, exec, keys, knownAgents, machines, openOverlay, panes, props, run, setShared, shared, spaces, window } from "herdr";
import { coreMachines, DEFAULT_COLOR, PALETTE, markFill, place } from "./spaces.js";
import { buildResumeArgv, defaultRunForTool, isAutoApproveEnabled, setAutoApproveEnabled, withAutoApprove } from "./utils.js";

const KNOWN_AGENTS = "new-menu.agents";
const HANDOFF_TEMPLATES = [
  { id: "default", label: "Summarize & continue", prompt: "请先用 5 行以内概括下方会话的目标、已完成与未完成事项，然后直接继续未完成任务：" },
  { id: "review", label: "Code review", prompt: "请对下方会话涉及的改动进行代码审查（Code Review），指出潜在 Bug、边界问题与改进建议：" },
  { id: "continue", label: "Continue coding", prompt: "请基于下方会话上下文直接继续编码实现未完成部分，并验证相关测试通过：" },
  { id: "test", label: "Write tests", prompt: "请针对下方会话上下文中的改动补充单元测试或集成测试并运行验证：" },
];

export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export function icon(name, size) {
  return svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

export class SidebarMenu {
  constructor(options, cx) {
    this.options = options;
    this.at = 0;
    this.colors = false;
    this.focus = cx.focus_handle();
    if (options.menu === "rename") {
      this.renameText = options.title ?? "";
      this.renameInput = InputState.new({ value: this.renameText, placeholder: "Agent / Tab name" });
      if (this.renameText) this.renameInput.set_selected_range({ start: 0, end: this.renameText.length });
      this.renameInput.on("change", (_e, cx) => { this.renameText = this.renameInput.value(); cx.notify(); });
      this.renameInput.on("submit", () => this.submitRename());
      this.renameInput.focus();
      cx.timer.after(100, () => this.renameInput.focus());
      return;
    }
    this.focus.focus();
    this.scroll = ScrollHandle.new();
    const savedTpl = localStorage.getItem("handoff.template") ?? "default";
    this.templateIdx = Math.max(0, HANDOFF_TEMPLATES.findIndex(t => t.id === savedTpl));
    this.autoApprove = isAutoApproveEnabled();
    if (options.menu === "history") return;
    if (options.menu !== "space" && options.menu !== "agent") {
      cx.spawn(async cx => {
        try { this.coreMachines = await coreMachines(); cx.notify(); } catch {}
      });
      return;
    }
    const space = spaces().find(s => s.id === options.space);
    const machine = space?.machine ?? "";
    this.agents = shared(KNOWN_AGENTS)?.[machine] ?? [];
    cx.spawn(async cx => {
      try {
        const list = await knownAgents({ on: space?.machine });
        this.agents = list;
        setShared(KNOWN_AGENTS, { ...(shared(KNOWN_AGENTS) ?? {}), [machine]: list });
        cx.notify();
      } catch {}
    });
    if (options.menu !== "space") return;
    const cwd = space && place(space, panes());
    if (!cwd) return;
    cx.spawn(async cx => {
      try {
        const on = space.machine;
        const [top, common] = await Promise.all([
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
        ]);
        if (top.code === 0 && common.code === 0) {
          this.git = common.stdout.replace(/\n$/, "") === `${top.stdout.replace(/\n$/, "")}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  machines() {
    const close = () => closeOverlay(props().overlay);
    const active = spaces().find(s => s.active)?.machine ?? null;
    const next = machinesFromSpaces();
    const names = new Set([...machines(), ...(this.coreMachines ?? [])].map(m => m.name).filter(Boolean));
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }
    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,
        action: () => {
          close();
          if (space) run("space.select", { id: space.id });
          else run("space.new", { machine: name ?? "" });
        },
      })),
      { label: "Add machine", icon: "plus", action: () => { close(); run("mod.open", { name: "machine-add" }); } },
      { label: "Manage machines", icon: "settings", action: () => { close(); run("app.settings", { section: "machines" }); } },
    ];
  }

  spaceItems(t) {
    const { space: id } = this.options;
    const command = (label, icon, name) => ({ label, icon, hint: formatShortcut(keys().find(b => b.section === "global"
      && (b.action === name || b.action === `${name}:${id}`))?.keys, window()?.platform === "macos"), action: () => {
      closeOverlay(props().overlay);
      run(name, { id });
    } });
    const worktree = (label, action) => ({ label, icon: "git-branch", action: () => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "worktree", kind: "dialog",
        ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: { space: id, action } });
    } });
    const newTab = (label, iconEl, argv, extra = {}) => ({
      label,
      iconEl,
      ...extra,
      action: () => {
        closeOverlay(props().overlay);
        run("tab.new", argv ? { space: id, argv } : { space: id });
      },
    });
    const installedAgents = (this.agents ?? []).filter(a => a.installed);
    const agentItems = installedAgents.map(a => newTab(
      a.name,
      a.icon
        ? (a.tint ? svg(a.icon).size(14).flex_none().text_color(t.muted) : image(a.icon).size(14).flex_none())
        : icon("terminal", 14).text_color(t.muted),
      withAutoApprove(a.run, a.key, this.autoApprove),
    ));
    return [
      command("Rename", "square-pen", "space.rename"),
      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),
      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),
      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },
      newTab("New Terminal", svg("icons/shell.svg").size(14).flex_none().text_color(t.muted), null, {
        hint: formatShortcut(keys().find(b => b.section === "global" && b.action === "tab.new")?.keys, window()?.platform === "macos"),
        separated: true,
      }),
      {
        label: "Auto-approve",
        icon: "settings",
        hint: this.autoApprove ? "ON" : "OFF",
        checked: this.autoApprove,
        action: () => {
          this.autoApprove = !this.autoApprove;
          setAutoApproveEnabled(this.autoApprove);
        },
      },
      ...agentItems,
      { ...command("Close", "x", "space.close"), separated: true },
    ];
  }

  chooseColor(token) {
    const id = this.options.space;
    if (spaces().some(s => s.id === id)) setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    closeOverlay(props().overlay);
  }

  submitRename() {
    const { address, pane, tab } = this.options;
    const name = this.renameText.trim();
    closeOverlay(props().overlay);
    if (pane) run("pane.rename", { pane, name });
    if (tab) {
      const tabPanes = panes().filter(p => p.tab === tab);
      if (tabPanes.length <= 1) run("tab.rename", { id: tab, name });
    }
    if (name && (address || pane || tab)) {
      setShared("sheet-side-tree.syncRename", { id: Date.now(), address, pane, tab, name });
    }
  }

  agentItems(t) {
    const { address, pane, tab, title, pinned, hasPane, isSub } = this.options;
    const close = () => closeOverlay(props().overlay);
    const items = [];
    if (hasPane && pane) {
      items.push({ label: "Focus", icon: "terminal", action: () => { close(); run("pane.focus", { pane }); } });
      items.push({ label: "Rename", icon: "square-pen", action: () => {
        close();
        openOverlay({
          mod: "sheet-side-tree",
          kind: "dialog",
          width: 380,
          height: 195,
          props: { menu: "rename", address, pane, tab, title },
        });
      } });
      if (!isSub) {
        items.push({ label: pinned ? "Unpin" : "Pin to top", icon: pinned ? "pin-off" : "pin", action: () => {
          close();
          run("terminal.pin", { terminal: address, pinned: !pinned });
        } });
      }
    } else {
      items.push({ label: "Peek", icon: "terminal", action: () => { close(); run("terminal.peek", { terminal: address }); } });
      items.push({ label: "Keep as tab", icon: "plus", action: () => { close(); run("terminal.keep", { terminal: address, place: "tab" }); } });
    }

    const tpl = HANDOFF_TEMPLATES[this.templateIdx ?? 0] ?? HANDOFF_TEMPLATES[0];
    items.push({
      label: `Mode: ${tpl.label}`,
      icon: "settings",
      hint: "Cycle",
      separated: true,
      action: () => {
        this.templateIdx = ((this.templateIdx ?? 0) + 1) % HANDOFF_TEMPLATES.length;
        localStorage.setItem("handoff.template", HANDOFF_TEMPLATES[this.templateIdx].id);
      },
    });
    items.push({
      label: "Auto-approve",
      icon: "settings",
      hint: this.autoApprove ? "ON" : "OFF",
      checked: this.autoApprove,
      action: () => {
        this.autoApprove = !this.autoApprove;
        setAutoApproveEnabled(this.autoApprove);
      },
    });

    const installedAgents = (this.agents ?? []).filter(a => a.installed);
    installedAgents.forEach(a => {
      items.push({
        label: `Hand off to ${a.name}`,
        iconEl: a.icon
          ? (a.tint ? svg(a.icon).size(14).flex_none().text_color(t.muted) : image(a.icon).size(14).flex_none())
          : icon("terminal", 14).text_color(t.muted),
        action: () => {
          const opts = { ...this.options };
          setShared("sheet-side-tree.handoff", {
            id: `${Date.now()}-${Math.random()}`,
            space: opts.space,
            address: opts.address,
            pane: opts.pane,
            title: opts.title,
            program: opts.program,
            templatePrompt: tpl.prompt,
            argv: withAutoApprove(a.run, a.key, this.autoApprove),
          });
          close();
        },
      });
    });

    items.push({
      label: "Copy summary",
      icon: "copy",
      separated: true,
      action: () => {
        const opts = { ...this.options };
        setShared("sheet-side-tree.export", {
          id: `${Date.now()}-${Math.random()}`,
          mode: "clipboard",
          space: opts.space,
          address: opts.address,
          pane: opts.pane,
          title: opts.title,
          program: opts.program,
        });
        close();
      },
    });
    items.push({
      label: "Save as Markdown",
      icon: "file-text",
      action: () => {
        const opts = { ...this.options };
        setShared("sheet-side-tree.export", {
          id: `${Date.now()}-${Math.random()}`,
          mode: "markdown",
          space: opts.space,
          address: opts.address,
          pane: opts.pane,
          title: opts.title,
          program: opts.program,
        });
        close();
      },
    });

    items.push({
      label: hasPane && pane ? "Close" : "Stop",
      icon: "x",
      separated: true,
      action: () => {
        close();
        if (hasPane && pane) run("pane.close", { pane });
        else run("terminal.kill", { terminal: address });
      },
    });
    return items;
  }

  renderRename(t) {
    const btn = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("agent-rename-dialog").track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Rename agent"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child("Name (empty restores default)"))
      .child(Input.new(this.renameInput).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(h_flex().pt(18).gap(8).justify_end()
        .child(btn("ar-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(btn("ar-save", "Save", true, () => this.submitRename())));
  }

  historyItems() {
    const { space: spaceId, entry } = this.options;
    const close = () => closeOverlay(props().overlay);
    const launch = (resume) => {
      const baseRun = Array.isArray(entry?.run) && entry.run.length ? entry.run : defaultRunForTool(entry?.programKey);
      const argv = resume ? buildResumeArgv(entry, this.autoApprove) : withAutoApprove(baseRun, entry?.programKey, this.autoApprove);
      setShared("sheet-side-tree.historyAction", {
        id: `${Date.now()}-${Math.random()}`,
        kind: "remove",
        space: spaceId,
        entryId: entry?.id,
      });
      close();
      run("tab.new", {
        space: spaceId,
        ...(entry?.cwd ? { folder: entry.cwd } : {}),
        ...(entry?.title ? { name: entry.title } : {}),
        ...(argv ? { argv } : {}),
        focus: true,
      });
    };
    return [
      { label: "Resume session", icon: "terminal", action: () => launch(true) },
      { label: "Start fresh", icon: "plus", action: () => launch(false) },
      {
        label: "Auto-approve",
        icon: "settings",
        hint: this.autoApprove ? "ON" : "OFF",
        checked: this.autoApprove,
        separated: true,
        action: () => {
          this.autoApprove = !this.autoApprove;
          setAutoApproveEnabled(this.autoApprove);
        },
      },
      {
        label: "Remove from history",
        icon: "x",
        separated: true,
        action: () => {
          setShared("sheet-side-tree.historyAction", {
            id: `${Date.now()}-${Math.random()}`,
            kind: "remove",
            space: spaceId,
            entryId: entry?.id,
          });
          close();
        },
      },
      {
        label: "Clear space history",
        icon: "x",
        action: () => {
          setShared("sheet-side-tree.historyAction", {
            id: `${Date.now()}-${Math.random()}`,
            kind: "clear",
            space: spaceId,
          });
          close();
        },
      },
    ];
  }

  render(t) {
    if (this.options.menu === "rename") return this.renderRename(t);
    const menu = this.options.menu === "space"
      ? this.spaceItems(t)
      : this.options.menu === "agent"
        ? this.agentItems(t)
        : this.options.menu === "history"
          ? this.historyItems(t)
          : this.machines();
    const selected = shared("space.colors")?.[this.options.space] ?? DEFAULT_COLOR;
    return v_flex().id("sheet-side-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.colors) { this.colors = false; this.colorAt = -1; }
          else closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.colorAt = -1;
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const count = PALETTE.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : count - 1)
            : (this.colorAt + (e.key === "right" ? 1 : count - 1)) % count;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(PALETTE[this.colorAt][0]);
          else menu[this.at]?.action();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(menu.flatMap((item, i) => {
        const color = item.label === "Color";
        const row = h_flex().id(`menu-item-${i}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => {
            this.at = i;
            item.action();
            cx.notify();
          })
          .child(item.iconEl ?? icon(item.icon, 14).text_color(t.muted))
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)))
          .when(item.checked, el => el.child(icon("check", 14)))
          .when(color, el => el.child(icon(`chevron-${this.colors ? "down" : "right"}`, 11).text_color(t.dim)));
        if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
        if (!color || !this.colors) return [row];
        return [row, h_flex().h(33).px(6).gap(3).items_center().children(PALETTE.map(([token, name], j) =>
          h_flex().id(`swatch-${token}`).size(28).items_center().justify_center().rounded(5)
            .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
            .when(j === this.colorAt, el => el.bg(t.selected))
            .on_click(() => this.chooseColor(token))
            .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(markFill(t, token))
              .when(token === selected, el => el.child(icon("check", 11).text_color(t.chrome))))))];
      }));
  }
}

function machinesFromSpaces() {
  const result = new Map([[null, null]]);
  for (const space of spaces()) {
    const name = space.machine ?? null;
    if (!result.get(name) || space.active) result.set(name, space);
  }
  return result;
}

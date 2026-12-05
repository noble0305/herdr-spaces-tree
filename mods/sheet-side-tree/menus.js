import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { closeOverlay, exec, keys, knownAgents, machines, openOverlay, panes, props, run, setShared, shared, spaces, agents, window } from "herdr";
import { coreMachines, DEFAULT_COLOR, PALETTE, markFill, place } from "./spaces.js";
import { buildResumeArgv, defaultRunForTool, isAutoApproveEnabled, setAutoApproveEnabled, withAutoApprove } from "./utils.js";
import { HANDOFF_TEMPLATES, getSavedMode, getSavedTemplateId, runningAgentTargets, setSavedMode, setSavedTemplateId, templateById } from "./handoff.js";

const KNOWN_AGENTS = "new-menu.agents";

function targetIcon(item, t) {
  if (item.icon) {
    return item.tint
      ? svg(item.icon).size(14).flex_none().text_color(t.muted)
      : image(item.icon).size(14).flex_none();
  }
  return icon("terminal", 14).text_color(t.muted);
}

function runningStatusMeta(status, t) {
  if (status === "done") return { text: "已完成", color: t.done };
  if (status === "working") return { text: "工作中", color: t.working };
  if (status === "blocked") return { text: "等待中", color: t.blocked };
  return { text: "空闲", color: t.dim };
}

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
    this.subview = options.subview ?? null;
    this.parentAt = 0;
    this.subAt = 0;
    this.handoffMode = options.handoffMode ?? getSavedMode();
    this.templateId = options.templateId ?? getSavedTemplateId();
    this.autoApprove = isAutoApproveEnabled();
    this.closeSource = false;
    this.selectedTargetKey = options.selectedTargetKey ?? null;
    if (options.menu === "handoff-dialog") {
      this.noteText = "";
      this.noteFocused = true;
      this.noteInput = InputState.new({ value: "", placeholder: "补充要求或验收标准（可选），按 Enter 交接…" });
      this.noteInput.on("change", (_e, cx) => { this.noteText = this.noteInput.value(); cx.notify(); });
      this.noteInput.on("submit", () => this.submitHandoffDialog());
      this.noteInput.on("focus", (_e, cx) => { this.noteFocused = true; cx.notify(); });
      this.noteInput.on("blur", (_e, cx) => { this.noteFocused = false; cx.notify(); });
      this.noteInput.focus();
      cx.timer.after(100, () => this.noteInput.focus());
    }
    if (options.menu === "history") return;
    if (options.menu !== "space" && options.menu !== "agent" && options.menu !== "handoff-dialog") {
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

  handoffTargets() {
    const running = runningAgentTargets(this.options.address, this.options.space);
    const fresh = (this.agents ?? []).filter(a => a.installed).map(a => ({
      kind: "new",
      key: `new:${a.key}`,
      agentKey: a.key,
      label: a.name,
      icon: a.icon || null,
      tint: Boolean(a.tint),
      run: a.run,
    }));
    return { running, fresh, all: [...running, ...fresh] };
  }

  dispatchHandoff(target, note = "", closeSource = false) {
    if (!target) return;
    const opts = { ...this.options };
    const payloadTarget = target.kind === "running"
      ? { kind: "running", address: target.address, pane: target.pane, label: target.label }
      : { kind: "new", label: target.label, argv: withAutoApprove(target.run, target.agentKey, this.autoApprove) };
    setShared("sheet-side-tree.handoff", {
      id: `${Date.now()}-${Math.random()}`,
      space: opts.space,
      address: opts.address,
      pane: opts.pane,
      hasPane: opts.hasPane,
      title: opts.title,
      program: opts.program,
      mode: this.handoffMode,
      templateId: this.templateId,
      note: (note ?? "").trim(),
      closeSource: Boolean(closeSource),
      target: payloadTarget,
    });
    closeOverlay(props().overlay);
  }

  openHandoffDialog(selectedTargetKey = null) {
    const opts = { ...this.options };
    closeOverlay(props().overlay);
    openOverlay({
      mod: "sheet-side-tree",
      kind: "dialog",
      width: 468,
      height: 486,
      props: {
        menu: "handoff-dialog",
        space: opts.space,
        address: opts.address,
        pane: opts.pane,
        tab: opts.tab,
        title: opts.title,
        program: opts.program,
        hasPane: opts.hasPane,
        isSub: opts.isSub,
        handoffMode: this.handoffMode,
        templateId: this.templateId,
        selectedTargetKey,
      },
    });
  }

  submitHandoffDialog() {
    const { all } = this.handoffTargets();
    const target = all.find(x => x.key === this.selectedTargetKey) ?? all[0];
    if (!target) return;
    this.dispatchHandoff(target, this.noteText, this.closeSource);
  }

  sourceIsWorking() {
    return agents().find(a => a.address === this.options.address)?.status === "working";
  }

  agentItems(t) {
    const { address, pane, tab, title, pinned, hasPane, isSub, space: spaceId } = this.options;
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
        if (tab) {
          const isSettled = Boolean(spaces().find(s => s.id === spaceId)?.tabs?.find(tb => tb.id === tab)?.settled);
          items.push({ label: isSettled ? "Unsettle" : "Settle (fold away)", icon: "archive", action: () => {
            close();
            run(isSettled ? "tab.unsettle" : "tab.settle", { id: tab });
          } });
        }
      }
    } else {
      items.push({ label: "Peek", icon: "terminal", action: () => { close(); run("terminal.peek", { terminal: address }); } });
      items.push({ label: "Keep as tab", icon: "plus", action: () => { close(); run("terminal.keep", { terminal: address, place: "tab" }); } });
    }

    const tpl = templateById(this.templateId);
    items.push({
      label: "Hand off",
      icon: "panel-right",
      hint: `${this.handoffMode === "deep" ? "深度" : "快速"} · ${tpl.short}`,
      hasSubmenu: true,
      separated: true,
      action: () => {
        this.parentAt = this.at;
        this.subAt = 0;
        this.subview = "handoff";
      },
    });

    items.push({
      label: "Copy summary",
      icon: "layers",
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
    items.push({
      label: hasPane && pane ? "Close & remove" : "Stop & remove",
      icon: "archive",
      action: () => {
        setShared("sheet-side-tree.historyAction", {
          id: `${Date.now()}-${Math.random()}`,
          kind: "purge",
          space: spaceId,
          address,
          pane,
          tab,
        });
        close();
        if (hasPane && pane) run("pane.close", { pane });
        else run("terminal.kill", { terminal: address });
      },
    });
    return items;
  }

  renderHandoffSubmenu(t) {
    const { running, fresh, all } = this.handoffTargets();
    const working = this.sourceIsWorking();
    const total = all.length + 1; // +1 for custom dialog footer action
    if (this.subAt >= total) this.subAt = 0;

    const pill = (id, label, active, tip, onClick) => h_flex().id(id).h(22).px(7).flex_1().items_center().justify_center()
      .rounded(5).cursor_pointer().tooltip(tip).text_size(11)
      .when(active, el => el.bg(t.selected).text_color(t.foreground).font_medium())
      .when(!active, el => el.text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(label);

    const targetRow = (item, idx) => {
      const st = item.kind === "running" ? runningStatusMeta(item.status, t) : null;
      return h_flex().id(`ho-target-${idx}`).h(30).px(8).gap(8).rounded(7).items_center().flex_none().cursor_pointer()
        .text_color(t.foreground)
        .when(idx === this.subAt, el => el.bg(t.selected))
        .when(idx !== this.subAt, el => el.hover(s => s.bg(t.hover)))
        .on_click(() => this.dispatchHandoff(item))
        .child(targetIcon(item, t))
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(item.kind === "running" && !item.sameSpace && Boolean(item.spaceName), el =>
          el.child(div().max_w(52).truncate().text_size(10.5).text_color(t.dim).child(item.spaceName)))
        .when(Boolean(st), el => el.child(h_flex().gap(4).items_center().flex_none()
          .child(div().size(6).rounded_full().bg(st.color))
          .child(div().text_size(10.5).text_color(st.color).child(st.text))));
    };

    const customIdx = all.length;
    return v_flex().id("sheet-side-handoff-sub").track_focus(this.focus).size_full().min_h(0).p(5).gap(4).bg(t.popover).text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "escape" || e.key === "left") {
          this.subview = null;
          this.at = this.parentAt;
        } else if (e.key === "up" || e.key === "down") {
          this.subAt = (this.subAt + (e.key === "down" ? 1 : total - 1)) % total;
        } else if (e.key === "enter") {
          if (this.subAt < all.length) this.dispatchHandoff(all[this.subAt]);
          else this.openHandoffDialog(all[0]?.key ?? null);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().id("ho-back").h(28).px(6).gap(6).flex_none().items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.subview = null; this.at = this.parentAt; cx.notify(); })
        .child(icon("chevron-left", 13).text_color(t.muted))
        .child(div().font_semibold().text_color(t.foreground).child("Hand off"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(this.options.title || "")))
      .child(v_flex().mx(2).p(5).gap(5).flex_none().rounded(7).bg(t.background).border_1().border_color(t.border)
        .child(h_flex().gap(4)
          .child(pill("ho-mode-quick", "快速打包", this.handoffMode === "quick", "自动抓取 Git 现场与近期终端输出落盘，零等待", () => { this.handoffMode = "quick"; setSavedMode("quick"); }))
          .child(pill("ho-mode-deep", "深度交接", this.handoffMode === "deep", "先让源 Agent 亲自写入结构化交接单，再移交", () => { this.handoffMode = "deep"; setSavedMode("deep"); })))
        .child(h_flex().gap(3)
          .children(HANDOFF_TEMPLATES.map(tpl => pill(`ho-tpl-${tpl.id}`, tpl.short, this.templateId === tpl.id, tpl.label, () => {
            this.templateId = tpl.id;
            setSavedTemplateId(tpl.id);
          })))))
      .when(working, el => el.child(h_flex().mx(2).px(7).py(4).gap(5).flex_none().items_center().rounded(6).bg(t.blocked + "1a")
        .child(div().size(6).rounded_full().flex_none().bg(t.blocked))
        .child(div().flex_1().min_w(0).truncate().text_size(10.8).text_color(t.blocked).child("源 Agent 工作中，将在完成后自动交接"))))
      .child(v_flex().id("ho-targets-scroll").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").gap(1)
        .when(running.length > 0, el => el
          .child(div().px(8).pt(4).pb(2).text_size(10.8).font_medium().text_color(t.dim).child("运行中（直接投喂）"))
          .children(running.map((item, i) => targetRow(item, i))))
        .child(h_flex().px(8).pt(running.length ? 7 : 4).pb(2).items_center().justify_between()
          .child(div().text_size(10.8).font_medium().text_color(t.dim).child("新开 Tab 启动"))
          .child(h_flex().id("ho-auto-toggle").px(5).py(1).gap(3).rounded(4).items_center().cursor_pointer()
            .hover(s => s.bg(t.hover)).tooltip("切换新开 Agent 的 Auto-approve")
            .on_click((_e, cx) => { this.autoApprove = !this.autoApprove; setAutoApproveEnabled(this.autoApprove); cx.notify(); })
            .child(div().text_size(10.5).text_color(this.autoApprove ? t.ansi2 : t.dim).child(`Auto ${this.autoApprove ? "ON" : "OFF"}`))))
        .children(fresh.map((item, i) => targetRow(item, running.length + i)))
        .when(fresh.length === 0 && running.length === 0, el => el.child(div().px(8).py(8).text_size(11.5).text_color(t.dim).child("正在加载可用 Agent…"))))
      .child(div().mx(4).h(1).flex_none().bg(t.border))
      .child(h_flex().id("ho-custom").h(30).px(8).gap(8).flex_none().items_center().rounded(7).cursor_pointer()
        .text_color(t.foreground)
        .when(this.subAt === customIdx, el => el.bg(t.selected))
        .when(this.subAt !== customIdx, el => el.hover(s => s.bg(t.hover)))
        .on_click(() => this.openHandoffDialog(all[0]?.key ?? null))
        .child(icon("square-pen", 14).text_color(t.muted))
        .child(div().flex_1().truncate().child("带补充说明 / 更多选项…"))
        .child(icon("chevron-right", 11).text_color(t.dim)));
  }

  renderHandoffDialog(t) {
    const { running, fresh, all } = this.handoffTargets();
    if (!this.selectedTargetKey && all.length) this.selectedTargetKey = all[0].key;
    const selected = all.find(x => x.key === this.selectedTargetKey) ?? all[0];
    const working = this.sourceIsWorking();

    const seg = (id, label, active, onClick) => h_flex().id(id).h(28).px(10).flex_1().items_center().justify_center()
      .rounded(7).border_1().cursor_pointer().text_size(12)
      .border_color(active ? t.accent : t.border)
      .bg(active ? t.selected : t.background)
      .text_color(active ? t.foreground : t.muted)
      .when(active, el => el.font_medium())
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(label);

    const toggleChip = (id, label, on, warn, onClick) => h_flex().id(id).h(28).px(10).gap(6).items_center().rounded(7).border_1().cursor_pointer()
      .border_color(on ? (warn ? t.ansi1 : t.ansi2) : t.border)
      .bg(on ? (warn ? t.ansi1 + "1a" : t.ansi2 + "18") : t.raised)
      .text_size(11.5).text_color(on ? (warn ? t.ansi1 : t.ansi2) : t.muted)
      .hover(s => s.opacity(0.9))
      .on_click((_e, cx) => { onClick(); cx.notify(); })
      .child(icon(on ? "check" : "minus", 12))
      .child(label);

    const btn = (id, text, primary, disabled, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .when(disabled, el => el.opacity(0.45))
      .when(!disabled, el => el.cursor_pointer().hover(s => s.opacity(0.88)).on_click(action))
      .child(text);

    const targetRow = (item) => {
      const picked = selected?.key === item.key;
      const st = item.kind === "running" ? runningStatusMeta(item.status, t) : null;
      return h_flex().id(`hd-t-${item.key}`).h(30).px(8).gap(8).rounded(6).items_center().flex_none().cursor_pointer()
        .when(picked, el => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(!picked, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { this.selectedTargetKey = item.key; cx.notify(); })
        .child(targetIcon(item, t))
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(Boolean(st), el => el.child(h_flex().gap(4).items_center().flex_none()
          .child(div().size(6).rounded_full().bg(st.color))
          .child(div().text_size(10.5).text_color(st.color).child(st.text))))
        .when(picked, el => el.child(icon("check", 13).text_color(t.accent)));
    };

    return v_flex().id("handoff-dialog").track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .size_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(`Hand off “${this.options.title || "Agent"}”`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .when(working, el => el.child(h_flex().px(9).py(6).gap(6).items_center().rounded(7).bg(t.blocked + "1a").border_1().border_color(t.blocked + "44")
        .child(div().size(7).rounded_full().flex_none().bg(t.blocked))
        .child(div().text_size(11.5).text_color(t.blocked).child("源 Agent 仍在工作中：提交后将自动排队，待本轮完成后交接"))))
      .child(v_flex().gap(6)
        .child(div().text_size(11.5).text_color(t.dim).child("上下文方式"))
        .child(h_flex().gap(6)
          .child(seg("hd-m-quick", "快速打包（Git + 终端快照）", this.handoffMode === "quick", () => { this.handoffMode = "quick"; setSavedMode("quick"); }))
          .child(seg("hd-m-deep", "深度交接（源 Agent 总结）", this.handoffMode === "deep", () => { this.handoffMode = "deep"; setSavedMode("deep"); }))))
      .child(v_flex().gap(6)
        .child(div().text_size(11.5).text_color(t.dim).child("交接角色"))
        .child(h_flex().gap(5)
          .children(HANDOFF_TEMPLATES.map(tpl => seg(`hd-tpl-${tpl.id}`, tpl.short, this.templateId === tpl.id, () => {
            this.templateId = tpl.id;
            setSavedTemplateId(tpl.id);
          })))))
      .child(v_flex().flex_1().min_h(0).gap(6)
        .child(div().text_size(11.5).text_color(t.dim).child("接收目标"))
        .child(v_flex().id("hd-target-list").flex_1().min_h(0).p(5).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background).overflow_y_scrollbar().mode("hover")
          .when(running.length > 0, el => el
            .child(div().px(6).pt(2).pb(2).text_size(10.5).text_color(t.dim).child("运行中（直接投喂）"))
            .children(running.map(targetRow)))
          .child(div().px(6).pt(running.length ? 6 : 2).pb(2).text_size(10.5).text_color(t.dim).child("新开 Tab 启动"))
          .children(fresh.map(targetRow))))
      .child(v_flex().gap(5)
        .child(div().text_size(11.5).text_color(t.dim).child("补充要求（可选）"))
        .child(Input.new(this.noteInput).h(34).px(10).rounded(8).border_1()
          .border_color(this.noteFocused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(h_flex().items_center().justify_between().gap(8)
        .child(h_flex().gap(6)
          .child(toggleChip("hd-auto", "Auto-approve", this.autoApprove, false, () => { this.autoApprove = !this.autoApprove; setAutoApproveEnabled(this.autoApprove); }))
          .child(toggleChip("hd-close", "交接后关闭原会话", this.closeSource, true, () => { this.closeSource = !this.closeSource; })))
        .child(h_flex().gap(8)
          .child(btn("hd-cancel", "Cancel", false, false, () => closeOverlay(props().overlay)))
          .child(btn("hd-ok", working ? "排队交接" : "Hand off", true, !selected, () => this.submitHandoffDialog()))));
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
        icon: "minus",
        separated: true,
        action: () => {
          setShared("sheet-side-tree.historyAction", {
            id: `${Date.now()}-${Math.random()}`,
            kind: "remove",
            space: spaceId,
            entryId: entry?.id,
            pane: entry?.pane,
            tab: entry?.tab,
          });
          close();
        },
      },
      ...(entry?.isShell && entry?.pane ? [{
        label: "Close & remove",
        icon: "x",
        action: () => {
          setShared("sheet-side-tree.historyAction", {
            id: `${Date.now()}-${Math.random()}`,
            kind: "remove",
            space: spaceId,
            entryId: entry?.id,
            pane: entry?.pane,
            tab: entry?.tab,
          });
          close();
          run("pane.close", { pane: entry.pane });
        },
      }] : []),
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
    if (this.options.menu === "handoff-dialog") return this.renderHandoffDialog(t);
    if (this.options.menu === "agent" && this.subview === "handoff") return this.renderHandoffSubmenu(t);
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
        } else if (e.key === "right" && menu[this.at]?.hasSubmenu) {
          menu[this.at].action();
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
          .when(item.hasSubmenu, el => el.child(icon("chevron-right", 11).text_color(t.dim)))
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

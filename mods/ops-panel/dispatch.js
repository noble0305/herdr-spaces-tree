// Dispatch overlay for ops-panel: send a brief/task markdown doc to a running or new Agent.
import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, closeOverlay, hc, knownAgents, notify, panes, props, readTextFile, run, setShared, shared, spaces, theme } from "herdr";

const KNOWN_AGENTS = "new-menu.agents";
const AUTO_APPROVE_KEY = "spacesTree.autoApprove";
const AUTO_FLAGS = {
  antigravity: "--dangerously-skip-permissions",
  claude: "--dangerously-skip-permissions",
  codex: "--dangerously-bypass-approvals-and-sandbox",
  gemini: "--yolo",
};

function withAutoApprove(argv, key) {
  const s = shared(AUTO_APPROVE_KEY);
  const enabled = typeof s === "boolean" ? s : localStorage.getItem(AUTO_APPROVE_KEY) !== "false";
  if (!Array.isArray(argv) || !argv.length) return argv;
  const k = (key || "").toLowerCase();
  const cmd = String(argv[0]).toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "");
  const tool = k === "agy" || cmd === "agy" ? "antigravity"
    : k === "claude-code" || cmd === "claude" ? "claude"
    : cmd === "codex" ? "codex" : cmd === "gemini" ? "gemini" : k;
  const flag = AUTO_FLAGS[tool];
  if (!flag) return [...argv];
  if (!enabled) return argv.filter(x => x !== flag);
  return argv.includes(flag) ? [...argv] : [...argv, flag];
}

const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

function runningTargets(preferredRoot) {
  const spMap = new Map(spaces().map(s => [s.id, s]));
  const paneMap = new Map(panes().map(p => [p.pane, p]));
  const rank = { idle: 0, done: 1, blocked: 2, working: 3 };
  return agents().map(a => {
    const p = paneMap.get(a.pane);
    const sameRepo = Boolean(preferredRoot && p?.cwd && (p.cwd === preferredRoot || p.cwd.startsWith(preferredRoot + "/")));
    const label = a.pane_name || (a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : null) || a.program?.name || a.address;
    return {
      kind: "running",
      key: `run:${a.address}`,
      address: a.address,
      pane: a.pane,
      spaceName: spMap.get(a.space)?.name ?? a.space_name ?? "",
      sameRepo,
      label,
      icon: a.program?.icon || null,
      tint: Boolean(a.program?.tint),
      status: a.status || "idle",
    };
  }).sort((a, b) => Number(b.sameRepo) - Number(a.sameRepo) || (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
}

export class OpsDispatchOverlay {
  constructor(options, cx) {
    this.options = options;
    this.focus = cx.focus_handle();
    this.running = runningTargets(options.root);
    this.installed = (shared(KNOWN_AGENTS)?.[""] ?? []).filter(a => a.installed);
    this.selectedKey = this.running[0]?.key ?? (this.installed[0] ? `new:${this.installed[0].key}` : null);
    this.note = "";
    this.noteFocused = true;
    this.busy = false;
    this.err = null;
    this.input = InputState.new({ value: "", placeholder: "可选：补充执行说明或约束，按 Enter 派发…" });
    this.input.on("change", (_e, cx) => { this.note = this.input.value(); cx.notify(); });
    this.input.on("submit", (_e, cx) => this.dispatch(cx));
    this.input.on("focus", (_e, cx) => { this.noteFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.noteFocused = false; cx.notify(); });
    this.input.focus();
    cx.timer.after(100, () => this.input.focus());

    cx.spawn(async cx => {
      try {
        const list = await knownAgents({});
        setShared(KNOWN_AGENTS, { ...(shared(KNOWN_AGENTS) ?? {}), "": list });
        this.installed = list.filter(a => a.installed);
        if (!this.selectedKey && this.installed[0]) this.selectedKey = `new:${this.installed[0].key}`;
        cx.notify();
      } catch {}
    });
  }

  close() { closeOverlay(props().overlay); }

  allTargets() {
    return [
      ...this.running,
      ...this.installed.map(a => ({ kind: "new", key: `new:${a.key}`, agentKey: a.key, label: a.name, icon: a.icon, tint: Boolean(a.tint), run: a.run })),
    ];
  }

  dispatch(cx) {
    const all = this.allTargets();
    const target = all.find(x => x.key === this.selectedKey) ?? all[0];
    const doc = this.options.doc;
    if (!target || !doc || this.busy) return;
    this.busy = true;
    const extra = (this.note ?? "").trim();
    const root = this.options.root;
    cx.spawn(async () => {
      try {
        const raw = await readTextFile(doc.path).catch(() => "");
        const trimmed = (raw || "").trim();
        let prompt = `[Task Dispatch: ${doc.title}]\n请阅读并执行任务文档：${doc.path}\n`;
        if (this.options.mode === "agent-ops") {
          prompt += `工作规范：先按 ${root}/AGENTS.md 要求读取 brain/me.md、brain/voice.md、brain/facts.md。\n`;
        }
        if (extra) prompt += `补充要求：${extra}\n`;
        if (trimmed && trimmed.length <= 1600) {
          prompt += `\n--- 内容摘要 ---\n${trimmed}`;
        }

        if (target.kind === "running") {
          const r = await hc(["send", target.address, prompt]);
          if (r.code !== 0) throw new Error(r.stderr || "hc send failed");
          if (target.pane) run("pane.focus", { pane: target.pane });
        } else {
          const matchedSpace = spaces().find(s => s.folder && root && (s.folder === root || root.startsWith(s.folder + "/")))
            ?? spaces().find(s => s.active);
          run("tab.new", {
            ...(matchedSpace ? { space: matchedSpace.id } : {}),
            folder: root || undefined,
            name: doc.title.slice(0, 28),
            argv: withAutoApprove(target.run, target.agentKey),
            task: prompt,
            focus: true,
          });
        }
        notify({ title: "已派发任务给 Agent", body: `${doc.title} → ${target.label}`, level: "success", timeout: 1800 });
        this.close();
      } catch (e) {
        this.err = String(e).slice(0, 140);
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme();
    const all = this.allTargets();
    const selected = all.find(x => x.key === this.selectedKey) ?? all[0];
    const doc = this.options.doc;
    const btn = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    const row = (item) => {
      const picked = selected?.key === item.key;
      return h_flex().id(`ops-d-${item.key}`).h(30).px(8).gap(8).rounded(6).items_center().flex_none().cursor_pointer()
        .when(picked, el => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(!picked, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { this.selectedKey = item.key; cx.notify(); })
        .child(item.icon ? (item.tint ? svg(item.icon).size(14).flex_none().text_color(t.muted) : image(item.icon).size(14).flex_none()) : icon("terminal", 14).text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(item.kind === "running", el => el.child(div().text_size(10.5).text_color(item.sameRepo ? t.ansi2 : t.dim).child(`${item.spaceName ? item.spaceName + " · " : ""}${item.status}`)))
        .when(picked, el => el.child(icon("check", 13).text_color(t.accent)));
    };

    return v_flex().id("ops-dispatch-dialog").track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .size_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(`派发任务: ${doc.title}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(11).text_color(t.dim).truncate().child(doc.rel || doc.path))
      .child(v_flex().flex_1().min_h(0).p(5).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background).overflow_y_scrollbar().mode("hover")
        .when(this.running.length > 0, el => el.child(div().px(6).pt(2).pb(2).text_size(10.5).text_color(t.dim).child("运行中（直接发送 Brief）")).children(this.running.map(row)))
        .child(div().px(6).pt(this.running.length ? 6 : 2).pb(2).text_size(10.5).text_color(t.dim).child("新开 Tab 启动"))
        .children(this.installed.map(a => row({ kind: "new", key: `new:${a.key}`, agentKey: a.key, label: a.name, icon: a.icon, tint: Boolean(a.tint), run: a.run }))))
      .child(Input.new(this.input).h(34).px(10).rounded(8).border_1()
        .border_color(this.noteFocused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .when(Boolean(this.err), el => el.child(div().text_size(11.5).text_color(t.ansi1).child(this.err)))
      .child(h_flex().gap(8).justify_end()
        .child(btn("ops-cancel", "取消", false, () => this.close()))
        .child(btn("ops-go", this.busy ? "派发中…" : "派发给 Agent", true, () => this.dispatch(cx))));
  }
}

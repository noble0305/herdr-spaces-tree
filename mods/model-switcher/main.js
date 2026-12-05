// model-switcher: fast model picker for the focused (or specified) agent pane.
// Supports agy (`agy models`), pi (`pi --list-models`), claude presets, and codex `/model`,
// with top-4 pinned recents (1-4 quick pick), live filtering, and auto-queue while working.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, hc, keys, notify, panes, props, readTextFile, setShared, shared, theme, window } from "herdr";

function switcherShortcutLabel() {
  const raw = keys().find(k => k.action === "mod.open:model-switcher")?.keys;
  if (!raw) return "";
  const stroke = raw.split(/\s+/)[0];
  const mac = window()?.platform === "macos";
  const parts = stroke.split("-");
  const key = (parts.pop() || "").toUpperCase();
  const mods = new Set(parts);
  if (mac) {
    return `${mods.has("ctrl") ? "⌃" : ""}${mods.has("alt") ? "⌥" : ""}${mods.has("shift") ? "⇧" : ""}${mods.has("cmd") ? "⌘" : ""}${key}`;
  }
  return [...["ctrl", "alt", "shift", "cmd"].filter(m => mods.has(m)).map(m => m[0].toUpperCase() + m.slice(1)), key].join("+");
}

const CACHE_KEY = "modelSwitcher.models.v1";
const RECENT_KEY = "modelSwitcher.recent.v1";
const QUEUE_KEY = "modelSwitcher.queue";
const LAST_KEY = "modelSwitcher.last";
const CACHE_TTL_MS = 10 * 60 * 1000;
const CTX_DIR = "/tmp/herdr-agy-ctx";

const CLAUDE_PRESETS = [
  { id: "sonnet", label: "Claude Sonnet", meta: "Balanced everyday model", group: "Claude" },
  { id: "opus", label: "Claude Opus", meta: "Deep reasoning & complex edits", group: "Claude" },
  { id: "haiku", label: "Claude Haiku", meta: "Fast & lightweight", group: "Claude" },
];

function toolKeyOf(pane, agent) {
  const sig = `${agent?.app ?? ""} ${pane?.app ?? ""} ${pane?.program?.key ?? ""} ${pane?.program?.name ?? ""}`.toLowerCase();
  if (sig.includes("antigravity") || sig === "agy" || /\bagy\b/.test(sig)) return "antigravity";
  if (/\bpi\b/.test(sig)) return "pi";
  if (sig.includes("claude")) return "claude";
  if (sig.includes("codex")) return "codex";
  return (pane?.program?.key || agent?.app || "other").toLowerCase();
}

function loadCache(tool) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    const entry = all?.[tool];
    if (entry && Array.isArray(entry.items)) return entry;
  } catch {}
  return { at: 0, items: [] };
}

function saveCache(tool, items) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    all[tool] = { at: Date.now(), items };
    localStorage.setItem(CACHE_KEY, JSON.stringify(all));
  } catch {}
}

function loadRecents(tool) {
  try {
    const all = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "{}");
    if (Array.isArray(all?.[tool])) return all[tool];
  } catch {}
  return [];
}

function pushRecent(tool, item) {
  if (!item?.id) return;
  try {
    const all = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "{}");
    const prev = Array.isArray(all?.[tool]) ? all[tool] : [];
    const next = [{ id: item.id, label: item.label, meta: item.meta || "" }, ...prev.filter(x => x.id !== item.id)].slice(0, 4);
    all[tool] = next;
    localStorage.setItem(RECENT_KEY, JSON.stringify(all));
  } catch {}
}

function parseAgyModels(stdout) {
  const out = [];
  for (const line of (stdout || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^fetching/i.test(trimmed)) continue;
    const parts = trimmed.split("\t");
    if (parts.length < 2) continue;
    const id = parts[0].trim(), label = parts[1].trim();
    const effortMatch = /\(([^)]+)\)\s*$/.exec(label);
    out.push({
      id,
      label,
      meta: effortMatch ? effortMatch[1] : (id.includes("orchestrator") ? "Orchestrator" : ""),
      group: /claude/i.test(label) ? "Claude" : /orchestrator/i.test(label) ? "Orchestrator" : "Gemini",
    });
  }
  return out;
}

function parsePiModels(stdout) {
  const out = [];
  for (const line of (stdout || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^provider\s+model/i.test(trimmed)) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 2) continue;
    const [provider, model, ctx = "", maxOut = "", thinking = ""] = cols;
    const id = `${provider}/${model}`;
    out.push({
      id,
      label: model,
      meta: [provider, ctx, thinking === "yes" ? "thinking" : ""].filter(Boolean).join(" · "),
      group: provider,
    });
  }
  return out;
}

function matches(item, tokens) {
  if (!tokens.length) return true;
  const hay = `${item.id} ${item.label} ${item.meta ?? ""} ${item.group ?? ""}`.toLowerCase();
  return tokens.every(tok => hay.includes(tok));
}

export default class ModelSwitcher extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const f = focused();
    const paneId = p.pane ?? f?.pane ?? null;
    const allPanes = panes();
    this.pane = paneId ? allPanes.find(x => x.pane === paneId) : null;
    this.terminal = p.terminal ?? this.pane?.terminal ?? f?.terminal ?? null;
    this.agent = agents().find(a => (this.terminal && a.address === this.terminal) || (this.pane && a.pane === this.pane.pane)) ?? null;
    this.tool = toolKeyOf(this.pane, this.agent);
    this.focus = cx.focus_handle();

    this.query = "";
    this.at = 0;
    this.currentModel = shared(LAST_KEY)?.[this.terminal] ?? "";
    this.recents = loadRecents(this.tool);
    this.items = [];
    this.loading = false;
    this.err = null;

    this.input = InputState.new({
      value: "",
      placeholder: this.tool === "codex" ? "Codex：Enter 打开 /model 选择器…" : "搜索模型（如 neon / sonnet / flash）或按 1~4 快选…",
    });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.at = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.pickAt(cx));
    this.input.focus();
    cx.timer.after(80, () => this.input.focus());

    if (checking()) return;
    if (this.tool === "antigravity" && this.terminal && !this.terminal.includes("/")) {
      cx.spawn(async cx => {
        try {
          const raw = await readTextFile(`${CTX_DIR}/${this.terminal}.json`);
          const parsed = raw ? JSON.parse(raw) : null;
          if (parsed?.model) { this.currentModel = parsed.model; cx.notify(); }
        } catch {}
      });
    }
    this.loadModels(false, cx);
  }

  loadModels(force, cx) {
    if (this.tool === "claude") {
      this.items = CLAUDE_PRESETS;
      return;
    }
    if (this.tool !== "antigravity" && this.tool !== "pi") {
      this.items = [{ id: "", label: "Open /model picker", meta: "发送 /model 到当前终端", group: "Command" }];
      return;
    }
    const cached = loadCache(this.tool);
    if (cached.items.length) this.items = cached.items;
    if (!force && cached.items.length && Date.now() - cached.at < CACHE_TTL_MS) return;

    this.loading = true;
    this.err = null;
    cx.spawn(async cx => {
      try {
        const cmd = this.tool === "antigravity" ? ["agy", ["models"]] : ["pi", ["--list-models"]];
        const r = await exec(cmd[0], cmd[1], { timeout: 12000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 120));
        const parsed = this.tool === "antigravity" ? parseAgyModels(r.stdout) : parsePiModels(r.stdout);
        if (parsed.length) {
          this.items = parsed;
          saveCache(this.tool, parsed);
        }
      } catch (e) {
        this.err = String(e?.message || e).slice(0, 100);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  visibleList() {
    const tokens = this.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtering = tokens.length > 0;
    const pinned = !filtering ? this.recents.map((r, idx) => ({ ...r, pinned: true, shortcut: String(idx + 1) })) : [];
    const pinnedIds = new Set(pinned.map(x => x.id));
    const rest = this.items.filter(it => !pinnedIds.has(it.id) && matches(it, tokens));
    const list = [...pinned, ...rest];
    if (filtering && !list.length && this.tool !== "codex") {
      const raw = this.query.trim();
      return [{ id: raw, label: `发送 /model ${raw}`, meta: "自定义模型名", custom: true }];
    }
    return list;
  }

  pickAt(cx) {
    const list = this.visibleList();
    const item = list[this.at] ?? list[0];
    if (item) this.applyModel(item, cx);
  }

  applyModel(item, cx) {
    if (!this.terminal) {
      notify({ title: "No target terminal", body: "Focus an agent pane first.", level: "warning" });
      closeOverlay(props().overlay);
      return;
    }
    const cmd = item.id ? `/model ${item.id}` : "/model";
    if (item.id && !item.custom) pushRecent(this.tool, item);

    const liveAgent = agents().find(a => a.address === this.terminal);
    const livePane = this.pane ? panes().find(p => p.pane === this.pane.pane) : null;
    const status = liveAgent?.status ?? livePane?.status ?? "idle";

    if (status === "working" && this.pane) {
      const q = { ...(shared(QUEUE_KEY) ?? {}) };
      q[this.pane.pane] = { pane: this.pane.pane, terminal: this.terminal, id: item.id, label: item.label, cmd, at: Date.now() };
      setShared(QUEUE_KEY, q);
      notify({ title: "Model switch queued", body: `将在本轮结束后切换为 ${item.label}`, level: "info", timeout: 2400 });
      closeOverlay(props().overlay);
      return;
    }

    closeOverlay(props().overlay);
    const terminal = this.terminal;
    cx.spawn(async () => {
      try {
        const r = await hc(["send", terminal, cmd]);
        if (r.code !== 0) {
          notify({ title: "Model switch failed", body: (r.stderr || `exit ${r.code}`).slice(0, 120), level: "error" });
          return;
        }
        if (item.id) {
          setShared(LAST_KEY, { ...(shared(LAST_KEY) ?? {}), [terminal]: item.label });
          notify({ title: "Model switched", body: item.label, level: "success", timeout: 1600 });
        }
      } catch (e) {
        notify({ title: "Model switch failed", body: String(e).slice(0, 120), level: "error" });
      }
    });
  }

  render(cx) {
    const t = theme();
    const list = this.visibleList();
    if (this.at >= list.length) this.at = Math.max(0, list.length - 1);
    const paneTitle = this.pane?.name || this.pane?.program?.name || this.agent?.program?.name || "Agent";
    const status = this.agent?.status ?? this.pane?.status ?? "idle";
    const canRefresh = this.tool === "antigravity" || this.tool === "pi";
    const shortcut = switcherShortcutLabel();

    const rowEl = (item, idx) => {
      const active = idx === this.at;
      const isCurrent = Boolean(this.currentModel && item.label && (item.label === this.currentModel || item.id === this.currentModel));
      return h_flex().id(`ms-row-${idx}`).h(31).px(8).gap(8).rounded(6).flex_none().items_center().cursor_pointer()
        .when(active, el => el.bg(t.selected))
        .when(!active, el => el.hover(s => s.bg(t.hover)))
        .on_click((_e, cx) => this.applyModel(item, cx))
        .child(div().size(6).rounded_full().flex_none().bg(isCurrent ? t.ansi2 : item.pinned ? t.accent : t.border))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(active || isCurrent ? t.foreground : t.muted)
          .when(isCurrent || active, el => el.font_medium()).child(item.label))
        .when(Boolean(item.meta), el => el.child(div().max_w(130).truncate().text_size(10.5).text_color(t.dim).child(item.meta)))
        .when(Boolean(item.shortcut), el => el.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.dim).child(item.shortcut)));
    };

    const pinnedCount = list.filter(x => x.pinned).length;

    return v_flex().id("model-switcher").track_focus(this.focus).size_full().min_h(0).p(12).gap(8).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
        } else if (e.key === "down" && list.length) {
          this.at = (this.at + 1) % list.length;
        } else if (e.key === "up" && list.length) {
          this.at = (this.at + list.length - 1) % list.length;
        } else if (!this.query && !e.modifiers?.control && !e.modifiers?.platform && !e.modifiers?.alt && /^[1-4]$/.test(e.key)) {
          const hit = list.find(x => x.shortcut === e.key);
          if (hit) this.applyModel(hit, cx);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center().justify_between().gap(8)
        .child(h_flex().gap(7).items_center().min_w(0)
          .child(svg("mods/workspace-chrome/settings.svg").size(14).flex_none().text_color(t.muted))
          .child(div().text_size(13.5).font_semibold().truncate().child(`Switch Model · ${paneTitle}`)))
        .child(h_flex().gap(6).items_center().flex_none()
          .when(canRefresh, el => el.child(h_flex().id("ms-refresh").h(22).px(6).gap(4).items_center().rounded(5)
            .bg(t.raised).border_1().border_color(t.border).text_size(10.5).text_color(this.loading ? t.dim : t.muted)
            .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { if (!this.loading) { this.loadModels(true, cx); cx.notify(); } })
            .child(svg("mods/workspace-chrome/spinner.svg").size(11).when(this.loading, s => s.spin(900)))
            .child(this.loading ? "同步中" : "刷新")))
          .when(Boolean(shortcut), el => el.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.dim).child(shortcut)))
          .child(div().text_size(10.5).text_color(t.dim).child("Esc"))))
      .when(status === "working", el => el.child(h_flex().px(8).py(4).gap(6).items_center().rounded(6).bg(t.working + "1a")
        .child(div().size(6).rounded_full().flex_none().bg(t.working))
        .child(div().text_size(11).text_color(t.working).child("Agent 正在执行：选择后将在本轮结束自动切换"))))
      .child(h_flex().h(34).px(9).gap(7).items_center().rounded(8).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.input).h(28).w_full().text_size(12.5).text_color(t.foreground))))
      .child(v_flex().id("ms-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").gap(1)
        .when(pinnedCount > 0, el => el.child(div().px(8).pt(2).pb(2).text_size(10.5).font_medium().text_color(t.dim).child("常用 / 最近（按 1~4 秒切）")))
        .children(list.slice(0, pinnedCount).map((item, i) => rowEl(item, i)))
        .when(pinnedCount > 0 && list.length > pinnedCount, el => el.child(div().px(8).pt(7).pb(2).text_size(10.5).font_medium().text_color(t.dim).child("全部可用模型")))
        .children(list.slice(pinnedCount).map((item, i) => rowEl(item, pinnedCount + i)))
        .when(!list.length && this.loading, el => el.child(div().p(12).text_size(12).text_color(t.dim).child("正在加载可用模型列表…")))
        .when(Boolean(this.err), el => el.child(div().p(10).text_size(11.5).text_color(t.ansi1).child(`读取失败：${this.err}`))))
      .child(h_flex().items_center().justify_between().text_size(10.8).text_color(t.dim)
        .child(div().truncate().child(this.currentModel ? `当前：${this.currentModel}` : `工具：${this.tool}`))
        .child(div().flex_none().child("↑↓ 选择 · Enter 切换")));
  }
}

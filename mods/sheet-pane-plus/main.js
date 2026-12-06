// sheet-pane-plus: shipped `sheet-pane` header + live Model switcher pill and working-turn queue.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, hc, home, keys, notify, openOverlay, panes, props, readTextFile, run, setShared, shared, terminals, theme, window } from "herdr";

const QUEUE_KEY = "modelSwitcher.queue";
const LAST_KEY = "modelSwitcher.last";
const CTX_DIR = "/tmp/herdr-agy-ctx";
const QUEUE_LOCK = (globalThis[Symbol.for("herdr.modelQueueLock.v1")] ??= new Set());

function formatSwitcherKey() {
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

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

function isAgyPane(p) {
  const sig = `${p?.app ?? ""} ${p?.program?.key ?? ""} ${p?.program?.name ?? ""}`.toLowerCase();
  return sig.includes("antigravity") || sig === "agy" || /\bagy\b/.test(sig);
}

export default class SheetPanePlus extends View {
  init(_props, cx) {
    this.hovered = false;
    this.ctxModel = "";
    this.ctxReadAt = 0;
    this.ctxReading = false;
    if (checking()) return;
    cx.timer.every(1000, cx => this.tick(cx));
  }

  tick(cx) {
    const paneId = props()?.pane;
    const p = panes().find(x => x.pane === paneId);
    if (!p) return;

    // 1. Read live agy model from statusLine bridge file when available.
    if (isAgyPane(p) && p.terminal && !p.terminal.includes("/") && !this.ctxReading && Date.now() - this.ctxReadAt >= 2000) {
      this.ctxReadAt = Date.now();
      this.ctxReading = true;
      const term = p.terminal;
      cx.spawn(async cx => {
        try {
          const raw = await readTextFile(`${CTX_DIR}/${term}.json`);
          const parsed = raw ? JSON.parse(raw) : null;
          const next = parsed?.model ? String(parsed.model) : "";
          if (next !== this.ctxModel) { this.ctxModel = next; cx.notify(); }
        } catch {} finally { this.ctxReading = false; }
      });
    }

    // 2. Drain queued model switch once this pane finishes its turn.
    const q = shared(QUEUE_KEY);
    const req = q?.[paneId];
    if (!req || QUEUE_LOCK.has(paneId)) return;
    if (p.status === "working" || p.status === "blocked") return;

    QUEUE_LOCK.add(paneId);
    const nextQ = { ...q };
    delete nextQ[paneId];
    setShared(QUEUE_KEY, nextQ);
    cx.spawn(async cx => {
      try {
        const r = await hc(["send", req.terminal, req.cmd]);
        if (r.code === 0 && req.id) {
          setShared(LAST_KEY, { ...(shared(LAST_KEY) ?? {}), [req.terminal]: req.label });
          notify({ title: "Model switched", body: req.label, level: "success", timeout: 1800 });
        } else if (r.code !== 0) {
          notify({ title: "Queued model switch failed", body: (r.stderr || `exit ${r.code}`).slice(0, 120), level: "error" });
        }
      } catch (e) {
        notify({ title: "Queued model switch failed", body: String(e).slice(0, 120), level: "error" });
      } finally {
        QUEUE_LOCK.delete(paneId);
        cx.notify();
      }
    });
  }

  button(t, id, iconName, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(14));
  }

  modelPill(p, t) {
    if (!p.program?.agent || !p.terminal) return null;
    const queued = shared(QUEUE_KEY)?.[p.pane];
    const last = shared(LAST_KEY)?.[p.terminal];
    const label = queued ? `→ ${queued.label}` : (this.ctxModel || last || "Model");
    const shortcut = formatSwitcherKey();
    const tip = queued
      ? `Queued switch to ${queued.label} after turn (click to cancel)`
      : `Switch model (${label})${shortcut ? ` · ${shortcut}` : ""}`;

    return h_flex()
      .id(`ph-model-${p.pane}`)
      .h(20)
      .px(7)
      .gap(4)
      .flex_none()
      .items_center()
      .rounded(5)
      .border_1()
      .border_color(queued ? t.accent : t.border)
      .bg(queued ? t.accent + "22" : t.hover)
      .text_size(11)
      .text_color(queued ? t.accent : t.muted)
      .cursor_pointer()
      .hover(s => s.bg(t.selected).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (queued) {
          const nextQ = { ...(shared(QUEUE_KEY) ?? {}) };
          delete nextQ[p.pane];
          setShared(QUEUE_KEY, nextQ);
          cx.notify();
          return;
        }
        openOverlay({
          mod: "model-switcher",
          kind: "popup",
          at: "top",
          width: 440,
          height: 470,
          props: { pane: p.pane, terminal: p.terminal },
        });
      })
      .child(div().max_w(165).truncate().child(label))
      .when(!queued && Boolean(shortcut), el => el.child(
        div().px(4).rounded(3).bg(t.background + "80").text_size(9.5).text_color(t.dim).flex_none().child(shortcut),
      ))
      .when(!queued, el => el.child(svg("mods/workspace-chrome/chevron-down.svg").size(10).flex_none().text_color(t.dim)));
  }

  promptButton(p, t) {
    if (!p.terminal) return null;
    return h_flex()
      .id(`ph-prompt-${p.pane}`)
      .size(20)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(this.hovered || p.focused ? t.muted : t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .tooltip("打开多行 Prompt 编辑器 (⌥⌘G)")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openOverlay({
          mod: "prompt-editor",
          kind: "dialog",
          width: 0.68,
          height: 420,
          modal: true,
          props: { targetPane: p.pane, terminal: p.terminal },
        });
      })
      .child(svg("mods/workspace-chrome/square-pen.svg").size(12));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const term = p.terminal ? terminals().find(x => x.address === p.terminal) : null;
    const fg = term?.foreground?.name && !/^(?:zsh|bash|sh|fish|nu|nushell|pwsh|powershell|login)$/i.test(term.foreground.name)
      ? term.foreground.name.replace(/^.*\//, "") : null;
    const autoTopic = shared("autoTitle.tabs")?.[p.tab];
    const baseName = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const name = !p.name && autoTopic && autoTopic !== baseName
      ? `${p.program?.name || baseName} · ${autoTopic}`
      : !p.name && fg && fg.toLowerCase() !== baseName.toLowerCase()
        ? `${baseName} · ${fg}`
        : baseName;
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const pill = this.modelPill(p, t);

    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(Boolean(pill), el => el.child(pill))
      .when(Boolean(p.terminal), el => el.child(this.promptButton(p, t)))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().text_color(t.dim).child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}

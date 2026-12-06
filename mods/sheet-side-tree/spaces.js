// Workspace spaces adapted from Herdr's shipped spaces mod. Worktrees sit under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, spaces, machines, panes, focused, run, openOverlay, exec, hc, shared, setShared, setAgentOrder, terminalRows, watchFolder, window, checking, layoutOptions, writeTextFile } from "herdr";
import { agentDuration, buildResumeArgv, defaultRunForTool, extractLastLine, extractSummary, isAutoApproveEnabled, matchesTokens, sortSpaceAgents, withAutoApprove } from "./utils.js";
import { HandoffManager } from "./handoff.js";

const cleanAgentTitle = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();
const AGENT_RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const SNAP_TTL = 30 * 86400000;

const SHELL_NAME_RE = /^(?:zsh|bash|sh|fish|nu|nushell|pwsh|powershell|dash|ksh|tcsh|csh|elvish|xonsh|cmd|login)$/i;

function knownAgentList() {
  const seen = new Set();
  const out = [];
  for (const k of Object.values(shared("new-menu.agents") ?? {}).flat()) {
    const key = (k?.key || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(k);
  }
  return out;
}

function findRunForAgent(a) {
  const key = (a.app || a.program?.key || "").toLowerCase();
  const matched = knownAgentList().find(k => k.key.toLowerCase() === key || k.name?.toLowerCase() === (a.program?.name ?? "").toLowerCase());
  if (Array.isArray(matched?.run) && matched.run.length) return matched.run;
  return defaultRunForTool(key);
}

// Detect agents/programs running in panes that don't emit OSC 7501 status (e.g., Hermes, Gemini, custom CLIs).
function detectLivePaneProgram(lead, term) {
  const fgName = (term?.foreground?.name || "").trim();
  const fgIsShell = Boolean(fgName) && SHELL_NAME_RE.test(fgName);
  const runningNonShell = Boolean(lead?.program && !lead.program.shell) || (Boolean(fgName) && !fgIsShell);
  const allKnown = knownAgentList();

  if (lead?.program?.agent) {
    const key = (lead.program.key || "").toLowerCase();
    const matched = allKnown.find(k => k.key.toLowerCase() === key);
    return { program: lead.program, run: matched?.run ?? defaultRunForTool(key), isAgent: true };
  }

  if (runningNonShell) {
    const baseOf = s => String(s || "").trim().split(/[\\/]/).pop().toLowerCase();
    const exactCmds = new Set([
      baseOf(lead?.program?.key),
      baseOf(fgName),
      ...(Array.isArray(term?.argv) ? term.argv.slice(-2).map(baseOf) : []),
    ].filter(Boolean));
    const exactMatched = allKnown.find(k => {
      const key = k.key.toLowerCase();
      const bin = baseOf(k.run?.[0]);
      return exactCmds.has(key) || (bin && exactCmds.has(bin));
    });
    const fgArgv = Array.isArray(term?.foreground?.argv) ? term.foreground.argv.join(" ").slice(0, 500).toLowerCase() : "";
    const matched = exactMatched ?? allKnown.find(k => {
      const tokens = [k.key, k.run?.[0]].filter(Boolean).map(s => String(s).toLowerCase()).filter(t => t.length > 2 && t !== "agent");
      return tokens.some(tok => new RegExp(`(?:^|[^a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`).test(fgArgv));
    });
    if (matched) {
      return {
        program: { key: matched.key, name: matched.name, icon: matched.icon, tint: Boolean(matched.tint), shell: false, agent: true },
        run: Array.isArray(matched.run) && matched.run.length ? matched.run : defaultRunForTool(matched.key),
        isAgent: true,
      };
    }
    if (lead?.program && !lead.program.shell) {
      return { program: lead.program, run: null, isAgent: false };
    }
    if (fgName) {
      return {
        program: { key: fgName.toLowerCase(), name: fgName, icon: null, tint: true, shell: false, agent: false },
        run: null,
        isAgent: false,
      };
    }
  }
  return null;
}

function resumeCommandFor(a, term) {
  const key = (a.app || a.program?.key || "").toLowerCase();
  const runArgv = findRunForAgent(a);
  const fg = Array.isArray(term?.foreground?.argv) ? term.foreground.argv.join(" ") : "";
  const autoApprove = isAutoApproveEnabled() || /--dangerously-skip-permissions|--dangerously-bypass-approvals-and-sandbox|--yolo/i.test(fg);
  const argv = buildResumeArgv({ programKey: key, run: runArgv }, autoApprove);
  return Array.isArray(argv) && argv.length ? argv.join(" ") : (key || null);
}

function sameSnap(a, b) {
  return Boolean(a && b)
    && a.app === b.app
    && a.name === b.name
    && a.icon === b.icon
    && a.tint === b.tint
    && a.title === b.title
    && a.cmd === b.cmd;
}

function agentIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function agentStatusMark(t, status, unreadDone = false) {
  if (status === "blocked") {
    return h_flex().h(18).px(5).flex_none().items_center().justify_center().rounded_full()
      .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().child("!");
  }
  if (status === "done" && unreadDone) {
    return h_flex().h(17).px(6).gap(3).flex_none().items_center().justify_center().rounded_full()
      .bg(t.done + "24").text_color(t.done).text_size(10).font_semibold()
      .child(svg("mods/workspace-chrome/check.svg").size(10).flex_none())
      .child("Done");
  }
  const slot = h_flex().w(15).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(1200));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.done)) : slot;
}

function treeConnector(t, last, working = false, rowH = 32) {
  const mid = Math.round(rowH / 2);
  const lineColor = working ? t.working + "40" : t.input;
  const arc = div()
    .absolute()
    .left(0)
    .top(-2)
    .w(11)
    .h(mid + 2)
    .border_l(1.5)
    .border_b(1.5)
    .rounded_bl(6)
    .border_color(lineColor);

  const box = div()
    .relative()
    .w(13)
    .h(rowH)
    .mr(3)
    .flex_none()
    .when(!last, el => el.child(div().absolute().left(0).top(-2).bottom(-2).w(1.5).bg(t.input)))
    .child(arc);

  if (!working) return box;

  // Breathing luminous curve over the dimmed base track.
  const glowArc = div()
    .absolute()
    .left(0)
    .top(-2)
    .w(11)
    .h(mid + 2)
    .border_l(1.5)
    .border_b(1.5)
    .rounded_bl(6)
    .border_color(t.working)
    .loop("opacity", { from: 0.15, to: 0.72, period: 1500, easing: "ease-in-out" });

  // Vertical glowing drop with bright core gliding down the stem into the curve.
  const vDrop = v_flex()
    .absolute()
    .left(-0.5)
    .w(2.5)
    .h(6)
    .items_center()
    .justify_end()
    .rounded_full()
    .bg(t.working)
    .loop("top", { from: -2, to: Math.max(2, mid - 9), period: 1350, easing: "ease-in-out" })
    .child(div().w(1.5).h(2.5).mb(0.5).rounded_full().bg(t.foreground));

  // Horizontal comet streak with bright leading spark gliding toward the active agent.
  const hComet = h_flex()
    .absolute()
    .top(mid - 2)
    .w(5.5)
    .h(2.5)
    .items_center()
    .justify_end()
    .rounded_full()
    .bg(t.working)
    .loop("left", { from: 3, to: 7, period: 1350, easing: "ease-in-out" })
    .child(div().w(2).h(1.5).mr(0.5).rounded_full().bg(t.foreground));

  // Concentric luminous beacon right at the branch tip.
  const tipHalo = div()
    .absolute()
    .left(7)
    .top(mid - 4.75)
    .size(8)
    .rounded_full()
    .bg(t.working + "66")
    .loop("opacity", { from: 0.15, to: 0.95, period: 1350, easing: "ease-in-out" });

  const tipCore = div()
    .absolute()
    .left(9.25)
    .top(mid - 2.5)
    .size(3.5)
    .rounded_full()
    .bg(t.foreground)
    .border(1)
    .border_color(t.working)
    .loop("opacity", { from: 0.55, to: 1.0, period: 1350, easing: "ease-in-out" });

  return box
    .child(glowArc)
    .child(vDrop)
    .child(hComet)
    .child(tipHalo)
    .child(tipCore);
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
export const markFill = (t, color) => lettersOn() && STRONG[color ?? DEFAULT_COLOR] || colorFill(t, color);
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const letterMark = (name, fill, size, text) => h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold()
  // White on the strong colors; on a custom color, whichever of white or near-black reads better.
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const colorFill = (t, color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
  ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

export class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    try { this.foldedSpaces = new Set(JSON.parse(localStorage.getItem("spacesTree.folded") ?? "[]")); } catch { this.foldedSpaces = new Set(); }
    try { this.settledOpen = new Set(JSON.parse(localStorage.getItem("spacesTree.settledOpen") ?? "[]")); } catch { this.settledOpen = new Set(); }
    try {
      const savedOrder = JSON.parse(localStorage.getItem("spacesTree.agentOrder") ?? "{}");
      this.agentOrder = savedOrder && typeof savedOrder === "object" && !Array.isArray(savedOrder) ? savedOrder : {};
    } catch { this.agentOrder = {}; }
    try {
      const savedLast = JSON.parse(localStorage.getItem("spacesTree.lastAgent") ?? "{}");
      this.lastAgent = savedLast && typeof savedLast === "object" && !Array.isArray(savedLast) ? savedLast : {};
    } catch { this.lastAgent = {}; }
    try {
      const savedHistory = JSON.parse(localStorage.getItem("spacesTree.history") ?? "{}");
      this.history = savedHistory && typeof savedHistory === "object" && !Array.isArray(savedHistory) ? savedHistory : {};
    } catch { this.history = {}; }
    this.resuming = new Set();
    this.dragAgent = null;
    this.overAgent = null;
    this.overAgentPos = null;
    this.agentDragStart = null;
    this.agentDragging = false;
    this.spaceDragStart = null;
    this.spaceDragging = false;
    this.spaceDoubleClicked = false;
    this.seenDone = new Set();
    this.hoveredSpace = null;
    this.hoveredAgent = null;
    this.armedRemove = null;
    this.statusCounts = { blocked: 0, working: 0, done: 0 };
    this.navTargets = [];
    this.notice = null;
    this.lastHandoffId = null;
    this.lastExportId = null;
    this.lastHistoryActionId = null;
    this.lastRenameId = null;
    this.lineCache = new Map();
    this.lineInflight = new Set();
    this.pendingSnippets = new Map();
    this.blockedQueue = [];
    this.blockedCursor = 0;
    this.purged = new Map(); // pane/address -> timestamp; prevents re-snapshotting during teardown
    this.handoffs = new HandoffManager(cx => cx?.notify(), (msg, cx) => this.showNotice(msg, cx));
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  checkNew(cx) {
    const req = shared("sheet-side-tree.handoff");
    if (req?.id && req.id !== this.lastHandoffId) {
      this.lastHandoffId = req.id;
      setShared("sheet-side-tree.handoff", null);
      this.executeHandoff(req, cx);
    }
    const exp = shared("sheet-side-tree.export");
    if (exp?.id && exp.id !== this.lastExportId) {
      this.lastExportId = exp.id;
      setShared("sheet-side-tree.export", null);
      this.executeExport(exp, cx);
    }
    const histAct = shared("sheet-side-tree.historyAction");
    if (histAct?.id && histAct.id !== this.lastHistoryActionId) {
      this.lastHistoryActionId = histAct.id;
      setShared("sheet-side-tree.historyAction", null);
      if (histAct.kind === "remove") this.removeHistory(histAct.space, histAct.entryId, cx, histAct);
      else if (histAct.kind === "purge") this.purgeAgent(histAct, cx);
      else if (histAct.kind === "clear") this.clearHistory(histAct.space, cx);
    }
    const ren = shared("sheet-side-tree.syncRename");
    if (ren?.id && ren.id !== this.lastRenameId) {
      this.lastRenameId = ren.id;
      setShared("sheet-side-tree.syncRename", null);
      this.executeSyncRename(ren, cx);
    }
    this.drainSnippets(cx);
    this.handoffs.tick(cx);
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  getSnippet(address, status, seq, report) {
    if (status !== "blocked" && status !== "done") return "";
    if (typeof report === "string" && report.trim()) {
      const fromReport = extractLastLine(report);
      if (fromReport) return fromReport;
    }
    const sig = `${status}:${seq ?? 0}`;
    const cached = this.lineCache.get(address);
    try {
      const head = terminalRows(address, 0, 1);
      if (head && head.total > 0) {
        const from = Math.max(0, head.total - 20);
        const view = terminalRows(address, from, head.total - from);
        if (view?.rows?.length) {
          const text = view.rows.map(r => r.cells.map(c => c.text).join("")).join("\n");
          const line = extractLastLine(text);
          if (line) {
            this.lineCache.set(address, { sig, line, at: Date.now() });
            return line;
          }
        }
      }
    } catch {}
    if (!checking() && (!cached || (cached.sig !== sig && Date.now() - cached.at > 3000))) {
      this.pendingSnippets.set(address, sig);
    }
    return cached?.line ?? "";
  }

  drainSnippets(cx) {
    if (checking() || !this.pendingSnippets.size) return;
    const entries = [...this.pendingSnippets.entries()];
    this.pendingSnippets.clear();
    for (const [address, sig] of entries) {
      if (this.lineInflight.has(address)) continue;
      const cached = this.lineCache.get(address);
      if (cached && cached.sig === sig) continue;
      if (cached && Date.now() - cached.at < 3000) continue;
      this.lineInflight.add(address);
      cx.spawn(async cx => {
        try {
          const res = await hc(["read", address, "--lines", "18"]);
          if (res.code === 0) {
            const line = extractLastLine(res.stdout);
            this.lineCache.set(address, { sig, line, at: Date.now() });
            if (line) cx.notify();
          } else {
            this.lineCache.set(address, { sig, line: cached?.line ?? "", at: Date.now() });
          }
        } catch {
          this.lineCache.set(address, { sig, line: cached?.line ?? "", at: Date.now() });
        } finally {
          this.lineInflight.delete(address);
        }
      });
    }
  }

  nextBlockedTarget() {
    const q = this.blockedQueue;
    if (!q.length) return null;
    const f = focused();
    const curIdx = q.findIndex(item => item.address === f?.agent || (item.pane && item.pane === f?.pane));
    const idx = curIdx >= 0 ? (curIdx + 1) % q.length : this.blockedCursor % q.length;
    return { item: q[idx], idx };
  }

  jumpNextBlocked() {
    const next = this.nextBlockedTarget();
    if (!next) return false;
    this.blockedCursor = (next.idx + 1) % this.blockedQueue.length;
    const t = next.item;
    if (t.spaceId && this.foldedSpaces.has(t.spaceId)) {
      this.foldedSpaces.delete(t.spaceId);
      this.save("spacesTree.folded", [...this.foldedSpaces]);
    }
    if (t.hasPane && t.pane) run("pane.focus", { pane: t.pane });
    else run("terminal.peek", { terminal: t.address });
    return true;
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  showNotice(text, cx) {
    this.notice = text;
    cx.notify();
    cx.timer.after(2600, cx => {
      if (this.notice === text) {
        this.notice = null;
        cx.notify();
      }
    });
  }

  executeSyncRename(req, cx) {
    const name = (req.name ?? "").trim();
    if (!name) return;
    let dirty = false;
    if (req.pane && this.lastAgent[req.pane]) {
      this.lastAgent[req.pane] = { ...this.lastAgent[req.pane], title: name, at: Date.now() };
      dirty = true;
    }
    if (req.tab && this.lastAgent[req.tab]) {
      this.lastAgent[req.tab] = { ...this.lastAgent[req.tab], title: name, at: Date.now() };
      dirty = true;
    }
    if (dirty) this.save("spacesTree.lastAgent", this.lastAgent);

    const a = req.address && agents().find(x => x.address === req.address);
    if (!a) return;
    const key = (a.app || a.program?.key || "").toLowerCase();
    // Session-name slash command per agent: Claude / Antigravity use /rename, pi uses /name.
    const slash = key.includes("antigravity") || key === "agy" || key.includes("claude") ? "/rename" : key === "pi" ? "/name" : null;
    if (!slash) return;
    if (a.status === "working" || a.status === "blocked") {
      this.showNotice("Agent 忙碌中，仅更新了边栏名称", cx);
      return;
    }
    cx.spawn(async cx => {
      try {
        const res = await hc(["send", a.address, `${slash} ${name}`]);
        if (res.code === 0) this.showNotice(`已同步重命名会话：${name}`, cx);
      } catch {}
    });
  }

  resumeShell(item, cx) {
    const snap = item.snap;
    const argv = buildResumeArgv({ programKey: snap?.app, run: snap?.run }, isAutoApproveEnabled());
    const cmd = Array.isArray(argv) && argv.length ? argv.join(" ") : snap?.cmd;
    if (!item.terminal || !cmd || this.resuming.has(item.pane)) return;
    this.resuming.add(item.pane);
    run("pane.focus", { pane: item.pane });
    this.showNotice(`Resuming ${snap?.name || "agent"}…`, cx);
    cx.spawn(async cx => {
      try {
        const res = await hc(["send", item.terminal, cmd]);
        if (res.code !== 0) this.showNotice(`Resume failed (${res.code})`, cx);
      } catch {
        this.showNotice("Resume failed", cx);
      } finally {
        cx.timer.after(2500, cx => {
          this.resuming.delete(item.pane);
          cx.notify();
        });
      }
    });
  }

  dropLastAgent(pane, tab) {
    let dirty = false;
    if (pane && pane in this.lastAgent) { delete this.lastAgent[pane]; dirty = true; }
    if (tab && tab in this.lastAgent) { delete this.lastAgent[tab]; dirty = true; }
    if (dirty) this.save("spacesTree.lastAgent", this.lastAgent);
  }

  removeHistory(spaceId, entryId, cx, extra = null) {
    const list = this.history[spaceId];
    if (Array.isArray(list)) {
      const next = list.filter(item => item.id !== entryId
        && !(extra?.address && item.address === extra.address)
        && !(extra?.pane && item.pane === extra.pane));
      if (next.length) this.history[spaceId] = next;
      else delete this.history[spaceId];
      this.save("spacesTree.history", this.history);
    }
    this.dropLastAgent(extra?.pane, extra?.tab);
    if (cx) cx.notify();
  }

  purgeAgent(req, cx) {
    const now = Date.now();
    for (const [k, ts] of this.purged) if (now - ts > 5000) this.purged.delete(k);
    if (req.address) this.purged.set(req.address, now);
    if (req.pane) this.purged.set(req.pane, now);
    this.removeHistory(req.space, `${req.space}:${req.address}`, cx, req);
  }

  clearHistory(spaceId, cx) {
    const sp = spaces().find(s => s.id === spaceId);
    let dirty = false;
    for (const tab of sp?.tabs ?? []) {
      if (tab.id in this.lastAgent) { delete this.lastAgent[tab.id]; dirty = true; }
    }
    for (const p of panes()) {
      if (sp?.tabs?.some(t => t.id === p.tab) && p.pane in this.lastAgent) {
        delete this.lastAgent[p.pane];
        dirty = true;
      }
    }
    if (dirty) this.save("spacesTree.lastAgent", this.lastAgent);
    if (spaceId in this.history) {
      delete this.history[spaceId];
      this.save("spacesTree.history", this.history);
    }
    if (cx) cx.notify();
  }

  resumeHistory(space, entry, cx) {
    const argv = buildResumeArgv(entry, isAutoApproveEnabled());
    this.removeHistory(space.id, entry.id, cx);
    run("tab.new", {
      space: space.id,
      ...(entry.cwd ? { folder: entry.cwd } : {}),
      ...(entry.title ? { name: entry.title } : {}),
      ...(argv ? { argv } : {}),
      focus: true,
    });
  }

  historyMenu(w, entry) {
    openOverlay({
      mod: "sheet-side-tree",
      kind: "popup",
      width: 236,
      height: 240,
      props: { menu: "history", space: w.id, entry },
    });
  }

  executeHandoff(req, cx) {
    this.handoffs.enqueue(req, cx);
  }

  executeExport(req, cx) {
    cx.spawn(async cx => {
      const space = spaces().find(s => s.id === req.space);
      const allPanes = panes();
      const cwd = allPanes.find(p => p.pane === req.pane || p.terminal === req.address)?.cwd
        || (space ? place(space, allPanes) : "");

      let snippet = "";
      try {
        const res = await hc(["read", "--lines", "120", req.address]);
        if (res.code === 0 && res.stdout) snippet = extractSummary(res.stdout);
      } catch {}

      const now = new Date();
      const pad = n => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const fromLabel = [req.title, req.program].filter(Boolean).join(" / ") || req.address;
      const md = [
        `# Session Handoff: ${fromLabel}`,
        "",
        `- **Time**: ${now.toLocaleString()}`,
        ...(space ? [`- **Space**: ${space.name}`] : []),
        ...(cwd ? [`- **Directory**: \`${cwd}\``] : []),
        "",
        "## Recent Context",
        "",
        "```text",
        snippet || "(No terminal output captured)",
        "```",
        "",
      ].join("\n");

      if (req.mode === "clipboard" || !cwd || space?.machine) {
        cx.write_to_clipboard(md);
        this.showNotice(req.mode === "clipboard" ? "Copied summary to clipboard" : "Copied summary (remote/no cwd)", cx);
        return;
      }

      const sep = cwd.includes("\\") ? "\\" : "/";
      const targetFile = `${cwd.replace(/[\\/]+$/, "")}${sep}handoff-${stamp}.md`;
      try {
        await writeTextFile(targetFile, md, null);
        this.showNotice(`Saved handoff-${stamp}.md`, cx);
      } catch {
        cx.write_to_clipboard(md);
        this.showNotice("Save failed; copied to clipboard", cx);
      }
    });
  }

  preferredStarterAgent(w) {
    const machineKey = w?.machine ?? "";
    const byMachine = shared("new-menu.agents") ?? {};
    const list = (byMachine[machineKey] ?? Object.values(byMachine).flat()).filter(a => a?.installed);
    if (!list.length) return null;
    let saved = "";
    try { saved = (localStorage.getItem("spacesTree.newSpaceStarter") || "").toLowerCase(); } catch {}
    if (saved && saved !== "shell") {
      const hit = list.find(a => (a.key || "").toLowerCase() === saved || (a.name || "").toLowerCase() === saved);
      if (hit) return hit;
    }
    return list[0];
  }

  quickLaunchAgent(w) {
    const starter = this.preferredStarterAgent(w);
    if (!starter) {
      run("tab.new", { space: w.id });
      return;
    }
    const argv = withAutoApprove(starter.run, starter.key, isAutoApproveEnabled());
    run("tab.new", argv ? { space: w.id, argv } : { space: w.id });
  }

  isRemoveArmed(key) {
    return Boolean(key && this.armedRemove && this.armedRemove.key === key && Date.now() - this.armedRemove.at < 3000);
  }

  armRemove(key, cx) {
    if (!key) return;
    const at = Date.now();
    this.armedRemove = { key, at };
    cx?.notify();
    if (!checking() && cx?.timer) {
      cx.timer.after(2600, c => {
        if (this.armedRemove?.key === key && this.armedRemove?.at === at) {
          this.armedRemove = null;
          c?.notify();
        }
      });
    }
  }

  closeAndRemoveSession({ spaceId, address, pane, tab }, cx) {
    this.armedRemove = null;
    this.purgeAgent({ space: spaceId, address, pane, tab }, cx);
    if (pane) run("pane.close", { pane });
    else if (address) run("terminal.kill", { terminal: address });
  }

  quickRemoveButton(t, { id, key, spaceId, address = null, pane = null, tab = null, isSub = false, isHistory = false, entryId = null }) {
    const size = isSub ? 17 : 18;
    const stop = (_e, cx) => cx.stop_propagation();
    if (isHistory) {
      return h_flex()
        .id(`quick-remove-${id}`)
        .size(size)
        .rounded(4)
        .flex_none()
        .items_center()
        .justify_center()
        .text_color(t.dim)
        .cursor_pointer()
        .hover(s => s.bg(t.blocked + "22").text_color(t.blocked))
        .tooltip("从历史记录移除")
        .on_mouse_down("left", stop)
        .on_mouse_up("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.removeHistory(spaceId, entryId, cx);
        })
        .child(svg("mods/workspace-chrome/x.svg").size(11).flex_none());
    }

    const armed = this.isRemoveArmed(key);
    if (armed) {
      return h_flex()
        .id(`quick-remove-confirm-${id}`)
        .h(size)
        .px(5)
        .gap(3)
        .rounded(4)
        .flex_none()
        .items_center()
        .justify_center()
        .bg(t.blocked + "28")
        .border_1()
        .border_color(t.blocked + "66")
        .text_size(10)
        .font_semibold()
        .text_color(t.blocked)
        .cursor_pointer()
        .loop("opacity", { from: 0.72, to: 1, period: 900, easing: "ease-in-out" })
        .hover(s => s.bg(t.blocked + "40"))
        .tooltip("再次点击确认关闭并移除此会话")
        .on_mouse_down("left", stop)
        .on_mouse_up("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.closeAndRemoveSession({ spaceId, address, pane, tab }, cx);
        })
        .child(svg("mods/workspace-chrome/x.svg").size(9.5).flex_none())
        .child("移除");
    }

    return h_flex()
      .id(`quick-remove-${id}`)
      .size(size)
      .rounded(4)
      .flex_none()
      .items_center()
      .justify_center()
      .text_color(t.dim)
      .cursor_pointer()
      .hover(s => s.bg(t.blocked + "22").text_color(t.blocked))
      .tooltip("关闭并移除会话（连击确认，⌥+点击直接移除）")
      .on_mouse_down("left", stop)
      .on_mouse_up("left", stop)
      .on_click((e, cx) => {
        cx.stop_propagation();
        if (e?.modifiers?.alt) {
          this.closeAndRemoveSession({ spaceId, address, pane, tab }, cx);
          return;
        }
        this.armRemove(key, cx);
      })
      .child(svg("mods/workspace-chrome/x.svg").size(isSub ? 10 : 11).flex_none());
  }

  quickActions(t, { id, key = id, space, address, pane, tab, title, program = "", pinned = false, hasPane = true, isSub = false, isSettled = false, canSettle = true, canHandoff = true }) {
    const armed = this.isRemoveArmed(key);
    const openHandoff = () => this.agentMenu(space, {
      address,
      pane,
      tab,
      title,
      program,
      pinned,
      hasPane,
      isSub,
      subview: "handoff",
    });
    return h_flex().flex_none().gap(2).items_center()
      .when(!armed && canHandoff, box => box.child(
        h_flex()
          .id(`quick-handoff-${id}`)
          .size(isSub ? 17 : 18)
          .rounded(4)
          .items_center()
          .justify_center()
          .text_color(t.dim)
          .cursor_pointer()
          .hover(s => s.bg(t.selected).text_color(t.accent))
          .tooltip("Hand off to another agent")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); openHandoff(); })
          .child(svg("mods/workspace-chrome/panel-right.svg").size(isSub ? 11 : 12).flex_none()),
      ))
      .when(!armed && !isSub && canSettle && Boolean(tab), box => box.child(
        h_flex()
          .id(`quick-settle-${id}`)
          .size(18)
          .rounded(4)
          .items_center()
          .justify_center()
          .text_color(isSettled ? t.accent : t.dim)
          .cursor_pointer()
          .hover(s => s.bg(t.selected).text_color(t.foreground))
          .tooltip(isSettled ? "Unsettle (restore to active)" : "Settle (fold away)")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            run(isSettled ? "tab.unsettle" : "tab.settle", { id: tab });
          })
          .child(svg("mods/workspace-chrome/archive.svg").size(12).flex_none()),
      ))
      .child(this.quickRemoveButton(t, {
        id,
        key,
        spaceId: space?.id ?? null,
        address,
        pane: hasPane ? pane : null,
        tab,
        isSub,
      }));
  }

  menu(w) {
    openOverlay({ mod: "sheet-side-tree", kind: "popup", width: 224, height: 360, props: { menu: "space", space: w.id } });
  }

  setSpaceFolded(spaceId, folded) {
    if (!spaceId) return;
    if (folded) this.foldedSpaces.add(spaceId);
    else this.foldedSpaces.delete(spaceId);
    this.save("spacesTree.folded", [...this.foldedSpaces]);
  }

  agentMenu(w, target) {
    openOverlay({
      mod: "sheet-side-tree",
      kind: "popup",
      width: 268,
      height: 390,
      props: { menu: "agent", space: w.id, ...target },
    });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      return { w, i, g: this.git[key] ?? null };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors, query = "", navIndex = -1, statusFilter = null) {
    const rows = this.ordered(sp, ms);
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const agentTree = this.buildAgentTree(sp);
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hasTextFilter = tokens.length > 0;
    const hasStatusFilter = Boolean(statusFilter);
    const filtering = hasTextFilter || hasStatusFilter;
    this.navTargets = [];
    const spaceMap = new Map(sp.map(s => [s.id, s]));

    // Count live statuses across visible spaces before filtering so status pills stay accurate.
    const counts = { blocked: 0, working: 0, done: 0 };
    for (const r of rows) {
      for (const a of agentTree.bySpace.get(r.w.id) ?? []) {
        if (a.status === "blocked") counts.blocked += 1;
        else if (a.status === "working") counts.working += 1;
        else if (a.status === "done") counts.done += 1;
        for (const k of agentTree.helpers.get(a.address) ?? []) {
          if (k.status === "blocked") counts.blocked += 1;
          else if (k.status === "working") counts.working += 1;
          else if (k.status === "done") counts.done += 1;
        }
      }
      for (const a of agentTree.settledBySpace.get(r.w.id) ?? []) {
        if (a.status === "blocked") counts.blocked += 1;
        else if (a.status === "working") counts.working += 1;
        else if (a.status === "done") counts.done += 1;
      }
    }
    this.statusCounts = counts;

    const agentSearchText = (a, w) => {
      const title = agentTree.labels.get(a.address) || a.program?.name || "";
      const st = a.status === "blocked" ? "blocked needs you" : (a.status || "");
      return `${w?.name ?? ""} ${title} ${a.program?.name ?? ""} ${st}`;
    };

    const agentMatchesStatus = (a) => !hasStatusFilter
      || a.status === statusFilter
      || (agentTree.helpers.get(a.address) ?? []).some(k => k.status === statusFilter);

    const shellSearchText = (sh, w) => sh.live
      ? `${w?.name ?? ""} ${sh.paneName ?? ""} ${sh.tabName ?? ""} ${sh.liveProgram?.name ?? ""} ${sh.liveProgram?.key ?? ""} live`
      : `${w?.name ?? ""} ${sh.tabName ?? ""} ${sh.snap?.title ?? ""} ${sh.snap?.name ?? ""} history offline`;
    const historySearchText = (h, w) => `${w?.name ?? ""} ${h.title ?? ""} ${h.programName ?? ""} ${h.cwd ?? ""} history offline`;

    const drawItems = r => {
      const fill = markFill(t, colors[r.w.id]);
      if (collapsed) return [this.compact(r, t, fill)];
      const navStart = this.navTargets.length;
      const allSpaceAgents = agentTree.bySpace.get(r.w.id) ?? [];
      const allSpaceSettled = agentTree.settledBySpace.get(r.w.id) ?? [];
      const allSpaceShells = agentTree.shellsBySpace.get(r.w.id) ?? [];
      const allSpaceSettledShells = agentTree.settledShellsBySpace.get(r.w.id) ?? [];
      const allSpaceHistory = agentTree.historyBySpace.get(r.w.id) ?? [];
      const spaceHit = hasTextFilter && matchesTokens(`${r.w.name} ${r.g?.name ?? ""} ${r.g?.branch ?? ""}`, tokens);
      const textHit = (a) => !hasTextFilter || spaceHit || matchesTokens(agentSearchText(a, r.w), tokens);
      const visibleAgents = allSpaceAgents.filter(a => agentMatchesStatus(a) && textHit(a));
      const visibleSettled = allSpaceSettled.filter(a => agentMatchesStatus(a) && textHit(a));
      const visibleShells = hasStatusFilter
        ? []
        : (!hasTextFilter || spaceHit ? allSpaceShells : allSpaceShells.filter(sh => matchesTokens(shellSearchText(sh, r.w), tokens)));
      const visibleSettledShells = hasStatusFilter
        ? []
        : (!hasTextFilter || spaceHit ? allSpaceSettledShells : allSpaceSettledShells.filter(sh => matchesTokens(shellSearchText(sh, r.w), tokens)));
      const visibleHistory = hasStatusFilter
        ? []
        : (!hasTextFilter || spaceHit ? allSpaceHistory : allSpaceHistory.filter(h => matchesTokens(historySearchText(h, r.w), tokens)));
      if (filtering && !spaceHit && !visibleAgents.length && !visibleSettled.length && !visibleShells.length && !visibleSettledShells.length && !visibleHistory.length) return [];
      if (hasStatusFilter && !visibleAgents.length && !visibleSettled.length) return [];

      const navKey = `space:${r.w.id}`;
      const spaceNavIdx = this.navTargets.push({ kind: "space", id: r.w.id, key: navKey, rowIdx: 0 }) - 1;
      const hasFocusedAgent = [...visibleAgents, ...visibleSettled].some(a =>
        a.focused || (agentTree.helpers.get(a.address) ?? []).some(k => k.terminal.address === agentTree.shownAgent)
      ) || visibleShells.some(sh => sh.focused);
      const allChildren = [...visibleAgents, ...visibleSettled, ...visibleShells, ...visibleSettledShells, ...visibleHistory];
      const spaceRow = this.row(r, t, fill, fromIndex, sp, allChildren, hasFocusedAgent, filtering, spaceNavIdx === navIndex);
      if (!allChildren.length || (!filtering && this.foldedSpaces.has(r.w.id))) return [spaceRow, div().h(4).flex_none()];
      const settledShown = filtering || this.settledOpen.has(r.w.id);
      const hasAfterAgents = visibleSettled.length > 0 || visibleSettledShells.length > 0 || visibleShells.length > 0 || visibleHistory.length > 0;
      const hasAfterSettled = visibleShells.length > 0 || visibleHistory.length > 0;

      const out = [spaceRow];
      const pushTracked = (rowsArr, idxStart) => {
        for (let k = idxStart; k < this.navTargets.length; k++) {
          if (typeof this.navTargets[k].localRowIdx === "number") {
            this.navTargets[k].rowIdx = out.length + this.navTargets[k].localRowIdx;
            delete this.navTargets[k].localRowIdx;
          }
        }
        out.push(...rowsArr);
      };

      const agStart = this.navTargets.length;
      pushTracked(this.renderSpaceAgents(r, visibleAgents, agentTree, t, navIndex, hasAfterAgents), agStart);
      const stStart = this.navTargets.length;
      pushTracked(this.renderSettledGroup(r, visibleSettled, visibleSettledShells, settledShown, agentTree, t, navIndex, hasAfterSettled), stStart);
      const shStart = this.navTargets.length;
      pushTracked(this.renderSpaceShells(r, visibleShells, t, navIndex, visibleHistory.length > 0), shStart);
      const histStart = this.navTargets.length;
      pushTracked(this.renderHistoryAgents(r, visibleHistory, t, navIndex), histStart);
      out.push(div().h(14).flex_none());
      void navStart;
      return out;
    };

    const pinnedHeader = !collapsed && !filtering && agentTree.pinnedAgents.length
      ? [
          h_flex().id("pinned-agents-head").h(24).px(8).mt(2).items_center().justify_between().text_size(11).font_medium().text_color(t.dim)
            .child("Pinned")
            .child(div().child(String(agentTree.pinnedAgents.length))),
          ...agentTree.pinnedAgents.map((a, pIdx) => {
            const node = this.renderPinnedAgent(a, spaceMap.get(a.space), agentTree, t, navIndex);
            this.navTargets[this.navTargets.length - 1].rowIdx = 1 + pIdx;
            return node;
          }),
          div().mx(8).my(4).h(1).bg(t.border).flex_none(),
        ]
      : [];
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      const items = [...pinnedHeader];
      for (const r of rows) {
        const navBefore = this.navTargets.length;
        const baseIdx = items.length;
        const rendered = drawItems(r);
        for (let k = navBefore; k < this.navTargets.length; k++) this.navTargets[k].rowIdx += baseIdx;
        if (r.w.active && rendered.length) this.activeAt = items.length;
        items.push(...rendered);
      }
      return items;
    }
    const machineNames = [null, ...remote];
    const machineItems = machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              openOverlay({ mod: "sheet-side-tree", kind: "dialog", width: 520, height: 556, props: { menu: "new-space", machine: m ?? null } });
            }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => openOverlay({ mod: "sheet-side-tree", kind: "dialog", width: 520, height: 556, props: { menu: "new-space", machine: m ?? null } }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      let countBefore = 0;
      const bodyItems = folded ? [] : (mine.length ? mine.flatMap(r => {
        const navBefore = this.navTargets.length;
        const baseIdx = pinnedHeader.length + before + 1 + guidance.length + countBefore;
        const rendered = drawItems(r);
        for (let k = navBefore; k < this.navTargets.length; k++) this.navTargets[k].rowIdx += baseIdx;
        if (r.w.active && this.activeAt < 0) this.activeAt = before + 1 + guidance.length + countBefore;
        countBefore += rendered.length;
        return rendered;
      }) : [loading(m) ? loadingRow(m) : cell(empty)]);
      const items = [cell(head), ...guidance, ...bodyItems];
      before += items.length;
      return items;
    });
    if (this.activeAt >= 0) this.activeAt += pinnedHeader.length;
    return [...pinnedHeader, ...machineItems];
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip(where).child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  jumpToNav(index) {
    const target = this.navTargets[index];
    if (!target) return false;
    if (target.kind === "agent") {
      if (target.hasPane === false) run("terminal.peek", { terminal: target.address });
      else run("pane.focus", { pane: target.pane });
      return true;
    }
    if (target.kind === "history") {
      this.resumeHistory({ id: target.space }, target.entry, null);
      return true;
    }
    if (target.kind === "space") {
      run("space.select", { id: target.id });
      return true;
    }
    return false;
  }

  buildAgentTree(sp) {
    const list = agents();
    const allTerminals = terminals();
    const allPanes = panes();
    const paneMeta = new Map(allPanes.map(p => [p.pane, p]));
    const listed = new Map(list.map(a => [a.address, a.status]));
    const families = new Map();
    for (const k of allTerminals) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const subTree = (parent, lead = []) => (families.get(parent) ?? []).flatMap((k, i, arr) => {
      const last = i === arr.length - 1;
      const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
      return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...subTree(k.address, [...lead, last ? "" : "│"])];
    });
    const helpers = new Map(list.map(a => [a.address, subTree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));

    const leads = new Map();
    for (const pane of allPanes) {
      if (!pane.terminal) continue;
      const lead = leads.get(pane.tab);
      if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
    }
    const tabs = new Map(sp.flatMap(s => s.tabs ?? []).map(tab => [tab.id, tab]));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);

    const labels = new Map();
    for (const a of list) {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      const lead = many ? a : leads.get(a.tab);
      const program = lead?.program?.name;
      const live = cleanAgentTitle(lead?.title);
      const isPath = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
      const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !isPath && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
      const title = a.pane_name || (tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "");
      labels.set(a.address, a.pane_name ? a.pane_name : (/^\d+$/.test(title) ? (a.program?.name || title) : title));
    }

    const termByAddr = new Map(allTerminals.map(x => [x.address, x]));
    const now = Date.now();
    let snapDirty = false;
    let histDirty = false;
    for (const a of list) {
      const purgedAt = this.purged.get(a.address) ?? this.purged.get(a.pane) ?? 0;
      if (purgedAt && now - purgedAt < 5000) continue;
      const runArgv = findRunForAgent(a);
      const snap = {
        app: a.app || a.program?.key || "",
        name: a.program?.name || a.app || "Agent",
        icon: a.program?.icon || null,
        tint: Boolean(a.program?.tint),
        title: labels.get(a.address) || a.program?.name || "Agent",
        run: runArgv,
        cmd: resumeCommandFor(a, termByAddr.get(a.address)),
        at: now,
      };
      if (!sameSnap(this.lastAgent[a.pane], snap)) {
        this.lastAgent[a.pane] = snap;
        snapDirty = true;
      }
      if (a.tab && !sameSnap(this.lastAgent[a.tab], snap)) {
        this.lastAgent[a.tab] = snap;
        snapDirty = true;
      }

      if (!nested.has(a.address) && a.space) {
        const meta = paneMeta.get(a.pane);
        const cwd = meta?.cwd || "";
        const entryId = `${a.space}:${a.address}`;
        const prevList = Array.isArray(this.history[a.space]) ? this.history[a.space] : [];
        const existing = prevList.find(h => h.id === entryId || (h.cwd === cwd && h.programKey === snap.app && h.title === snap.title));
        const nextEntry = {
          id: existing?.id ?? entryId,
          space: a.space,
          address: a.address,
          pane: a.pane,
          tab: a.tab,
          title: snap.title,
          programKey: snap.app,
          programName: snap.name,
          programIcon: snap.icon,
          programTint: snap.tint,
          run: runArgv,
          cwd,
          lastSeen: now,
        };
        const changed = !existing
          || existing.title !== nextEntry.title
          || existing.cwd !== nextEntry.cwd
          || existing.address !== nextEntry.address
          || (now - (existing.lastSeen ?? 0) > 60000);
        if (changed) {
          const rest = prevList.filter(h => h.id !== nextEntry.id && !(h.cwd === cwd && h.programKey === snap.app && h.title === snap.title));
          this.history[a.space] = [nextEntry, ...rest].slice(0, 6);
          histDirty = true;
        }
      }
    }
    if (snapDirty) {
      const liveKeys = new Set([
        ...allPanes.map(p => p.pane),
        ...sp.flatMap(s => (s.tabs ?? []).map(tab => tab.id)),
      ]);
      for (const [k, v] of Object.entries(this.lastAgent)) {
        if (!liveKeys.has(k) && (!v?.at || now - v.at > SNAP_TTL)) delete this.lastAgent[k];
      }
      this.save("spacesTree.lastAgent", this.lastAgent);
    }
    if (histDirty) this.save("spacesTree.history", this.history);

    const agentTabs = new Set(list.map(a => a.tab));
    const panesByTab = new Map();
    for (const p of allPanes) {
      if (!p.terminal) continue;
      if (!panesByTab.has(p.tab)) panesByTab.set(p.tab, []);
      panesByTab.get(p.tab).push(p);
    }
    const shellsBySpace = new Map();
    const settledShellsBySpace = new Map();
    let liveSnapDirty = false;
    for (const s of sp) {
      const shells = [];
      const settledShells = [];
      for (const tab of s.tabs ?? []) {
        if (agentTabs.has(tab.id)) continue;
        const tabPanes = panesByTab.get(tab.id) ?? [];
        const lead = tabPanes.find(p => p.focused) ?? tabPanes[0];
        if (!lead) continue;
        const term = termByAddr.get(lead.terminal);
        const detected = detectLivePaneProgram(lead, term);
        const snap = this.lastAgent[lead.pane] ?? this.lastAgent[tab.id] ?? null;
        const namedTab = Boolean(tab.named && !/^\d+$/.test(tab.name));
        if (!detected && !snap && !namedTab) continue;

        if (detected?.isAgent) {
          const nextSnap = {
            app: detected.program.key || "",
            name: detected.program.name || "Agent",
            icon: detected.program.icon || null,
            tint: Boolean(detected.program.tint),
            title: lead.name || (namedTab ? tab.name : detected.program.name || "Agent"),
            run: detected.run,
            cmd: Array.isArray(detected.run) && detected.run.length ? detected.run.join(" ") : (detected.program.key || null),
            at: now,
          };
          if (!sameSnap(this.lastAgent[lead.pane], nextSnap)) {
            this.lastAgent[lead.pane] = nextSnap;
            liveSnapDirty = true;
          }
          if (!sameSnap(this.lastAgent[tab.id], nextSnap)) {
            this.lastAgent[tab.id] = nextSnap;
            liveSnapDirty = true;
          }
        }

        const entry = {
          kind: "shell",
          live: Boolean(detected),
          liveAgent: Boolean(detected?.isAgent),
          liveProgram: detected?.program ?? null,
          since: term?.created_ms ?? null,
          space: s.id,
          tab: tab.id,
          tabSettled: Boolean(tab.settled),
          tabName: tab.name,
          tabNamed: namedTab,
          pane: lead.pane,
          paneName: lead.name || null,
          terminal: lead.terminal,
          cwd: lead.cwd,
          branch: lead.branch,
          focused: lead.focused,
          program: lead.program,
          snap,
        };
        if (tab.settled && !lead.focused) settledShells.push(entry);
        else shells.push(entry);
      }
      if (shells.length) shellsBySpace.set(s.id, shells);
      if (settledShells.length) settledShellsBySpace.set(s.id, settledShells);
    }
    if (liveSnapDirty) this.save("spacesTree.lastAgent", this.lastAgent);

    const bySpace = new Map();
    const settledBySpace = new Map();
    for (const a of list) {
      if (nested.has(a.address)) continue;
      const tabSettled = Boolean(tabs.get(a.tab)?.settled);
      const kids = helpers.get(a.address) ?? [];
      const needsAttention = a.focused || a.status === "blocked" || a.status === "done" || kids.some(k => k.status === "blocked" || k.status === "done");
      const targetMap = tabSettled && !needsAttention ? settledBySpace : bySpace;
      if (!targetMap.has(a.space)) targetMap.set(a.space, []);
      targetMap.get(a.space).push(a);
    }
    const historyBySpace = new Map();
    for (const s of sp) {
      const liveList = bySpace.get(s.id) ?? [];
      const shellList = [...(shellsBySpace.get(s.id) ?? []), ...(settledShellsBySpace.get(s.id) ?? [])];
      const liveAddrs = new Set(liveList.map(a => a.address));
      const liveSigs = new Set(liveList.map(a => `${paneMeta.get(a.pane)?.cwd || ""}|${(a.app || a.program?.key || "").toLowerCase()}|${labels.get(a.address) || ""}`));
      const shellTabs = new Set(shellList.map(sh => sh.tab));
      const shellPanes = new Set(shellList.map(sh => sh.pane));
      const shellSigs = new Set(shellList.map(sh => `${sh.cwd || ""}|${(sh.snap?.app || "").toLowerCase()}|${sh.snap?.title || ""}`));
      const saved = Array.isArray(this.history[s.id]) ? this.history[s.id] : [];
      const offline = saved.filter(h => {
        if (liveAddrs.has(h.address)) return false;
        if (h.tab && shellTabs.has(h.tab)) return false;
        if (h.pane && shellPanes.has(h.pane)) return false;
        const sig = `${h.cwd || ""}|${(h.programKey || "").toLowerCase()}|${h.title || ""}`;
        if (liveSigs.has(sig) || shellSigs.has(sig)) return false;
        return true;
      });
      if (offline.length) historyBySpace.set(s.id, offline);
    }
    const orderedAll = [];
    for (const [spaceId, arr] of bySpace) {
      const sorted = sortSpaceAgents(arr, this.agentOrder[spaceId]);
      bySpace.set(spaceId, sorted);
      orderedAll.push(...sorted);
    }
    for (const [spaceId, arr] of settledBySpace) {
      const sorted = sortSpaceAgents(arr, this.agentOrder[spaceId]);
      settledBySpace.set(spaceId, sorted);
      orderedAll.push(...sorted);
    }
    setAgentOrder(orderedAll.map(a => a.address));
    const pinnedAgents = orderedAll.filter(a => a.pinned);
    const spaceMap = new Map(sp.map(s => [s.id, s]));
    const snippets = new Map();
    const blockedQueue = [];
    for (const a of orderedAll) {
      const title = labels.get(a.address) || a.program?.name || "Agent";
      const spaceName = spaceMap.get(a.space)?.name ?? a.space_name ?? "";
      const snip = this.getSnippet(a.address, a.status, a.seq, termByAddr.get(a.address)?.report);
      if (snip) snippets.set(a.address, snip);
      if (a.status === "done" && a.focused) this.seenDone.add(`${a.address}:${a.seq ?? ""}`);
      if (a.status !== "done") {
        for (const key of this.seenDone) if (key.startsWith(`${a.address}:`)) this.seenDone.delete(key);
      }
      if (a.status === "blocked") {
        blockedQueue.push({ spaceId: a.space, address: a.address, pane: a.pane, hasPane: true, title, spaceName, isSub: false, snippet: snip });
      }
      for (const k of helpers.get(a.address) ?? []) {
        const subTitle = k.terminal.name || k.terminal.template || k.terminal.program?.name || k.terminal.address;
        const subSnip = this.getSnippet(k.terminal.address, k.status, k.terminal.seq, k.terminal.report);
        if (subSnip) snippets.set(k.terminal.address, subSnip);
        if (k.status === "done" && k.terminal.address === focused()?.agent) this.seenDone.add(`${k.terminal.address}:${k.terminal.seq ?? ""}`);
        if (k.status !== "done") {
          for (const key of this.seenDone) if (key.startsWith(`${k.terminal.address}:`)) this.seenDone.delete(key);
        }
        if (k.status === "blocked") {
          blockedQueue.push({
            spaceId: a.space,
            address: k.terminal.address,
            pane: k.terminal.pane ?? null,
            hasPane: listed.has(k.terminal.address),
            title: subTitle,
            parentTitle: title,
            spaceName,
            isSub: true,
            snippet: subSnip,
          });
        }
      }
    }
    this.blockedQueue = blockedQueue;
    return { bySpace, settledBySpace, shellsBySpace, settledShellsBySpace, historyBySpace, pinnedAgents, paneMeta, helpers, labels, snippets, listed, shownAgent: focused()?.agent };
  }

  finishAgentDrag() {
    const from = this.dragAgent;
    const over = this.overAgent;
    const pos = this.overAgentPos ?? "after";
    const moved = this.agentDragging;
    this.dragAgent = null;
    this.overAgent = null;
    this.overAgentPos = null;
    this.agentDragStart = null;
    this.agentDragging = false;
    if (!moved || !from || !over || from.address === over) return false;
    const list = Array.isArray(from.list) ? from.list : [];
    const ids = list.map(x => x.address);
    const fromI = ids.indexOf(from.address);
    const overI = ids.indexOf(over);
    if (fromI === -1 || overI === -1) return false;

    const [movedId] = ids.splice(fromI, 1);
    let insertAt = ids.indexOf(over);
    if (pos === "after") insertAt += 1;
    if (insertAt === fromI) return false;
    ids.splice(insertAt, 0, movedId);

    const existing = Array.isArray(this.agentOrder[from.space]) ? this.agentOrder[from.space] : [];
    const idSet = new Set(ids);
    const merged = [...ids, ...existing.filter(id => !idSet.has(id))];
    this.agentOrder[from.space] = merged;
    this.save("spacesTree.agentOrder", this.agentOrder);

    // Sync Herdr's tab bar order within the same space when agents live in distinct tabs.
    const fromItem = list[fromI];
    const targetItem = list[overI];
    if (fromItem?.tab && targetItem?.tab && fromItem.tab !== targetItem.tab) {
      const spObj = spaces().find(s => s.id === from.space);
      const tabIds = (spObj?.tabs ?? []).map(tab => tab.id);
      const fromTabIdx = tabIds.indexOf(fromItem.tab);
      const targetTabIdx = tabIds.indexOf(targetItem.tab);
      if (fromTabIdx !== -1 && targetTabIdx !== -1) {
        let dest = targetTabIdx;
        if (pos === "after" && fromTabIdx > targetTabIdx) dest = targetTabIdx + 1;
        else if (pos === "before" && fromTabIdx < targetTabIdx) dest = targetTabIdx - 1;
        if (dest !== fromTabIdx) run("tab.move", { id: fromItem.tab, index: dest + 1 });
      }
    }
    return true;
  }

  renderPinnedAgent(a, w, { paneMeta, labels }, t, navIndex) {
    const pic = agentIcon(a.program, 15, t);
    const title = labels.get(a.address) || a.program?.name || "Agent";
    const meta = paneMeta.get(a.pane);
    const dur = agentDuration(a.since);
    const navIdx = this.navTargets.push({ kind: "agent", pane: a.pane, address: a.address, hasPane: true, key: `pin:${a.address}` }) - 1;
    const navOn = navIdx === navIndex;
    const tip = [w?.name, meta?.cwd, meta?.branch, dur].filter(Boolean).join(" · ");
    const active = a.focused || a.status === "blocked" || a.status === "working";
    const pinHoverKey = `pin:${a.address}`;
    const pinHover = (this.hoveredAgent === pinHoverKey && !this.agentDragging) || this.isRemoveArmed(pinHoverKey);
    const isSettled = Boolean(w?.tabs?.find(tb => tb.id === a.tab)?.settled);
    return h_flex()
      .id(`pinned-ag-${a.address}`)
      .h(32)
      .px(8)
      .gap(8)
      .rounded(7)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .tooltip(tip)
      .when(a.focused, el => el.bg(t.selected))
      .when(!a.focused && navOn, el => el.bg(t.hover).border_1().border_color(t.accent))
      .when(!a.focused && !navOn, el => el.hover(s => s.bg(t.hover)))
      .on_hover((over, cx) => {
        const next = over ? pinHoverKey : (this.hoveredAgent === pinHoverKey ? null : this.hoveredAgent);
        if (next !== this.hoveredAgent) {
          this.hoveredAgent = next;
          cx.notify();
        }
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        if (w) this.agentMenu(w, { address: a.address, pane: a.pane, tab: a.tab, title, program: a.program?.name || "", pinned: true, hasPane: true });
      })
      .when(Boolean(pic), el => el.child(pic))
      .child(div().flex_1().min_w(0).truncate().text_size(13.5).when(active, el => el.font_medium()).text_color(active ? t.foreground : t.muted).child(title))
      .when(!pinHover && Boolean(w?.name), el => el.child(div().max_w(64).truncate().text_size(11.5).text_color(t.dim).child(w.name)))
      .when(!pinHover && Boolean(dur), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(dur)))
      .when(pinHover && Boolean(w), el => el.child(this.quickActions(t, {
        id: `pin-${a.address}`,
        key: pinHoverKey,
        space: w,
        address: a.address,
        pane: a.pane,
        tab: a.tab,
        title,
        program: a.program?.name || "",
        pinned: true,
        isSettled,
      })))
      .child(agentStatusMark(t, a.status));
  }

  renderSpaceAgents(r, spaceAgents, { paneMeta, helpers, labels, snippets, listed, shownAgent }, t, navIndex = -1, hasTrailing = false) {
    const baseIndent = r.tree ? 22 : 10;
    let localRow = 0;
    return spaceAgents.flatMap((a, idx) => {
      const lastAgent = idx === spaceAgents.length - 1 && !hasTrailing;
      const kids = helpers.get(a.address) ?? [];
      const pic = agentIcon(a.program, 15, t);
      const title = labels.get(a.address) || a.program?.name || "Agent";
      const snippet = snippets?.get(a.address) || "";
      const isWorking = a.status === "working";
      const unreadDone = a.status === "done" && !a.focused && !this.seenDone.has(`${a.address}:${a.seq ?? ""}`);
      const activeText = a.focused || a.status === "blocked" || isWorking || unreadDone;
      const meta = paneMeta.get(a.pane);
      const dur = agentDuration(a.since);
      const navIdx = this.navTargets.push({ kind: "agent", pane: a.pane, address: a.address, hasPane: true, key: `ag:${a.address}`, localRowIdx: localRow }) - 1;
      localRow += 1;
      const navOn = navIdx === navIndex;
      const agHover = (this.hoveredAgent === a.address || this.isRemoveArmed(a.address)) && !this.agentDragging;
      const sameSpaceDrag = this.dragAgent?.space === r.w.id && this.dragAgent.list?.some(x => x.address === a.address);
      const dragging = this.agentDragging && sameSpaceDrag && this.dragAgent.address === a.address;
      const dropHere = this.agentDragging && sameSpaceDrag && this.overAgent === a.address && this.dragAgent.address !== a.address;
      const dropPos = this.overAgentPos ?? "after";
      const tip = [r.w.name, meta?.cwd, meta?.branch, dur, snippet].filter(Boolean).join(" · ");

      const focusAndMarkSeen = () => {
        if (a.status === "done") this.seenDone.add(`${a.address}:${a.seq ?? ""}`);
        run("pane.focus", { pane: a.pane });
      };

      const agSettled = Boolean(r.w.tabs?.find(tb => tb.id === a.tab)?.settled);
      const agentRow = h_flex()
        .relative()
        .id(snippet ? `space-tree-ag-head-${r.w.id}-${a.address}` : `space-tree-ag-${r.w.id}-${a.address}`)
        .h(30)
        .pl(baseIndent)
        .pr(8)
        .gap(7)
        .flex_none()
        .items_center()
        .when(!snippet, el => el
          .mt(2)
          .rounded(7)
          .cursor_pointer()
          .tooltip(tip)
          .when(a.focused, box => box.bg(t.selected))
          .when(!a.focused && navOn, box => box.bg(t.hover).border_1().border_color(t.accent))
          .when(!a.focused && !navOn, box => box.hover(s => s.bg(t.hover))))
        .child(treeConnector(t, lastAgent && !kids.length, isWorking, 30))
        .when(Boolean(pic), el => el.child(pic))
        .child(div().flex_1().min_w(0).truncate().text_size(13).when(activeText, el => el.font_medium()).text_color(activeText ? t.foreground : t.muted).child(title))
        .when(!agHover && Boolean(dur), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(dur)))
        .when(agHover, el => el.child(this.quickActions(t, {
          id: a.address,
          space: r.w,
          address: a.address,
          pane: a.pane,
          tab: a.tab,
          title,
          program: a.program?.name || "",
          pinned: Boolean(a.pinned),
          isSettled: agSettled,
        })))
        .child(agentStatusMark(t, a.status, unreadDone));

      const agentNode = (snippet
        ? v_flex()
            .relative()
            .id(`space-tree-ag-${r.w.id}-${a.address}`)
            .mt(2)
            .pb(3)
            .rounded(7)
            .flex_none()
            .cursor_pointer()
            .tooltip(tip)
            .when(a.focused, el => el.bg(t.selected))
            .when(!a.focused && navOn, el => el.bg(t.hover).border_1().border_color(t.accent))
            .when(!a.focused && !navOn, el => el.hover(s => s.bg(t.hover)))
            .child(agentRow)
            .child(h_flex()
              .relative()
              .id(`space-tree-ag-snip-${r.w.id}-${a.address}`)
              .h(16)
              .pl(baseIndent + 18)
              .pr(8)
              .items_center()
              .when(!(lastAgent && !kids.length), el => el.child(div().absolute().left(baseIndent).top(-2).bottom(-5).w(1.5).bg(t.input)))
              .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(a.status === "blocked" ? t.blocked : t.dim).child(snippet)))
        : agentRow)
        .on_hover((over, cx) => {
          const next = over ? a.address : (this.hoveredAgent === a.address ? null : this.hoveredAgent);
          if (next !== this.hoveredAgent) {
            this.hoveredAgent = next;
            cx.notify();
          }
        })
        .when(dragging, el => el.opacity(0.45).border_1().border_color(t.accent + "66"))
        .when(dropHere, el => el.child(
          h_flex().absolute().left(baseIndent - 2).right(4).h(6).items_center()
            .when(dropPos === "before", line => line.top(-3))
            .when(dropPos !== "before", line => line.bottom(-3))
            .child(div().size(6).rounded_full().bg(t.accent).flex_none())
            .child(div().flex_1().h(2).bg(t.accent).rounded_full()),
        ))
        .on_mouse_down("left", (e) => {
          this.dragAgent = { space: r.w.id, address: a.address, tab: a.tab, list: spaceAgents };
          this.overAgent = a.address;
          this.overAgentPos = null;
          this.agentDragStart = e?.position ?? null;
          this.agentDragging = false;
        })
        .on_mouse_move((e, cx) => {
          if (!this.dragAgent || this.dragAgent.space !== r.w.id) return;
          if (!this.dragAgent.list?.some(x => x.address === a.address)) return;
          let startedNow = false;
          if (!this.agentDragging) {
            const p0 = this.agentDragStart;
            const p1 = e?.position;
            const crossedRow = this.dragAgent.address !== a.address;
            const farEnough = Boolean(p0 && p1 && Math.hypot(p1.x - p0.x, p1.y - p0.y) >= 4);
            if (!crossedRow && !farEnough) return;
            this.agentDragging = true;
            startedNow = true;
          }
          const h = e?.bounds?.height || (snippet ? 49 : 30);
          const localY = e?.local_position?.y;
          const nextPos = typeof localY === "number" ? (localY < h / 2 ? "before" : "after") : "after";
          if (startedNow || this.overAgent !== a.address || this.overAgentPos !== nextPos) {
            this.overAgent = a.address;
            this.overAgentPos = nextPos;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_e, cx) => {
          cx.stop_propagation();
          const from = this.dragAgent;
          const moved = this.agentDragging;
          if (moved) {
            this.finishAgentDrag();
          } else {
            this.dragAgent = null;
            this.overAgent = null;
            this.overAgentPos = null;
            this.agentDragStart = null;
            this.agentDragging = false;
            if (from?.address === a.address) focusAndMarkSeen();
          }
          cx.notify();
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.agentMenu(r.w, {
            address: a.address,
            pane: a.pane,
            tab: a.tab,
            title,
            program: a.program?.name || "",
            pinned: Boolean(a.pinned),
            hasPane: true,
          });
        });

      const subRows = kids.map(({ terminal: k, status }, kIdx) => {
        const subPic = agentIcon(k.program, 13, t);
        const subTitle = k.name || k.template || k.program?.name || k.address;
        const subSnippet = snippets?.get(k.address) || "";
        const activeSub = k.address === shownAgent;
        const hasPane = listed.has(k.address);
        const subWorking = status === "working";
        const subUnreadDone = status === "done" && !activeSub && !this.seenDone.has(`${k.address}:${k.seq ?? ""}`);
        const subLast = kIdx === kids.length - 1;
        const subNavIdx = this.navTargets.push({ kind: "agent", pane: k.pane ?? null, address: k.address, hasPane, key: `sub:${k.address}`, localRowIdx: localRow }) - 1;
        localRow += 1;
        const subNavOn = subNavIdx === navIndex;
        const subHover = (this.hoveredAgent === k.address || this.isRemoveArmed(k.address)) && !this.agentDragging;
        const openSub = () => {
          if (status === "done") this.seenDone.add(`${k.address}:${k.seq ?? ""}`);
          run(hasPane ? "pane.focus" : "terminal.peek", { terminal: k.address });
        };

        const row = h_flex()
          .relative()
          .id(subSnippet ? `space-tree-sub-head-${r.w.id}-${a.address}-${k.address}` : `space-tree-sub-${r.w.id}-${a.address}-${k.address}`)
          .h(26)
          .pl(baseIndent + 14)
          .pr(8)
          .gap(6)
          .flex_none()
          .items_center()
          .when(!subSnippet, el => el
            .mt(2)
            .rounded(6)
            .cursor_pointer()
            .when(activeSub, box => box.bg(t.selected))
            .when(!activeSub && subNavOn, box => box.bg(t.hover).border_1().border_color(t.accent))
            .when(!activeSub && !subNavOn, box => box.hover(s => s.bg(t.hover))))
          .when(!lastAgent, el => el.child(div().absolute().left(baseIndent).top(-2).bottom(-2).w(1.5).bg(t.input)))
          .child(treeConnector(t, subLast, subWorking, 26))
          .when(Boolean(subPic), el => el.child(subPic))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(activeSub || subWorking || subUnreadDone ? t.foreground : t.muted).child(subTitle))
          .when(subHover, el => el.child(this.quickActions(t, {
            id: `sub-${k.address}`,
            key: k.address,
            space: r.w,
            address: k.address,
            pane: k.pane ?? null,
            tab: k.tab ?? null,
            title: subTitle,
            program: k.program?.name || "",
            hasPane,
            isSub: true,
            canSettle: false,
          })))
          .child(agentStatusMark(t, status, subUnreadDone));

        const subNode = (subSnippet
          ? v_flex()
              .relative()
              .id(`space-tree-sub-${r.w.id}-${a.address}-${k.address}`)
              .mt(2)
              .pb(3)
              .rounded(6)
              .flex_none()
              .cursor_pointer()
              .tooltip(subSnippet)
              .when(activeSub, el => el.bg(t.selected))
              .when(!activeSub && subNavOn, el => el.bg(t.hover).border_1().border_color(t.accent))
              .when(!activeSub && !subNavOn, el => el.hover(s => s.bg(t.hover)))
              .child(row)
              .child(h_flex()
                .relative()
                .id(`space-tree-sub-snip-${r.w.id}-${a.address}-${k.address}`)
                .h(15)
                .pl(baseIndent + 30)
                .pr(8)
                .items_center()
                .when(!lastAgent, el => el.child(div().absolute().left(baseIndent).top(-2).bottom(-5).w(1.5).bg(t.input)))
                .when(!subLast, el => el.child(div().absolute().left(baseIndent + 14).top(-2).bottom(-5).w(1.5).bg(t.input)))
                .child(div().flex_1().min_w(0).truncate().text_size(10.8).text_color(status === "blocked" ? t.blocked : t.dim).child(subSnippet)))
          : row)
          .on_hover((over, cx) => {
            const next = over ? k.address : (this.hoveredAgent === k.address ? null : this.hoveredAgent);
            if (next !== this.hoveredAgent) {
              this.hoveredAgent = next;
              cx.notify();
            }
          })
          .on_click(openSub)
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.agentMenu(r.w, {
              address: k.address,
              pane: k.pane ?? null,
              tab: k.tab ?? null,
              title: subTitle,
              program: k.program?.name || "",
              pinned: false,
              hasPane,
              isSub: true,
            });
          });
        return subNode;
      });
      return [agentNode, ...subRows];
    });
  }

  renderSettledGroup(r, settledAgents, settledShells, open, agentTree, t, navIndex = -1, hasTrailing = false) {
    const total = settledAgents.length + settledShells.length;
    if (!total) return [];
    const baseIndent = r.tree ? 22 : 10;
    const head = h_flex()
      .relative()
      .id(`space-settled-head-${r.w.id}`)
      .h(26)
      .mt(2)
      .pl(baseIndent)
      .pr(8)
      .gap(6)
      .rounded(6)
      .flex_none()
      .items_center()
      .cursor_pointer()
      .text_size(11.5)
      .text_color(t.dim)
      .hover(s => s.bg(t.hover).text_color(t.muted))
      .on_click((_e, cx) => {
        open ? this.settledOpen.delete(r.w.id) : this.settledOpen.add(r.w.id);
        this.save("spacesTree.settledOpen", [...this.settledOpen]);
        cx.notify();
      })
      .child(treeConnector(t, !open && !hasTrailing, false, 26))
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
      .child(div().flex_1().truncate().child(`Settled (${total})`));
    if (!open) return [head];

    const out = [head];
    const agStart = this.navTargets.length;
    const agRows = this.renderSpaceAgents(r, settledAgents, agentTree, t, navIndex, hasTrailing || settledShells.length > 0);
    for (let k = agStart; k < this.navTargets.length; k++) {
      if (typeof this.navTargets[k].localRowIdx === "number") this.navTargets[k].localRowIdx += out.length;
    }
    out.push(...agRows);

    const shStart = this.navTargets.length;
    const shRows = this.renderSpaceShells(r, settledShells, t, navIndex, hasTrailing);
    for (let k = shStart; k < this.navTargets.length; k++) {
      if (typeof this.navTargets[k].localRowIdx === "number") this.navTargets[k].localRowIdx += out.length;
    }
    out.push(...shRows);
    return out;
  }

  renderSpaceShells(r, spaceShells, t, navIndex = -1, hasFollowing = false) {
    if (!spaceShells.length) return [];
    const baseIndent = r.tree ? 22 : 10;
    return spaceShells.map((sh, idx) => {
      const last = !hasFollowing && idx === spaceShells.length - 1;
      const snap = sh.snap;
      const live = Boolean(sh.live);
      const resuming = this.resuming.has(sh.pane);
      const navIdx = this.navTargets.push({ kind: "agent", pane: sh.pane, address: sh.terminal, hasPane: true, key: `sh:${sh.pane}`, localRowIdx: idx }) - 1;
      const navOn = navIdx === navIndex;
      const label = sh.paneName
        || (sh.tabNamed && !/^\d+$/.test(sh.tabName) ? sh.tabName : null)
        || (live ? (sh.liveProgram?.name || "Terminal") : null)
        || snap?.title
        || (/^\d+$/.test(sh.tabName) ? `Shell ${sh.tabName}` : sh.tabName)
        || "Shell";
      const pic = live
        ? (agentIcon(sh.liveProgram, 15, t) ?? svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(sh.focused ? t.foreground : t.muted))
        : (snap?.icon
          ? (snap.tint
            ? svg(snap.icon).size(14).flex_none().text_color(t.dim).opacity(0.7)
            : image(snap.icon).size(14).flex_none().opacity(0.6))
          : svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.dim));
      const dur = live ? agentDuration(sh.since) : "";
      const resumeArgv = !live && snap ? buildResumeArgv({ programKey: snap.app, run: snap.run }, isAutoApproveEnabled()) : null;
      const resumeCmd = !live && snap ? (Array.isArray(resumeArgv) && resumeArgv.length ? resumeArgv.join(" ") : snap.cmd) : null;
      const hoverKey = `sh:${sh.terminal || sh.pane}`;
      const shHover = (this.hoveredAgent === hoverKey || this.isRemoveArmed(hoverKey)) && !this.agentDragging;
      const tip = live
        ? [r.w.name, sh.liveProgram?.name, sh.cwd, sh.branch, dur].filter(Boolean).join(" · ")
        : (snap
          ? `${label} (${snap.name} · offline — click ↻ to run: ${resumeCmd})`
          : [r.w.name, sh.cwd, sh.branch, "Shell"].filter(Boolean).join(" · "));

      return h_flex()
        .relative()
        .id(`space-tree-sh-${r.w.id}-${sh.pane}`)
        .h(30)
        .mt(2)
        .pl(baseIndent)
        .pr(8)
        .gap(live ? 7 : 8)
        .rounded(7)
        .flex_none()
        .items_center()
        .cursor_pointer()
        .when(!live, el => el.opacity(sh.focused ? 0.92 : 0.65))
        .tooltip(tip)
        .when(sh.focused, el => el.bg(t.selected))
        .when(!sh.focused && navOn, el => el.bg(t.hover).border_1().border_color(t.accent))
        .when(!sh.focused && !navOn, el => el.hover(s => live ? s.bg(t.hover) : s.bg(t.hover).opacity(0.95)))
        .on_hover((over, cx) => {
          const next = over ? hoverKey : (this.hoveredAgent === hoverKey ? null : this.hoveredAgent);
          if (next !== this.hoveredAgent) {
            this.hoveredAgent = next;
            cx.notify();
          }
        })
        .on_click(() => run("pane.focus", { pane: sh.pane }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          if (live) {
            this.agentMenu(r.w, {
              address: sh.terminal,
              pane: sh.pane,
              tab: sh.tab,
              title: label,
              program: sh.liveProgram?.name || "",
              pinned: false,
              hasPane: true,
            });
          } else {
            this.historyMenu(r.w, {
              id: `${r.w.id}:${sh.pane}`,
              pane: sh.pane,
              tab: sh.tab,
              terminal: sh.terminal,
              isShell: true,
              title: label,
              programKey: snap?.app || "",
              programName: snap?.name || "Agent",
              run: snap?.run,
              cwd: sh.cwd || "",
            });
          }
        })
        .child(treeConnector(t, last, false, 30))
        .child(pic)
        .child(div().flex_1().min_w(0).truncate().text_size(13)
          .when(live && sh.focused, el => el.font_medium())
          .text_color(sh.focused ? t.foreground : (live || snap ? t.muted : t.dim))
          .child(label))
        .when(!shHover && Boolean(dur), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(dur)))
        .when(shHover, el => el.child(this.quickActions(t, {
          id: `sh-${sh.pane}`,
          key: hoverKey,
          space: r.w,
          address: sh.terminal,
          pane: sh.pane,
          tab: sh.tab,
          title: label,
          program: sh.liveProgram?.name || "",
          isSettled: Boolean(sh.tabSettled),
          canHandoff: live,
        })))
        .when(live, el => el.child(agentStatusMark(t, "idle")))
        .when(Boolean(resumeCmd), el => el.child(
          h_flex()
            .id(`resume-sh-${sh.pane}`)
            .h(20)
            .px(6)
            .flex_none()
            .items_center()
            .justify_center()
            .rounded(5)
            .bg(t.hover)
            .text_size(11)
            .text_color(resuming ? t.working : t.muted)
            .hover(s => s.bg(t.selected).text_color(t.foreground))
            .cursor_pointer()
            .tooltip(`Resume: ${resumeCmd}`)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.resumeShell(sh, cx);
            })
            .child(resuming ? "…" : "↻"),
        ));
    });
  }

  renderHistoryAgents(r, historyList, t, navIndex = -1) {
    if (!historyList.length) return [];
    const baseIndent = r.tree ? 22 : 10;
    return historyList.map((entry, idx) => {
      const last = idx === historyList.length - 1;
      const navIdx = this.navTargets.push({ kind: "history", space: r.w.id, entry, key: `hist:${entry.id}`, localRowIdx: idx }) - 1;
      const navOn = navIdx === navIndex;
      const dur = agentDuration(entry.lastSeen);
      const pic = entry.programIcon
        ? (entry.programTint
          ? svg(entry.programIcon).size(14).flex_none().text_color(t.dim)
          : image(entry.programIcon).size(14).flex_none())
        : svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.dim);
      const argv = buildResumeArgv(entry, isAutoApproveEnabled());
      const histHoverKey = `hist:${entry.id}`;
      const histHover = this.hoveredAgent === histHoverKey;
      const tip = `[History] ${entry.title} (${entry.programName || "Agent"})${entry.cwd ? ` · ${entry.cwd}` : ""}${argv ? ` — click to resume: ${argv.join(" ")}` : ""}`;

      return h_flex()
        .relative()
        .id(`space-tree-hist-${r.w.id}-${idx}-${entry.id}`)
        .h(30)
        .mt(2)
        .pl(baseIndent)
        .pr(8)
        .gap(8)
        .rounded(7)
        .flex_none()
        .items_center()
        .cursor_pointer()
        .opacity(navOn ? 0.92 : 0.58)
        .tooltip(tip)
        .when(navOn, el => el.bg(t.hover).border_1().border_color(t.accent))
        .when(!navOn, el => el.hover(s => s.bg(t.hover).opacity(0.95)))
        .on_hover((over, cx) => {
          const next = over ? histHoverKey : (this.hoveredAgent === histHoverKey ? null : this.hoveredAgent);
          if (next !== this.hoveredAgent) {
            this.hoveredAgent = next;
            cx.notify();
          }
        })
        .on_click((_e, cx) => this.resumeHistory(r.w, entry, cx))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.historyMenu(r.w, entry);
        })
        .child(treeConnector(t, last, false, 30))
        .child(pic)
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted).child(entry.title || entry.programName || "Agent"))
        .when(!histHover && Boolean(dur), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(dur)))
        .when(histHover, el => el.child(this.quickRemoveButton(t, {
          id: `hist-${idx}-${entry.id}`,
          spaceId: r.w.id,
          isHistory: true,
          entryId: entry.id,
        })))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("↻"));
    });
  }

  row({ w, i, g, tree }, t, fill, fromIndex, sp, spaceAgents = [], hasFocusedAgent = false, forceOpen = false, navSelected = false) {
    const on = w.active;
    const spaceSelected = on && !hasFocusedAgent;
    const emoji = EMOJI.exec(w.name)?.[0];
    const letters = lettersOn();
    const hasAgents = spaceAgents.length > 0;
    const open = forceOpen || !this.foldedSpaces.has(w.id);
    const hovered = this.hoveredSpace === w.id;
    const starter = this.preferredStarterAgent(w);
    const quickTip = starter
      ? `Quick launch ${starter.name} (right-click space for more)`
      : "New terminal (right-click space for more)";
    const topAgentStatus = spaceAgents.reduce((top, a) => (AGENT_RANK[a.status] ?? 0) > (AGENT_RANK[top] ?? 0) ? a.status : top, null);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(tree ? 32 : 34)
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(spaceSelected, (el) => el.bg(t.selected))
      .when(!spaceSelected && navSelected, (el) => el.bg(t.hover).border_1().border_color(t.accent))
      .when(!spaceSelected && !navSelected, (el) => el.hover((s) => s.bg(t.hover)))
      .when(on && hasFocusedAgent, (el) => el.child(div().absolute().left(2).top(8).bottom(8).w(2).rounded(1).bg(t.accent)))
      .when(this.spaceDragging && this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.spaceDragging && this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_hover((over, cx) => {
        const next = over ? w.id : (this.hoveredSpace === w.id ? null : this.hoveredSpace);
        if (next !== this.hoveredSpace) {
          this.hoveredSpace = next;
          cx.notify();
        }
      })
      .on_mouse_down("left", (e, cx) => {
        if (e?.click_count === 2 && hasAgents) {
          this.pressed = null;
          this.over = null;
          this.spaceDragStart = null;
          this.spaceDragging = false;
          this.spaceDoubleClicked = true;
          this.setSpaceFolded(w.id, open);
          cx.notify();
          return;
        }
        this.spaceDoubleClicked = false;
        this.pressed = w.id;
        this.over = w.id;
        this.spaceDragStart = e?.position ?? null;
        this.spaceDragging = false;
      })
      .on_mouse_move((e, cx) => {
        if (this.pressed === null) return;
        if (!this.spaceDragging) {
          const p0 = this.spaceDragStart;
          const p1 = e?.position;
          if (!p0 || !p1 || Math.hypot(p1.x - p0.x, p1.y - p0.y) < 4) return;
          this.spaceDragging = true;
        }
        const source = sp.find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.spaceDoubleClicked) {
          this.spaceDoubleClicked = false;
          return;
        }
        const from = this.pressed;
        const over = this.over;
        const moved = this.spaceDragging;
        this.pressed = null;
        this.over = null;
        this.spaceDragStart = null;
        this.spaceDragging = false;
        if (moved && from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .when(Boolean(tree), el => el.pl(14).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree && letters, el => el.child(letterMark(w.name, fill, 18, 10.5)))
          .when(!tree && !letters, el => el.child(h_flex().w(15).flex_none().items_center().justify_center()
            .child(emoji ? div().text_size(14).child(emoji) : div().size(9).rounded(3).bg(fill))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_size(13.5).font_medium().text_color(on ? t.foreground : t.muted).child(emoji && !tree ? w.name.slice(emoji.length).trimStart() : w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .child(
            h_flex()
              .flex_none()
              .gap(2)
              .items_center()
              .child(
                h_flex()
                  .id(`space-quick-add-${w.id}`)
                  .size(18)
                  .flex_none()
                  .items_center()
                  .justify_center()
                  .rounded(4)
                  .text_color(t.dim)
                  .opacity(hovered ? 1 : 0)
                  .when(hovered, el => el.cursor_pointer().hover(s => s.bg(t.selected).text_color(t.foreground)).tooltip(quickTip))
                  .on_mouse_down("left", (_e, cx) => { if (hovered) cx.stop_propagation(); })
                  .on_mouse_up("left", (_e, cx) => { if (hovered) cx.stop_propagation(); })
                  .on_click((_e, cx) => {
                    if (!hovered) return;
                    cx.stop_propagation();
                    this.quickLaunchAgent(w);
                  })
                  .child(svg("mods/workspace-chrome/plus.svg").size(12).flex_none()),
              )
              .when(hasAgents, el => el.child(
                h_flex()
                  .id(`space-fold-${w.id}`)
                  .h(18)
                  .px(3)
                  .gap(2)
                  .flex_none()
                  .items_center()
                  .rounded(4)
                  .cursor_pointer()
                  .text_size(11)
                  .text_color(!open && topAgentStatus && topAgentStatus !== "idle" ? (t[topAgentStatus] ?? t.dim) : t.dim)
                  .opacity(!open || hovered ? 1 : 0.45)
                  .hover(s => s.bg(t.selected).text_color(t.foreground).opacity(1))
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    open ? this.foldedSpaces.add(w.id) : this.foldedSpaces.delete(w.id);
                    this.save("spacesTree.folded", [...this.foldedSpaces]);
                    cx.notify();
                  })
                  .when(!open, btn => btn.child(String(spaceAgents.length)))
                  .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none()),
              )),
          ),
      );
  }

  compact({ w }, t, fill) {
    const emoji = EMOJI.exec(w.name)?.[0];
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip(w.name)
      // The same mark as the open list (the color dot a size up), so a folded space is still recognised.
      .child(lettersOn() ? letterMark(w.name, fill, 18, 10.5)
        : emoji ? div().text_size(14).child(emoji)
        : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  rows(t, collapsed, sp, query = "", navIndex = -1, statusFilter = null) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name))) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    const pending = shared("spacesTree.pendingSpaceColor");
    const pendingFresh = pending && pending.color && Date.now() - (pending.at ?? 0) < 15000 ? pending : null;
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      const pFolder = (p.folder || "").replace(/\/+$/, "") || "/";
      if (pendingFresh && (pendingFresh.folder === pFolder || (pendingFresh.name && pendingFresh.name === p.name))) {
        color = pendingFresh.color;
        setShared("spacesTree.pendingSpaceColor", null);
      } else {
        for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      }
      colors[p.id] = color;
      counts.set(color, (counts.get(color) ?? 0) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    return this.grouped(t, collapsed, sp, ms, colors, query, navIndex, statusFilter);
  }
}

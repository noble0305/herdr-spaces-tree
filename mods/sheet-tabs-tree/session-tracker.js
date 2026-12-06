// Auto-title resolution & closed-tab snapshot ledger for sheet-tabs-tree + reopen-tab.
import { appHome, checking, exec, home, panes, shared, setShared, spaces, terminals } from "herdr";

export const LEDGER_STORAGE_KEY = "closedTabs.ledger.v1";
export const LEDGER_SHARED_KEY = "closedTabs.ledger";
export const AUTO_TITLE_SHARED = "autoTitle.tabs";
const AUTO_APPROVE_KEY = "spacesTree.autoApprove";
const MAX_LEDGER = 25;
const SHELL_RE = /^(?:zsh|bash|sh|fish|nu|nushell|pwsh|powershell|dash|ksh|tcsh|csh|elvish|xonsh|cmd|login)$/i;
const cleanGlyph = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function baseName(p) {
  if (!p) return "";
  const h = home();
  if (p === h) return "~";
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
}

function isAutoApproveOn() {
  const s = shared(AUTO_APPROVE_KEY);
  if (typeof s === "boolean") return s;
  const val = localStorage.getItem(AUTO_APPROVE_KEY);
  return val === null ? true : val === "true";
}

function detectToolKey(argv, programKey = "") {
  const k = (programKey || "").toLowerCase();
  const cmd = (Array.isArray(argv) && argv[0] ? String(argv[0]) : "").toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "");
  if (k === "antigravity" || k === "agy" || cmd === "agy") return "antigravity";
  if (k === "claude" || k === "claude-code" || cmd === "claude") return "claude";
  if (k === "codex" || cmd === "codex") return "codex";
  if (k === "gemini" || cmd === "gemini") return "gemini";
  return k || cmd;
}

function defaultRunFor(tool) {
  if (tool === "antigravity") return ["agy"];
  if (tool === "claude") return ["claude"];
  if (tool === "codex") return ["codex", "--no-daemon"];
  if (tool === "gemini") return ["gemini"];
  return tool ? [tool] : null;
}

export function buildResumeCommand(paneSnap) {
  const base = Array.isArray(paneSnap?.argv) && paneSnap.argv.length
    ? [...paneSnap.argv]
    : defaultRunFor(detectToolKey([], paneSnap?.programKey || paneSnap?.app));
  if (!base || !base.length) return null;
  const tool = detectToolKey(base, paneSnap?.programKey || paneSnap?.app);
  const auto = isAutoApproveOn();
  const autoFlags = {
    antigravity: "--dangerously-skip-permissions",
    claude: "--dangerously-skip-permissions",
    codex: "--dangerously-bypass-approvals-and-sandbox",
    gemini: "--yolo",
  };
  if (tool === "codex") {
    const cmd = base[0];
    const rest = base.slice(1).filter(x => x !== "resume" && x !== "--last");
    if (auto && !rest.includes(autoFlags.codex)) rest.push(autoFlags.codex);
    return [cmd, ...rest, "resume", "--last"];
  }
  const flag = autoFlags[tool];
  const out = flag && auto && !base.includes(flag) ? [...base, flag] : [...base];
  if ((tool === "antigravity" || tool === "claude") && !out.includes("--continue") && !out.includes("-c")) {
    out.push("--continue");
  } else if (tool === "gemini" && !out.includes("--resume") && !out.includes("-r")) {
    out.push("--resume", "latest");
  }
  return out;
}

export function loadClosedLedger() {
  const inShared = shared(LEDGER_SHARED_KEY);
  if (Array.isArray(inShared)) return inShared;
  try {
    const raw = localStorage.getItem(LEDGER_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      setShared(LEDGER_SHARED_KEY, parsed);
      return parsed;
    }
  } catch {}
  return [];
}

export function saveClosedLedger(list) {
  const trimmed = list.slice(-MAX_LEDGER);
  setShared(LEDGER_SHARED_KEY, trimmed);
  try { localStorage.setItem(LEDGER_STORAGE_KEY, JSON.stringify(trimmed)); } catch {}
  return trimmed;
}

export function isTellingTitle(title, lead) {
  const live = cleanGlyph(title);
  if (!live) return false;
  const prog = lead?.program?.name ?? "";
  const isPath = /^[~/]|^[A-Za-z]:\\/.test((title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  if (isPath || live === lead?.terminal || live === prog || live.includes("@")) return false;
  if (live.toLowerCase() === (lead?.program?.key ?? "").toLowerCase()) return false;
  if (/^(?:claude\s*code|codex|antigravity|agy|gemini|zsh|bash|fish|terminal)$/i.test(live)) return false;
  return true;
}

export function computeSmartTabLabel(tab, lead, term, topicMap) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  // Respect explicit user renames (`tab.named` and not matching program name)
  if (tab.named && tab.name !== prog && !/^\d+$/.test(tab.name)) return base;

  const live = cleanGlyph(lead?.title);
  if (isTellingTitle(lead?.title, lead)) return live;

  const topic = topicMap?.[tab.id];
  if (topic) return topic;

  const fgName = (term?.foreground?.name || "").trim();
  if (fgName && !SHELL_RE.test(fgName)) {
    const cleanFg = fgName.replace(/^.*\//, "");
    if (lead?.branch && !/^(?:main|master)$/i.test(lead.branch)) {
      return `${cleanFg} · ${lead.branch}`;
    }
    return cleanFg;
  }

  if (lead?.branch && !/^(?:main|master)$/i.test(lead.branch)) return lead.branch;
  const dir = baseName(lead?.cwd);
  if (dir && !tab.named) return prog && lead?.program?.agent ? `${prog} · ${dir}` : dir;
  return base;
}

export class SessionTracker {
  constructor() {
    this.prevSpaces = null;
    this.topicMap = {};
    this.lastProbeAt = 0;
    this.probing = false;
    loadClosedLedger();
  }

  snapshot() {
    const allPanes = panes();
    const termMap = new Map(terminals().map(t => [t.address, t]));
    const spMap = new Map();
    for (const s of spaces()) {
      const tabMap = new Map();
      for (let i = 0; i < (s.tabs ?? []).length; i++) {
        const tab = s.tabs[i];
        const tPanes = allPanes
          .filter(p => p.tab === tab.id)
          .map(p => {
            const tm = p.terminal ? termMap.get(p.terminal) : null;
            return {
              pane: p.pane,
              terminal: p.terminal,
              cwd: p.cwd || s.folder || "",
              branch: p.branch || null,
              app: p.app || null,
              programKey: p.program?.key || null,
              programName: p.program?.name || null,
              isAgent: Boolean(p.program?.agent),
              argv: Array.isArray(tm?.argv) ? tm.argv : null,
              fgName: tm?.foreground?.name || null,
              fgArgv: Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv : null,
              title: p.name || p.title || null,
            };
          });
        tabMap.set(tab.id, {
          id: tab.id,
          name: tab.name,
          named: tab.named,
          index: i + 1,
          settled: Boolean(tab.settled),
          panes: tPanes,
        });
      }
      spMap.set(s.id, {
        id: s.id,
        name: s.name,
        named: s.named,
        folder: s.folder || "",
        machine: s.machine ?? null,
        tabs: tabMap,
      });
    }
    return spMap;
  }

  syncClosedLedger() {
    if (checking()) return;
    const cur = this.snapshot();
    if (this.prevSpaces === null) {
      this.prevSpaces = cur;
      return;
    }

    const closedEntries = [];
    for (const [spId, oldSp] of this.prevSpaces) {
      const curSp = cur.get(spId);
      const wholeSpaceClosed = !curSp;
      for (const [tabId, oldTab] of oldSp.tabs) {
        if (curSp?.tabs.has(tabId)) continue;
        // Ignore pure mod tabs with zero terminal panes
        const termPanes = oldTab.panes.filter(p => p.terminal);
        if (!termPanes.length) continue;
        const resolved = this.topicMap[tabId];
        closedEntries.push({
          id: tabId,
          closedAt: Date.now(),
          wholeSpace: wholeSpaceClosed && oldSp.tabs.size === 1,
          spaceId: oldSp.id,
          spaceName: oldSp.name,
          spaceNamed: oldSp.named,
          spaceFolder: oldSp.folder,
          machine: oldSp.machine,
          tabName: oldTab.named ? oldTab.name : (resolved || oldTab.name),
          tabNamed: oldTab.named,
          tabIndex: oldTab.index,
          panes: termPanes.map(p => ({
            ...p,
            resumeArgv: p.isAgent || /^(?:claude|codex|agy|antigravity|gemini)$/i.test(p.programKey || p.fgName || "")
              ? buildResumeCommand({ ...p, argv: p.fgArgv?.length ? p.fgArgv : p.argv })
              : (p.fgName && !SHELL_RE.test(p.fgName) && p.fgArgv?.length ? p.fgArgv : null),
          })),
        });
      }
    }

    this.prevSpaces = cur;
    if (closedEntries.length) {
      const ledger = loadClosedLedger();
      // Avoid duplicates if tabId was already recorded right before close guard
      const existingIds = new Set(ledger.slice(-4).map(x => x.id));
      const fresh = closedEntries.filter(e => !existingIds.has(e.id));
      if (fresh.length) saveClosedLedger([...ledger, ...fresh]);
    }
  }

  probeTopics(cx) {
    if (checking() || this.probing) return;
    const now = Date.now();
    if (now - this.lastProbeAt < 5000) return;

    const space = spaces().find(s => s.active);
    if (!space) return;
    const allPanes = panes();
    const queries = [];
    for (const tab of space.tabs ?? []) {
      const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
      if (!lead?.cwd) continue;
      const prog = lead.program?.name;
      if (tab.named && tab.name !== prog && !/^\d+$/.test(tab.name)) continue;
      if (isTellingTitle(lead.title, lead)) continue;
      const tool = `${lead.app || ""} ${lead.program?.key || ""} ${lead.program?.name || ""}`.toLowerCase();
      if (tool.includes("claude") || tool.includes("codex")) {
        queries.push({ id: tab.id, tool, cwd: lead.cwd });
      }
    }
    if (!queries.length) return;

    this.lastProbeAt = now;
    this.probing = true;
    cx.spawn(async cx => {
      try {
        const script = `${appHome()}/mods/sheet-tabs-tree/topic-probe.py`;
        const r = await exec("python3", [script, JSON.stringify(queries)], { timeout: 4000 });
        if (r.code === 0 && r.stdout?.trim()) {
          const parsed = JSON.parse(r.stdout);
          if (parsed && typeof parsed === "object") {
            let changed = false;
            for (const [k, v] of Object.entries(parsed)) {
              if (v && this.topicMap[k] !== v) {
                this.topicMap[k] = v;
                changed = true;
              }
            }
            if (changed) {
              setShared(AUTO_TITLE_SHARED, { ...this.topicMap });
              cx.notify();
            }
          }
        }
      } catch {} finally {
        this.probing = false;
      }
    });
  }
}

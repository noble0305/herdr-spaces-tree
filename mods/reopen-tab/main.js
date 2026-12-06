// cmd-shift-t: reopen the most recently closed tab (or closed space) and resume coding agents.
import { View, div } from "gpui-kit";
import { checking, closeOverlay, exec, hc, notify, panes, props, run, setShared, shared, spaces } from "herdr";

const LEDGER_STORAGE_KEY = "closedTabs.ledger.v1";
const LEDGER_SHARED_KEY = "closedTabs.ledger";
const AUTO_APPROVE_KEY = "spacesTree.autoApprove";

function isAutoApproveOn() {
  const s = shared(AUTO_APPROVE_KEY);
  if (typeof s === "boolean") return s;
  const v = localStorage.getItem(AUTO_APPROVE_KEY);
  return v === null ? true : v === "true";
}

const wait = (cx, ms) => new Promise(resolve => cx.timer.after(ms, () => resolve()));

async function until(cx, check, timeoutMs = 6000) {
  const steps = Math.ceil(timeoutMs / 40);
  for (let i = 0; i < steps; i++) {
    const v = check();
    if (v) return v;
    await wait(cx, 40);
  }
  return null;
}

function readLedger() {
  const inShared = shared(LEDGER_SHARED_KEY);
  if (Array.isArray(inShared) && inShared.length) return [...inShared];
  try {
    const raw = localStorage.getItem(LEDGER_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) return parsed;
  } catch {}
  return [];
}

function writeLedger(next) {
  const clean = next.slice(-25);
  setShared(LEDGER_SHARED_KEY, clean);
  try { localStorage.setItem(LEDGER_STORAGE_KEY, JSON.stringify(clean)); } catch {}
}

function inferResumeFromArgv(argv) {
  if (!Array.isArray(argv) || !argv.length) return null;
  const cmd = String(argv[0]).toLowerCase().replace(/^.*[\\/]/, "");
  const auto = isAutoApproveOn();
  const flagMap = {
    agy: "--dangerously-skip-permissions",
    claude: "--dangerously-skip-permissions",
    codex: "--dangerously-bypass-approvals-and-sandbox",
    gemini: "--yolo",
  };
  const flag = flagMap[cmd];
  const base = flag
    ? (auto ? (argv.includes(flag) ? [...argv] : [...argv, flag]) : argv.filter(x => x !== flag))
    : [...argv];
  if (cmd === "claude" || cmd === "agy") {
    return base.includes("--continue") || base.includes("-c") ? base : [...base, "--continue"];
  }
  if (cmd === "codex") {
    if (base.includes("resume")) return base;
    return [base[0], ...base.slice(1), "resume", "--last"];
  }
  if (cmd === "gemini") {
    return base.includes("--resume") || base.includes("-r") ? base : [...base, "--resume", "latest"];
  }
  return null;
}

async function fallbackClosedFromCore() {
  const ls = await hc(["ls", "--all", "--json"]).catch(() => null);
  if (!ls || ls.code !== 0) return null;
  const list = (JSON.parse(ls.stdout).terminals ?? [])
    .filter(t => t.state === "finished" && t.reason === "killed" && t.where)
    .sort((a, b) => (b.finished_ms ?? b.created_ms ?? 0) - (a.finished_ms ?? a.created_ms ?? 0));
  for (const t of list.slice(0, 12)) {
    const g = await hc(["get", t.address, "--json"]).catch(() => null);
    if (!g || g.code !== 0) continue;
    const info = JSON.parse(g.stdout);
    const machine = t.address.includes("/") ? t.address.split("/")[0] : null;
    const cwd = info.cwd || "";
    const parts = String(t.where || "").split("/");
    return {
      id: `hc-${t.address}`,
      wholeSpace: false,
      spaceId: null,
      spaceName: parts[0] || "",
      spaceNamed: false,
      spaceFolder: cwd,
      machine,
      tabName: parts[1] || "",
      tabNamed: Boolean(parts[1] && !/^\d+$/.test(parts[1])),
      tabIndex: 99,
      panes: [{
        cwd,
        argv: info.argv || null,
        resumeArgv: inferResumeFromArgv(info.argv),
      }],
    };
  }
  return null;
}

async function dirExists(folder, machine) {
  if (!folder) return false;
  try {
    const r = await exec("sh", ["-c", 'test -d "$1"', "sh", folder], machine ? { on: machine } : {});
    return r.code === 0;
  } catch {
    return true;
  }
}

export default class ReopenTab extends View {
  init(_props, cx) {
    const own = props()?.overlay;
    if (own) closeOverlay(own);
    if (checking()) return;

    cx.spawn(async cx => {
      try {
        const ledger = readLedger();
        let entry = ledger.pop() || null;
        if (entry) writeLedger(ledger);
        else entry = await fallbackClosedFromCore();

        if (!entry || !entry.panes?.length) {
          notify({ title: "没有可恢复的已关闭标签页", level: "info", timeout: 1600 });
          return;
        }

        const first = entry.panes[0];
        const rest = entry.panes.slice(1);
        const machine = entry.machine ?? null;
        const folderOk = await dirExists(first.cwd, machine);
        const firstFolder = folderOk ? first.cwd : (entry.spaceFolder || undefined);
        const targetSpace = spaces().find(s => s.id === entry.spaceId)
          ?? (entry.spaceName ? spaces().find(s => s.name === entry.spaceName && (s.machine ?? null) === machine) : null);

        const knownBeforeTabs = new Set((targetSpace?.tabs ?? []).map(t => t.id));
        const knownBeforeSpaces = new Set(spaces().map(s => s.id));
        const argv = first.resumeArgv || null;
        const tabOpts = {
          ...(firstFolder ? { folder: firstFolder } : {}),
          ...(entry.tabNamed && entry.tabName ? { name: entry.tabName } : {}),
          ...(argv ? { argv } : {}),
          focus: true,
        };

        let createdTabId = null;
        if (targetSpace) {
          run("tab.new", { space: targetSpace.id, ...tabOpts });
          createdTabId = await until(cx, () => {
            const sp = spaces().find(s => s.id === targetSpace.id);
            return sp?.tabs?.find(t => !knownBeforeTabs.has(t.id))?.id ?? null;
          });
          if (createdTabId && entry.tabIndex > 0) {
            const sp = spaces().find(s => s.id === targetSpace.id);
            const maxIdx = sp?.tabs?.length ?? 1;
            const wantIdx = Math.max(1, Math.min(maxIdx, entry.tabIndex));
            run("tab.move", { id: createdTabId, index: wantIdx });
          }
        } else {
          run("space.new", {
            ...(entry.spaceNamed && entry.spaceName ? { name: entry.spaceName } : {}),
            ...(firstFolder ? { folder: firstFolder } : {}),
            ...(machine ? { machine } : {}),
            ...(argv ? { argv } : {}),
            tab: entry.tabNamed && entry.tabName ? entry.tabName : undefined,
            focus: true,
          });
          const newSp = await until(cx, () => spaces().find(s => !knownBeforeSpaces.has(s.id)));
          createdTabId = newSp?.tabs?.[0]?.id ?? null;
        }

        if (createdTabId && rest.length) {
          let lastPane = await until(cx, () => panes().find(p => p.tab === createdTabId)?.pane ?? null);
          for (const extra of rest) {
            if (!lastPane) break;
            const beforePanes = new Set(panes().filter(p => p.tab === createdTabId).map(p => p.pane));
            const exOk = await dirExists(extra.cwd, machine);
            run("pane.split", {
              pane: lastPane,
              direction: "right",
              ...(exOk && extra.cwd ? { folder: extra.cwd } : {}),
              ...(extra.resumeArgv ? { argv: extra.resumeArgv } : {}),
            });
            const spawned = await until(cx, () => panes().find(p => p.tab === createdTabId && !beforePanes.has(p.pane))?.pane ?? null);
            if (spawned) lastPane = spawned;
          }
        }

        const resuming = entry.panes.some(p => Boolean(p.resumeArgv));
        const label = entry.tabName || entry.spaceName || "Tab";
        notify({
          title: `已恢复标签页: ${label}`,
          body: resuming ? "已自动续接原 Agent 会话上下文" : (firstFolder || ""),
          level: "success",
          timeout: 2000,
        });
      } catch (e) {
        notify({ title: "恢复标签页失败", body: String(e).slice(0, 140), level: "error" });
      }
    });
  }

  render() {
    return div();
  }
}

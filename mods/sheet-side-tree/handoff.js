// Structured multi-agent handoff engine:
// - Quick mode: captures terminal tail + Git workspace snapshot into /tmp/herdr-handoffs/
// - Deep mode: asks the source agent to write a structured handoff note, then appends Git snapshot
// - Supports both existing running agents (hc send) and new tabs (tab.new)
// - Queues automatically if source agent is currently working, with cancel support
import { agents, checking, exec, hc, notify, panes, readTextFile, run, spaces, terminals, writeTextFile } from "herdr";
import { extractSummary } from "./utils.js";

export const HANDOFF_TEMPLATES = [
  { id: "continue", short: "继续", label: "Continue coding", prompt: "请阅读交接单并直接继续完成未完成任务，完成后运行相关验证。" },
  { id: "review", short: "Review", label: "Code review", prompt: "请阅读交接单并对本次改动进行 Code Review，重点指出潜在 Bug、边界问题、设计缺陷与改进建议。" },
  { id: "test", short: "测试", label: "Write tests", prompt: "请阅读交接单并针对改动补充单元测试/集成测试，运行并确认全部通过。" },
  { id: "default", short: "接手", label: "Summarize & take over", prompt: "请先用 5 行以内确认交接单中的目标、已完成与未完成事项，然后接着推进后续工作。" },
];

const MODE_KEY = "handoff.mode";
const TPL_KEY = "handoff.template";
const HANDOFF_DIR = "/tmp/herdr-handoffs";
const KEEP_FILES = 20;
const DEEP_TIMEOUT_MS = 90 * 1000;

export function getSavedMode() {
  return localStorage.getItem(MODE_KEY) === "deep" ? "deep" : "quick";
}

export function setSavedMode(mode) {
  localStorage.setItem(MODE_KEY, mode === "deep" ? "deep" : "quick");
}

export function getSavedTemplateId() {
  const id = localStorage.getItem(TPL_KEY);
  return HANDOFF_TEMPLATES.some(t => t.id === id) ? id : HANDOFF_TEMPLATES[0].id;
}

export function setSavedTemplateId(id) {
  localStorage.setItem(TPL_KEY, id);
}

export function templateById(id) {
  return HANDOFF_TEMPLATES.find(t => t.id === id) ?? HANDOFF_TEMPLATES[0];
}

export function runningAgentTargets(excludeAddress, currentSpaceId) {
  const list = agents();
  const spMap = new Map(spaces().map(s => [s.id, s]));
  const statusRank = { idle: 0, done: 1, blocked: 2, working: 3 };
  return list
    .filter(a => a.address && a.address !== excludeAddress)
    .map(a => {
      const sp = spMap.get(a.space);
      const name = a.pane_name || (a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : null) || a.program?.name || a.address;
      return {
        kind: "running",
        key: `run:${a.address}`,
        address: a.address,
        pane: a.pane,
        space: a.space,
        spaceName: sp?.name ?? a.space_name ?? "",
        sameSpace: a.space === currentSpaceId,
        label: name,
        programName: a.program?.name || a.app || "Agent",
        icon: a.program?.icon || null,
        tint: Boolean(a.program?.tint),
        status: a.status || "idle",
      };
    })
    .sort((a, b) => Number(b.sameSpace) - Number(a.sameSpace)
      || (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9)
      || a.label.localeCompare(b.label));
}

function makeTimestamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function sourceStatus(address) {
  const a = agents().find(x => x.address === address);
  if (a) return a.status;
  const t = terminals().find(x => x.address === address);
  if (!t || t.state !== "live") return "gone";
  return t.status === "error" ? "blocked" : t.status || "idle";
}

function resolveCwd(req) {
  const allPanes = panes();
  const hit = allPanes.find(p => (req.pane && p.pane === req.pane) || p.terminal === req.address)?.cwd;
  if (hit) return hit;
  const sp = spaces().find(s => s.id === req.space);
  if (!sp) return "";
  const tabs = new Set((sp.tabs ?? []).map(t => t.id));
  return allPanes.find(p => tabs.has(p.tab) && p.cwd)?.cwd || sp.folder || "";
}

async function collectGitSnapshot(cwd, on) {
  if (!cwd) return "";
  const opts = { cwd, on, timeout: 4000 };
  const top = await exec("git", ["rev-parse", "--show-toplevel"], opts).catch(() => null);
  if (!top || top.code !== 0) return "";
  const [branch, status, stat, log] = await Promise.all([
    exec("git", ["branch", "--show-current"], opts).catch(() => null),
    exec("git", ["status", "-s"], opts).catch(() => null),
    exec("git", ["diff", "--stat"], opts).catch(() => null),
    exec("git", ["log", "-n", "3", "--oneline"], opts).catch(() => null),
  ]);
  const lines = ["## Git Snapshot", ""];
  const br = branch?.code === 0 ? branch.stdout.trim() : "";
  if (br) lines.push(`- **Branch**: \`${br}\``);
  lines.push(`- **Repo**: \`${top.stdout.trim()}\``);
  const st = status?.code === 0 ? status.stdout.trim() : "";
  if (st) {
    lines.push("", "### Modified / Untracked Files", "```text", st.split("\n").slice(0, 40).join("\n"), "```");
  } else {
    lines.push("- **Working Tree**: clean");
  }
  const df = stat?.code === 0 ? stat.stdout.trim() : "";
  if (df) lines.push("", "### Diff Stat", "```text", df.split("\n").slice(0, 30).join("\n"), "```");
  const lg = log?.code === 0 ? log.stdout.trim() : "";
  if (lg) lines.push("", "### Recent Commits", "```text", lg, "```");
  return lines.join("\n");
}

async function readTail(address) {
  try {
    const res = await hc(["read", "--lines", "150", address]);
    if (res.code === 0 && res.stdout) return extractSummary(res.stdout, 150, 6000);
  } catch {}
  return "";
}

async function ensureAndPruneDir(on) {
  const script = `mkdir -p "$1"; i=0; for f in $(ls -1t "$1"/handoff-*.md 2>/dev/null); do i=$((i+1)); [ "$i" -gt ${KEEP_FILES} ] && rm -f "$f"; done`;
  await exec("sh", ["-c", script, "handoff-dir", HANDOFF_DIR], { on, timeout: 4000 }).catch(() => {});
}

async function writeHandoffFile(filePath, content, on, expected = null) {
  await ensureAndPruneDir(on);
  if (!on) {
    await writeTextFile(filePath, content, expected);
    return;
  }
  const res = await exec("sh", ["-c", 'printf "%s" "$2" > "$1"', "handoff-write", filePath, content], { on, timeout: 5000 });
  if (res.code !== 0) throw new Error(res.stderr || "Failed to write remote handoff file");
}

function buildQuickMarkdown(req, cwd, gitMd, tailText) {
  const tpl = templateById(req.templateId);
  const fromLabel = [req.title, req.program].filter(Boolean).join(" / ") || req.address;
  const parts = [
    `# Handoff: ${fromLabel} → ${req.target.label}`,
    "",
    `- **Generated**: ${new Date().toLocaleString()}`,
    `- **Mode**: Quick snapshot`,
    `- **Task Role**: ${tpl.label}`,
    ...(cwd ? [`- **Directory**: \`${cwd}\``] : []),
    ...(req.note ? ["", "## User Instructions", "", req.note] : []),
    ...(gitMd ? ["", gitMd] : []),
    "",
    "## Recent Terminal Output (Tail)",
    "",
    "```text",
    tailText || "(No terminal output captured)",
    "```",
    "",
  ];
  return parts.join("\n");
}

function buildKickoffPrompt(req, filePath) {
  const tpl = templateById(req.templateId);
  const fromLabel = [req.title, req.program].filter(Boolean).join(" / ") || req.address;
  const lines = [
    `[Handoff from ${fromLabel}] 请先完整读取下方交接单文件，理解上下文后再开展后续工作：`,
    `交接单：${filePath}`,
    `任务要求：${tpl.prompt}`,
  ];
  if (req.note) lines.push(`补充说明：${req.note}`);
  return lines.join("\n");
}

function makeTabName(req) {
  const tpl = templateById(req.templateId);
  const src = (req.title || req.program || "Agent").trim();
  const full = `${tpl.short} ← ${src}`;
  return full.length > 28 ? `${full.slice(0, 27)}…` : full;
}

export class HandoffManager {
  constructor(onNotify, showNotice) {
    this.onNotify = onNotify;
    this.showNotice = showNotice;
    this.jobs = [];
  }

  activeJobs() {
    return this.jobs;
  }

  cancel(id, cx) {
    const idx = this.jobs.findIndex(j => j.id === id);
    if (idx < 0) return;
    this.jobs[idx].cancelled = true;
    this.jobs.splice(idx, 1);
    this.showNotice("已取消交接", cx);
    this.onNotify(cx);
  }

  enqueue(req, cx) {
    if (checking()) return;
    // Replace any existing pending job for the same source address.
    for (const j of this.jobs) if (j.req.address === req.address) j.cancelled = true;
    this.jobs = this.jobs.filter(j => !j.cancelled);

    const st = sourceStatus(req.address);
    const job = {
      id: req.id || `${Date.now()}-${Math.random()}`,
      req,
      phase: st === "working" ? "waiting" : "starting",
      detail: st === "working"
        ? `等待 ${req.title || "源 Agent"} 本轮结束 → ${req.target.label}`
        : `正在交接 ${req.title || "Agent"} → ${req.target.label}…`,
      startedAt: Date.now(),
      cancelled: false,
    };
    this.jobs.push(job);
    this.onNotify(cx);
    if (job.phase === "starting") this.runJob(job, cx);
  }

  tick(cx) {
    if (checking() || !this.jobs.length) return;
    for (const job of [...this.jobs]) {
      if (job.cancelled || job.phase !== "waiting") continue;
      const st = sourceStatus(job.req.address);
      if (st === "gone") {
        this.finish(job, cx, "源 Agent 已关闭，交接取消", "warning");
        continue;
      }
      if (st === "blocked") {
        const nextDetail = `${job.req.title || "源 Agent"} 等待你确认，处理后自动交接 → ${job.req.target.label}`;
        if (job.detail !== nextDetail) {
          job.detail = nextDetail;
          this.onNotify(cx);
        }
        continue;
      }
      if (st !== "working") {
        job.phase = "starting";
        job.detail = `源 Agent 已完成，正在交接 → ${job.req.target.label}…`;
        this.onNotify(cx);
        this.runJob(job, cx);
      }
    }
  }

  finish(job, cx, noticeText, level = null) {
    this.jobs = this.jobs.filter(j => j.id !== job.id);
    if (noticeText) {
      this.showNotice(noticeText, cx);
      if (level) notify({ title: level === "success" ? "Handoff ready" : "Handoff", body: noticeText, level, timeout: 3000 });
    }
    this.onNotify(cx);
  }

  runJob(job, cx) {
    const req = job.req;
    const sp = spaces().find(s => s.id === req.space);
    const on = sp?.machine ?? null;
    const cwd = resolveCwd(req);
    const slug = (req.address || "agent").replace(/[^a-zA-Z0-9_-]/g, "_");
    const filePath = `${HANDOFF_DIR}/handoff-${makeTimestamp()}-${slug}.md`;

    cx.spawn(async cx => {
      try {
        let ready = false;
        if (req.mode === "deep") {
          ready = await this.runDeepSummary(job, filePath, cwd, on, cx);
          if (job.cancelled) return;
        }
        if (!ready) {
          job.phase = "packing";
          job.detail = `正在打包上下文 → ${req.target.label}…`;
          this.onNotify(cx);
          const [gitMd, tailText] = await Promise.all([collectGitSnapshot(cwd, on), readTail(req.address)]);
          if (job.cancelled) return;
          const md = buildQuickMarkdown(req, cwd, gitMd, tailText);
          await writeHandoffFile(filePath, md, on);
        }
        if (job.cancelled) return;
        await this.deliver(job, filePath, cwd, cx);
      } catch (e) {
        if (!job.cancelled) this.finish(job, cx, `交接失败：${String(e?.message || e).slice(0, 80)}`, "error");
      }
    });
  }

  async runDeepSummary(job, filePath, cwd, on, cx) {
    const req = job.req;
    const st = sourceStatus(req.address);
    if (st === "blocked" || st === "gone") return false;

    job.phase = "summarizing";
    job.detail = `等待 ${req.title || "源 Agent"} 生成深度交接单…`;
    this.onNotify(cx);
    await ensureAndPruneDir(on);

    const tpl = templateById(req.templateId);
    const deepPrompt = [
      `请把你当前任务的交接文档直接写入文件：${filePath}`,
      "使用精炼结构化 Markdown，包含：1) 任务目标 2) 已完成改动与涉及文件 3) 关键设计决策 4) 未完成事项与已知风险 5) 验证情况 6) 建议下一步。",
      `下游接手角色：${tpl.label}${req.note ? `；用户补充要求：${req.note}` : ""}。写完文件后只需简短回复“交接单已生成”。`,
    ].join("\n");

    const sendRes = await hc(["send", req.address, deepPrompt]);
    if (sendRes.code !== 0) return false;

    const finalize = async (text) => {
      if (typeof text !== "string" || text.trim().length <= 40) return false;
      const gitMd = await collectGitSnapshot(cwd, on);
      if (gitMd && !text.includes("## Git Snapshot")) {
        const extra = [text.trimEnd(), "", "---", "", gitMd, ""].join("\n");
        await writeHandoffFile(filePath, extra, on, text).catch(() => {});
      }
      return true;
    };

    const deadline = Date.now() + DEEP_TIMEOUT_MS;
    let sawWorking = false;
    while (!job.cancelled && Date.now() < deadline) {
      await cx.sleep(1000);
      if (job.cancelled) return false;
      const cur = sourceStatus(req.address);
      if (cur === "working") sawWorking = true;
      if (cur === "gone") return false;
      const text = await readTextFile(filePath, { on }).catch(() => null);
      const written = typeof text === "string" && text.trim().length > 40;
      if (written && (sawWorking ? cur !== "working" : Date.now() - job.startedAt > 6000)) {
        return await finalize(text);
      }
      if (sawWorking && cur !== "working" && cur !== "blocked") {
        await cx.sleep(1000);
        const retry = await readTextFile(filePath, { on }).catch(() => null);
        return await finalize(retry);
      }
    }
    return false;
  }

  async deliver(job, filePath, cwd, cx) {
    const req = job.req;
    const target = req.target;
    const kickoff = buildKickoffPrompt(req, filePath);

    if (target.kind === "running") {
      const res = await hc(["send", target.address, kickoff]);
      if (res.code !== 0) throw new Error(res.stderr || `hc send failed (${res.code})`);
      if (target.pane) run("pane.focus", { pane: target.pane });
      else run("terminal.peek", { terminal: target.address });
    } else {
      run("tab.new", {
        space: req.space,
        ...(cwd ? { folder: cwd } : {}),
        name: makeTabName(req),
        argv: target.argv,
        task: kickoff,
        focus: true,
      });
    }

    if (req.closeSource) {
      if (req.hasPane && req.pane) run("pane.close", { pane: req.pane });
      else if (req.address) run("terminal.kill", { terminal: req.address });
    }

    this.finish(job, cx, `已交接：${req.title || req.address} → ${target.label}`, "success");
  }
}

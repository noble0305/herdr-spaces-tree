import { setShared, shared } from "herdr";

export function agentDuration(since) {
  if (!since) return "";
  const m = Math.floor((Date.now() - since) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function cleanTerminalLines(rawText) {
  if (!rawText) return [];
  const noAnsi = rawText.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
  const lines = noAnsi.replace(/\r\n/g, "\n").split("\n").map(l => {
    const idx = l.lastIndexOf("\r");
    return (idx >= 0 ? l.slice(idx + 1) : l).trimEnd();
  });
  const cleaned = [];
  let prev = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^[─━═\-_.~*·•│╭╮╰╯┌┐└┘├┤┬┴┼\s]{3,}$/.test(trimmed) || trimmed === prev) continue;
    prev = trimmed;
    cleaned.push(line);
  }
  return cleaned;
}

export function extractSummary(rawText, maxLines = 60, maxChars = 1500) {
  const tail = cleanTerminalLines(rawText).slice(-maxLines).join("\n");
  return tail.length > maxChars ? `...\n${tail.slice(-maxChars)}` : tail;
}

const NOISE_LINE = /^(?:[>❯›$%#]+\s*|\?\s*for\s+shortcuts.*|esc\s+to\s+(?:cancel|interrupt|close).*|(?:shift\+)?tab\s+to\s+.*|ctrl\+[a-z]\b.*|press\s+enter\b.*|type\s+a\s+message.*)$/i;

export function extractLastLine(rawText, maxLen = 110) {
  const lines = cleanTerminalLines(rawText);
  for (let i = lines.length - 1; i >= 0; i--) {
    const text = lines[i].replace(/^[│┃|]\s*/, "").replace(/\s*[│┃|]$/, "").replace(/\s+/g, " ").trim();
    if (!text || text.length < 2 || NOISE_LINE.test(text)) continue;
    return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
  }
  return "";
}

export function matchesTokens(haystack, tokens) {
  if (!tokens.length) return true;
  const low = haystack.toLowerCase();
  return tokens.every(tok => low.includes(tok));
}

export function sortSpaceAgents(list, savedIds) {
  if (!Array.isArray(savedIds) || !savedIds.length) return list;
  const rank = new Map(savedIds.map((id, i) => [id, i]));
  return [...list].sort((a, b) => (rank.get(a.address) ?? 1e9) - (rank.get(b.address) ?? 1e9));
}

const AUTO_APPROVE_KEY = "spacesTree.autoApprove";
const AUTO_FLAGS = {
  antigravity: "--dangerously-skip-permissions",
  claude: "--dangerously-skip-permissions",
  codex: "--dangerously-bypass-approvals-and-sandbox",
  gemini: "--yolo",
};

export function isAutoApproveEnabled() {
  const s = shared(AUTO_APPROVE_KEY);
  if (typeof s === "boolean") return s;
  const val = localStorage.getItem(AUTO_APPROVE_KEY);
  return val === null ? true : val === "true";
}

export function setAutoApproveEnabled(enabled) {
  const v = Boolean(enabled);
  setShared(AUTO_APPROVE_KEY, v);
  localStorage.setItem(AUTO_APPROVE_KEY, String(v));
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

export function withAutoApprove(argv, programKey = "", enabled = isAutoApproveEnabled()) {
  if (!Array.isArray(argv) || !argv.length) return argv;
  const tool = detectToolKey(argv, programKey);
  const flag = AUTO_FLAGS[tool];
  if (!flag) return [...argv];
  if (!enabled) return argv.filter(x => x !== flag);
  return argv.includes(flag) ? [...argv] : [...argv, flag];
}

export function defaultRunForTool(programKey) {
  const tool = detectToolKey([], programKey);
  if (tool === "antigravity") return ["agy"];
  if (tool === "claude") return ["claude"];
  if (tool === "codex") return ["codex", "--no-daemon"];
  if (tool === "gemini") return ["gemini"];
  return programKey ? [programKey] : null;
}

export function buildResumeArgv(entry, autoApprove = isAutoApproveEnabled()) {
  const base = Array.isArray(entry?.run) && entry.run.length ? [...entry.run] : defaultRunForTool(entry?.programKey);
  if (!base || !base.length) return null;
  const tool = detectToolKey(base, entry?.programKey);
  if (tool === "codex") {
    const cmd = base[0];
    const flags = base.slice(1).filter(x => x !== "resume" && x !== "--last");
    if (autoApprove && !flags.includes("--dangerously-bypass-approvals-and-sandbox")) {
      flags.push("--dangerously-bypass-approvals-and-sandbox");
    }
    return [cmd, ...flags, "resume", "--last"];
  }
  let out = withAutoApprove(base, tool, autoApprove);
  if ((tool === "antigravity" || tool === "claude") && !out.includes("--continue") && !out.includes("-c")) {
    out = [...out, "--continue"];
  } else if (tool === "gemini" && !out.includes("--resume") && !out.includes("-r")) {
    out = [...out, "--resume", "latest"];
  }
  return out;
}

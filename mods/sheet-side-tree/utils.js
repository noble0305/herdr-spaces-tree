export function agentDuration(since) {
  if (!since) return "";
  const m = Math.floor((Date.now() - since) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function extractSummary(rawText) {
  if (!rawText) return "";
  const noAnsi = rawText.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
  const lines = noAnsi.replace(/\r\n/g, "\n").split("\n").map(l => {
    const idx = l.lastIndexOf("\r");
    return (idx >= 0 ? l.slice(idx + 1) : l).trimEnd();
  });
  const cleaned = [];
  let prev = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^[─━═\-_.~*·•\s]{4,}$/.test(trimmed) || trimmed === prev) continue;
    prev = trimmed;
    cleaned.push(line);
  }
  const tail = cleaned.slice(-60).join("\n");
  return tail.length > 1500 ? `...\n${tail.slice(-1500)}` : tail;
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

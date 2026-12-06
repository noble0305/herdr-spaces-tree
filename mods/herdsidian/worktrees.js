// The worktrees of one repo: the list command, its -z output parsed, and which worktree a folder or an agent is in.
// Pure (no herdr, gpui-kit or gpui-base import), so Node tests import it.
import { QUIET } from "./changes.js";
import { under } from "./context.js";

export const listArgs = (cwd) => [...QUIET, "-C", cwd, "worktree", "list", "--porcelain", "-z"];

// Records end with an empty field; each field is "key" or "key value". The first record is the main checkout (or the bare repo).
export function parseWorktrees(stdout) {
  const out = [];
  let tree = null;
  for (const field of stdout.split("\0")) {
    if (!field) { tree = null; continue; }
    const cut = field.indexOf(" "), key = cut < 0 ? field : field.slice(0, cut), value = cut < 0 ? "" : field.slice(cut + 1);
    if (key === "worktree") out.push(tree = { path: value, head: null, branch: null, bare: false, prunable: false, locked: false });
    else if (!tree) continue;
    else if (key === "HEAD") tree.head = value;
    else if (key === "branch") tree.branch = value.replace(/^refs\/heads\//, "");
    else if (["bare", "prunable", "locked"].includes(key)) tree[key] = true;
  }
  return out;
}

// A worktree can sit in a folder of the main checkout (agents make them there): the deepest root wins.
export const deepest = (trees, cwd) => trees.reduce((best, tree) =>
  (typeof cwd === "string" && under(cwd, tree.path) && tree.path.length > (best?.path.length ?? -1) ? tree : best), null);

// Map of worktree path -> the agents whose pane is inside it, on the repo's machine.
export function agentsOf(trees, { agents, panes, spaces, on }) {
  const out = new Map();
  for (const agent of agents) {
    if ((spaces.find((s) => s.id === agent.space)?.machine ?? null) !== (on ?? null)) continue;
    const tree = deepest(trees, panes.find((p) => p.pane === agent.pane)?.cwd);
    if (tree) out.set(tree.path, [...(out.get(tree.path) ?? []), agent]);
  }
  return out;
}

export const agentName = (agent) => agent.program?.name ?? agent.app ?? "Agent";

// What the list and the bar call a worktree.
export const nameOf = (tree) => tree.branch ?? (tree.head ? tree.head.slice(0, 7) : "detached");

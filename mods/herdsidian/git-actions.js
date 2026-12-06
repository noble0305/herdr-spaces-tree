// The Git tab's write actions, pure: the command builders, the branch-name pre-check, the disabled reasons, the confirm
// texts, the re-check compare and the outcome of a result. No herdr, gpui-kit or gpui-base import, so Node tests import it.
import { fold, folderOf } from "./git-model.js";

// The six buttons. Switch is not one of them: the branch list starts it (ADR-0021).
export const ACTIONS = ["fetch", "pull", "push", "branch", "stash", "pop"];
// Stage, Unstage and Discard are the Changes tab's: the shared lock's "<Label> is running" names them (ADR-0018).
export const LABELS = { fetch: "Fetch", pull: "Pull", push: "Push", branch: "Branch", stash: "Stash", pop: "Pop", switch: "Switch",
  stage: "Stage", unstage: "Unstage", discard: "Discard" };
const NETWORK_TIMEOUT_MS = 120000;
// Herdr's exec default when no timeout is passed.
export const DEFAULT_TIMEOUT_MS = 30000;

const STALE_TEXT = "The repo changed since you asked. Check again.";
export const BAD_NAME = "Not a valid branch name";
export const CURRENT = "Current branch";
export const CHECK_FAILED = "Could not check the name";
const STASH_TEXT = "Stash or commit them, then switch.";
const MOVED_TEXT = "Some files changed: check the repo in a terminal.";
const KEPT_TEXT = "The stash was kept (stash@{0}).";

// A network command never asks for a password: env turns the prompt off for git only.
const network = (root, ...rest) => ({ cmd: "env", args: ["GIT_TERMINAL_PROMPT=0", "git", "-C", root, ...rest], timeout: NETWORK_TIMEOUT_MS });

// Each builder -> { cmd, args, timeout? }. One argument per value, no shell; nothing can force, delete or skip hooks.
export const fetchCommand = (root) => network(root, "fetch", "--all");
export const pullCommand = (root) => network(root, "pull", "--ff-only", "--no-rebase", "--no-autostash");
export const pushCommand = (root, { branch, remote, remoteRef, publish }) => (publish
  ? network(root, "push", "--set-upstream", remote, `refs/heads/${branch}:refs/heads/${branch}`)
  : network(root, "push", remote, `refs/heads/${branch}:${remoteRef}`));
export const branchCommand = (root, name) => ({ cmd: "git", args: ["-C", root, "switch", "-c", name] });
export const stashCommand = (root, message) => {
  const text = String(message ?? "").trim();
  return { cmd: "git", args: ["-C", root, "stash", "push", "--include-untracked", ...(text ? ["-m", text] : [])] };
};
export const popCommand = (root) => ({ cmd: "git", args: ["-C", root, "stash", "pop"] });
// The branch list's target (switchTargets). git carries the changes or refuses; --no-overwrite-ignore keeps an ignored file
// (.env) that the target tracks, and --no-recurse-submodules the ones of a submodule.
export const switchCommand = (root, target) => ({ cmd: "git", timeout: NETWORK_TIMEOUT_MS,
  args: ["-C", root, "switch", "--no-guess", "--no-overwrite-ignore", "--no-recurse-submodules", target.local] });
// A remote target first gets its local branch, with no file touched: `switch -c --track` moves the files before it makes the
// ref and the tracking, and a failure there leaves them on the old branch. The full ref, so a tag or a local branch named
// origin/x is never the start.
export const trackCommand = (root, target) => ({ cmd: "git", timeout: NETWORK_TIMEOUT_MS, args: ["-C", root, "branch", "--track", target.local, target.full] });
export const checkNameCommand = (root, name) => ({ cmd: "git", args: ["-C", root, "check-ref-format", "--branch", name] });

// The pure part of AC52; git's check-ref-format does the rest. "@{" is refused because git expands "@{-1}" to a branch.
export const branchNameError = (name) => {
  const text = String(name ?? "").trim();
  return !text || text.startsWith("-") || text.includes("@{") ? BAD_NAME : null;
};

// Q4: origin when it is listed, else the only remote, else none.
export const publishRemote = (remotes) => (remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null);

const WITH_REMOTE = ["fetch", "pull", "push"];
const LOCAL_STATE = ["pull", "branch", "stash", "pop", "switch"];

// The remotes an action names on git's command line: Fetch all of them, Pull the upstream's, Push the one it pushes to.
function remotesUsed(action, snap) {
  if (action === "fetch") return snap.remotes;
  if (action === "pull") return [snap.upstream?.remote];
  if (action === "push") return [snap.upstream ? snap.upstream.remote : publishRemote(snap.remotes)];
  return [];
}

// AC48: the first cause that applies, in the plan's order.
export function disabledReason(action, snap, running) {
  if (running) return `${LABELS[running.action]} is running`;
  if (!snap || snap.error) return "Cannot read the repo state";
  if (action !== "fetch" && !snap.head) return "No commits yet";
  if (WITH_REMOTE.includes(action) && !snap.remotes?.length) return "No remote";
  // R14: git would read a remote named like a flag as an option.
  if (remotesUsed(action, snap).some((r) => r?.startsWith("-"))) return "A remote name starts with -: use a terminal";
  if ((action === "pull" || action === "push") && !snap.branch) return "Detached HEAD";
  if (LOCAL_STATE.includes(action)) {
    if (snap.op) return `Finish the ${snap.op} first`;
    if (snap.unmerged > 0) return "Resolve the conflicts first";
  }
  if (action === "switch" && snap.oldGit) return "Needs git 2.23 or newer";
  if (action === "pull" && !snap.upstream) return "No upstream branch";
  if (action === "push") {
    if (snap.upstream?.remote === ".") return "Upstream is a local branch";
    if (snap.upstream && snap.ahead === 0) return "Nothing to push";
    if (!snap.upstream && !publishRemote(snap.remotes)) return "Several remotes: push from a terminal";
  }
  if (action === "stash" && snap.changed === 0) return "Nothing to stash";
  if (action === "pop" && !snap.stash) return "No stash";
  return null;
}

// The button the bar highlights: what the branch needs next, when it can run. Not by the lock: the bar must not move while an action runs.
export function mainAction(snap) {
  const next = snap.behind > 0 ? "pull" : snap.ahead > 0 || !snap.upstream ? "push" : "fetch";
  return disabledReason(next, snap, null) ? "fetch" : next;
}

// "a/b/c" -> ["a", "a/b"]
const foldersOf = (name) => name.split("/").slice(0, -1).map((_part, i, parts) => parts.slice(0, i + 1).join("/"));
const byDate = (a, b) => (b.at ?? -1) - (a.at ?? -1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// The branches a switch can go to, in the order the list draws them: the local ones (the current first), then the remote
// ones with no local branch of their name. `reason`: why it cannot be picked, or null.
// A new branch cannot be a folder of another one, or the other way round. On a volume that folds case, a folder spelled
// another way (Team/x, team/y) would put the ref under a name that HEAD does not have.
export function switchTargets(snap) {
  const refs = snap?.refs ?? [], heads = refs.filter((r) => r.kind === "local"), names = new Set(heads.map((r) => r.name));
  const same = new Map(), inside = new Map(); // folded name -> names; folded folder -> [[its spelling, a name in it]]
  for (const name of names) {
    const key = fold(name);
    same.set(key, [...(same.get(key) ?? []), name]);
    for (const folder of foldersOf(name)) {
      const known = inside.get(fold(folder)) ?? [];
      if (!known.some(([spelling]) => spelling === folder)) inside.set(fold(folder), [...known, [folder, name]]);
    }
  }
  const twin = (name) => same.get(fold(name))?.find((other) => other !== name);
  const badName = (name) => (name.startsWith("-") || name === "HEAD" || name === "@" ? "Use a terminal for this name" : null);
  const conflict = (name) => (name ? `Conflicts with ${name}` : null);
  const target = (ref, local, remote, reason) => ({ full: ref.full, kind: ref.kind, name: ref.name, local, remote, sha: ref.sha, at: ref.at ?? null,
    worktree: ref.worktree ?? null, reason });
  const local = heads.map((ref) => target(ref, ref.name, null, ref.current ? CURRENT
    : ref.worktree ? `Open in ${folderOf(ref.worktree)}` : badName(ref.name) ?? conflict(twin(ref.name))));
  const remote = refs.filter((r) => r.kind === "remote").map((ref) => {
    // A remote's name can have a slash: never cut at the first one.
    const owners = (snap.remotes ?? []).filter((r) => ref.name.startsWith(`${r}/`)).sort((a, b) => b.length - a.length), owner = owners[0] ?? null;
    const name = ref.name.slice((owner ?? ref.name.split("/")[0]).length + 1), key = fold(name);
    const respelled = (f) => inside.get(fold(f))?.find(([spelling]) => spelling !== f)?.[1];
    const folder = () => foldersOf(name).map((f) => same.get(fold(f))?.[0] ?? respelled(f)).find(Boolean) ?? inside.get(key)?.[0][1];
    return target(ref, name, owner, badName(name)
      ?? (!owner ? "Unknown remote" : owners.length > 1 ? "Several remotes match: use a terminal"
        : owner.startsWith("-") ? "A remote name starts with -: use a terminal" : conflict(twin(name) ?? folder())));
  }).filter((t) => !names.has(t.local));
  const current = heads.find((r) => r.current)?.full;
  return { local: local.sort((a, b) => (b.full === current) - (a.full === current) || byDate(a, b)), remote: remote.sort(byDate) };
}

// The target a press or a re-check names, when it can be picked now; else null.
export function pickable(snap, wanted) {
  const { local, remote } = switchTargets(snap);
  return [...local, ...remote].find((t) => t.full === wanted?.full && t.sha === wanted.sha && !t.reason) ?? null;
}

// What the card shows and what the re-check compares. Push publishes when the branch has no upstream. `target`: Switch only.
export function cardOf(action, snap, target) {
  const publish = action === "push" && !snap.upstream;
  return {
    action, root: snap.root, on: snap.on ?? null, head: snap.head, branch: snap.branch, upstream: snap.upstream, op: snap.op,
    changed: snap.changed, stash: snap.stash, publish,
    remote: snap.upstream ? snap.upstream.remote : publishRemote(snap.remotes ?? []), remoteRef: snap.upstream?.ref ?? null,
    ...(action === "switch" ? { target } : {}),
  };
}

function switchText({ target, changed, branch, head }) {
  const text = [target.kind === "local" ? `Switch to ${target.local}?` : `Create ${target.local} from ${target.name} and switch to it?`];
  if (changed) text.push(`Your ${changed === 1 ? "changed file comes" : `${changed} changed files come`} along; git stops if the switch would overwrite one.`);
  if (!branch) text.push(`HEAD is detached at ${head.slice(0, 7)}: commits on no branch are left behind, so keep that hash.`);
  return text.join(" ");
}

// AC46, word for word.
export function confirmText(card, input) {
  switch (card.action) {
    case "pull":
      return `Pull ${card.upstream.short} into ${card.branch}? Fast-forward only: no merge commit, no rebase. Your uncommitted changes stay; git stops if an incoming change touches a file you changed.`;
    case "push":
      return card.publish
        ? `Publish ${card.branch} to ${card.remote}/${card.branch} and track it?`
        : `Push ${card.branch} to ${card.upstream.short}? No force: git refuses if the remote has commits you do not have.`;
    case "branch":
      return `Create ${String(input ?? "").trim()} at ${card.head.slice(0, 7)} and switch to it? Your files do not change.`;
    case "stash":
      return `Stash ${card.changed} changed ${card.changed === 1 ? "file" : "files"}, untracked files included? They leave the working tree; Pop brings them back.`;
    case "pop":
      return `Apply and drop stash@{0} (${card.stash.message})? If it conflicts, git keeps the stash.`;
    case "switch":
      return switchText(card);
    default:
      return "";
  }
}

const sameUpstream = (a, b) => (a && b ? a.remote === b.remote && a.ref === b.ref && a.short === b.short : a === b);

// AC47 and D4: the fresh snapshot must match what the card showed, and the action must still be enabled on it.
export function sameForAction(card, fresh) {
  if (!fresh || fresh.error) return false;
  if (fresh.root !== card.root || (fresh.on ?? null) !== card.on) return false;
  if (fresh.branch !== card.branch || !sameUpstream(fresh.upstream, card.upstream) || fresh.op !== card.op) return false;
  if (card.action === "branch" && fresh.head !== card.head) return false;
  if (card.action === "switch" && (fresh.head !== card.head || fresh.changed !== card.changed || !pickable(fresh, card.target))) return false;
  if (card.action === "stash" && fresh.changed !== card.changed) return false;
  if (card.action === "pop" && fresh.stash?.hash !== card.stash?.hash) return false;
  // A publish must still go to the remote the card named.
  if (card.action === "push" && cardOf("push", fresh).remote !== card.remote) return false;
  return disabledReason(card.action, fresh, null) === null;
}

// The command a confirmed card runs. `input` is the Branch name or the Stash message.
export function commandOf(card, input) {
  switch (card.action) {
    case "fetch": return fetchCommand(card.root);
    case "pull": return pullCommand(card.root);
    case "push": return pushCommand(card.root, card);
    case "branch": return branchCommand(card.root, String(input ?? "").trim());
    case "stash": return stashCommand(card.root, input);
    case "pop": return popCommand(card.root);
    case "switch": return switchCommand(card.root, card.target);
    default: return null;
  }
}

// Output lines a person can read: no empty line, no hint.
export const linesOf = (text) => String(text ?? "").split(/\r\n|\n|\r/).map((l) => l.trimEnd()).filter((l) => l && !l.trimStart().startsWith("hint:"));
export const fullOf = (stdout, stderr) => [stdout, stderr].filter(Boolean).join("\n");
const base = (card) => ({ action: card.action, root: card.root, on: card.on });

// A switch that ended with an error can have changed the branch (a post-checkout hook that fails) or some files. `fresh`:
// the snapshot read after it, or null. -> the outcome when the repo is on the target now, else null.
function landed(card, lines, full, fresh) {
  if (card.action !== "switch" || !fresh || fresh.error || card.branch === card.target.local || fresh.branch !== card.target.local) return null;
  return { ...base(card), kind: "failed", title: "Switched, with an error",
    lines: [`Now on ${card.target.local}, but git reported an error (a hook can do this).`, ...lines], full };
}
// What else a failed switch left: other files, or the new branch of a remote target. Nothing deletes that branch.
function leftBy(card, fresh) {
  if (card.action !== "switch" || !fresh || fresh.error) return [];
  const { kind, local } = card.target, made = kind === "remote" && fresh.refs.some((r) => r.kind === "local" && r.name === local);
  return [...(fresh.changed !== card.changed ? [MOVED_TEXT] : []),
    ...(made ? [`Branch ${local} was created; you are still on ${card.branch ?? "the same commit"}.`] : [])];
}

// AC50, AC53. `result` is exec's { code, stdout, stderr }; `extra.stash` is the top stash read again after the action (R7),
// `extra.fresh` the snapshot read again after a failed Switch.
export function outcomeOf(card, result, extra = {}) {
  const { code, stdout = "", stderr = "" } = result;
  const label = LABELS[card.action];
  const full = fullOf(stdout, stderr);
  if (code === 0) {
    if (card.action === "switch") return { ...base(card), kind: "done", title: `${label} done`, lines: [`Now on ${card.target.local}`], full };
    const first = linesOf(stdout)[0] ?? linesOf(stderr)[0];
    return { ...base(card), kind: "done", title: `${label} done`, lines: first ? [first] : [], full };
  }
  const err = linesOf(stderr);
  const lines = (err.length ? err : linesOf(stdout)).slice(0, 4);
  if (card.action === "pop" && card.stash && extra?.stash?.hash === card.stash.hash) lines.push(KEPT_TEXT);
  const on = landed(card, lines, full, extra?.fresh);
  if (on) return on;
  if (card.action === "switch" && /local changes .*would be overwritten/.test(stderr)) lines.push(STASH_TEXT);
  lines.push(...leftBy(card, extra?.fresh));
  return { ...base(card), kind: "failed", title: `${label} failed`, lines, full };
}

export const noAnswerText = (seconds) => `Git did not answer in ${seconds} s. Check the repo in a terminal before you try again.`;

// A rejected exec (a timeout, a start failure, a machine out of reach): git may have done part of the work.
export function noAnswerOf(card, message, { fresh = null } = {}) {
  const seconds = (commandOf(card, "").timeout ?? DEFAULT_TIMEOUT_MS) / 1000;
  const lines = [noAnswerText(seconds)], full = String(message ?? "");
  return landed(card, lines, full, fresh)
    ?? { ...base(card), kind: "no-answer", title: `${LABELS[card.action]} failed`, lines: [...lines, ...leftBy(card, fresh)], full };
}

// The re-check found another repo state: nothing ran.
export const staleOf = (card) => ({ ...base(card), kind: "stale", title: `${LABELS[card.action]} did not run`, lines: [STALE_TEXT], full: "" });

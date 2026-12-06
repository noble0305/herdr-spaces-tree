// The worktrees of the focused pane's repo: the one the person picked for Files, Changes and Git, and which of the others
// changed since it was last shown (ADR-0020). It only reads; the sidebar never changes worktree by itself.
// main.js makes one in init, before ChangesWatch. `host.cx` is used in the constructor only; `host.picked(cx)` runs when
// the folder shown changes by a pick. Spec: .spec/herdsidian-worktree-picker-specification.md.
import { exec, notify, readTextFile, window } from "herdr";
import { location } from "./files-view.js";
import { statusArgs, diffArgs, parseStatus, parseNumstat, sumStats, firstLine } from "./changes.js";
import { dirsArgs, parseDirs } from "./git-log.js";
import { folderOf } from "./git-model.js";
import { listArgs, parseWorktrees, deepest } from "./worktrees.js";

const TICK_MS = 500;
const EVERY_MS = 15000;
const RETRY_MS = 3000;
const MAX_TREES = 12;

const idOf = (on, path) => JSON.stringify([on ?? null, path]);
const machineOf = (id) => JSON.parse(id)[0];
const pathOf = (id) => JSON.parse(id)[1];

async function gitRead(args, on) {
  const r = await exec("git", args, { on });
  if (r.code !== 0) throw new Error(firstLine(r.stderr) || `git exited with ${r.code}`);
  return r.stdout;
}

const dirsIn = (path, on) => gitRead(dirsArgs(path), on).then(parseDirs, () => null);
const rootIn = async (path, on) => (await dirsIn(path, on))?.root ?? null;

// `git diff` writes the index of stat-dirty files, also with no optional locks: an agent's commit there could find it locked.
const pollDiffArgs = (root, head) => ["-c", "diff.autoRefreshIndex=false", ...diffArgs(root, head)];

// The state of one worktree: its git dir, the counts and `print`, which differs when HEAD, the branch, the files or the
// counts do. The status header is left out: a fetch moves its ahead and behind.
async function readTree({ path, head }, on) {
  const dirs = parseDirs(await gitRead(dirsArgs(path), on));
  // A folder with no .git of its own answers for the repo around it.
  if (dirs?.root !== path) return null;
  const status = await gitRead(statusArgs(path), on), { branch, entries } = parseStatus(status);
  const numstat = await gitRead(pollDiffArgs(path, branch?.head !== false), on), { add, del } = sumStats(parseNumstat(numstat));
  return { gitDir: dirs.gitDir, count: entries.length, add, del,
    print: JSON.stringify([head, branch?.name ?? null, status.slice(status.indexOf("\0") + 1), numstat]) };
}

// The top level of a listed worktree, asked once: git can list another spelling, a symlink to it, or for the first one its
// git dir (a submodule, a separate git dir). null: not known.
async function topOf(listed, linked, on) {
  // A folder that lost its .git answers for the repo around it.
  if (linked && typeof (await gitFile(listed.path, on)) !== "string") return null;
  return rootIn(listed.path, on);
}

// The text of <root>/.git (a linked worktree and a bare repo's container have that file), null: none, undefined: no answer.
const gitFile = (root, on) => readTextFile(`${root}/.git`, { on }).catch(() => undefined);

// The usable worktrees of a list, side by side. `roots`: the id of a listed path -> its top level. `own`: the dirs of the
// focused folder.
async function usable(all, on, pin, roots, own) {
  const out = await Promise.all(all.map(async (listed, i) => {
    if (listed.bare || listed.prunable) return null;
    const linked = i > 0, id = idOf(on, listed.path);
    // A listed git dir says nothing about its folder, which can move: the focused one is right, a dead one is asked again.
    if (!linked && own?.gitDir === listed.path) roots.set(id, own.root);
    else if (!linked && roots.has(id) && roots.get(id) !== listed.path && (await gitFile(roots.get(id), on)) === null) roots.delete(id);
    if (all.length > 1 && !roots.has(id)) {
      const top = await topOf(listed, linked, on);
      if (top) roots.set(id, top);
      // Its path would be a git dir: nothing to show there yet.
      else if (!linked) return null;
    }
    const path = roots.get(id) ?? listed.path;
    // Git never calls a locked worktree prunable, and the picked one must be there.
    if (linked && (listed.locked || path === pin) && (await gitFile(path, on)) === null) return null;
    return { ...listed, path };
  }));
  return out.filter(Boolean);
}

export class WorktreesWatch {
  constructor(host) {
    this.host = host;
    this.lists = new Map(); // repo (the id of its first worktree) -> its usable worktrees, as last read
    this.repos = new Map(); // the id of a folder -> { repo, root }, null: no repo
    this.roots = new Map(); // the id of a listed path -> its top level
    this.pins = new Map(); // repo -> the picked root
    this.seen = new Map(); // the id of a worktree -> its print when it was last shown (or first read)
    this.last = null; // { id, repo, at }: the worktree shown at the last read
    this.asked = null; this.at = 0; this.busy = false; this.again = false;
    // No command runs here: the first tick reads.
    host.cx.timer.every(TICK_MS, (cx) => this.tick(cx));
  }

  // Cheap: git runs when the focused folder moved or the last read is old, and never behind another window.
  tick(cx) {
    if (!window()?.active) return;
    if (JSON.stringify(location()) !== this.asked || Date.now() - this.at >= EVERY_MS) this.refresh(cx);
  }

  // The repo and the worktree of the focused folder. A folder never read is placed in the same turn, by the lists or by the
  // nearest folder above it that was read (a symlink, the container of a bare repo): a `cd` must not drop the pick until
  // git answers.
  known() {
    const { cwd, on } = location(), got = this.repos.get(idOf(on, cwd));
    if (got !== undefined) return got;
    let best = null, depth = -1;
    for (const [repo, trees] of this.lists) {
      const tree = machineOf(repo) === (on ?? null) ? deepest(trees, cwd) : null;
      if (tree && tree.path.length > depth) { best = { repo, root: tree.path }; depth = tree.path.length; }
    }
    for (let up = String(cwd ?? ""); up.lastIndexOf("/") > 0 && up.length > depth;) {
      up = up.slice(0, up.lastIndexOf("/"));
      const above = up.length > depth ? this.repos.get(idOf(on, up)) : null;
      if (above) return above;
    }
    return best;
  }

  // The usable worktrees of the repo focused now.
  get trees() {
    return this.lists.get(this.known()?.repo) ?? [];
  }

  pinned() {
    return this.pins.get(this.known()?.repo) ?? null;
  }

  // Where Files, Changes and Git look: the focused folder, or the picked worktree of its repo.
  location() {
    const where = location(), pin = this.pinned();
    return pin ? { ...where, cwd: pin } : where;
  }

  // The root of the worktree shown, or null while it is not known.
  shown() {
    return this.pinned() ?? this.known()?.root ?? null;
  }

  // The real git dir when it is not <root>/.git (a linked worktree); null otherwise and while it is not known. Only from
  // the repo focused now: the list of another one can name a path that is a new repo by now.
  gitDir(root, on) {
    const repo = this.known()?.repo, dir = repo && machineOf(repo) === (on ?? null) ? this.trees.find((tree) => tree.path === root)?.gitDir ?? null : null;
    return dir === `${root}/.git` ? null : dir;
  }

  // null follows the pane. A path of another repo (a row kept from before) picks nothing.
  pick(path, cx) {
    const repo = this.known()?.repo;
    if (!repo || (path !== null && !this.trees.some((tree) => tree.path === path))) return;
    this.move(repo, path, cx);
    this.refresh(cx);
    cx.notify();
  }

  // A pick and the end of a removed one (`gone`) take the cards and rows away also when the pane is in that same folder:
  // they can be of the repo around it.
  move(repo, path, cx, gone = false) {
    const before = this.location().cwd;
    if (path === null) this.pins.delete(repo);
    else this.pins.set(repo, path);
    if (gone || path !== null || this.location().cwd !== before) this.host.picked?.(cx);
  }

  refresh(cx) {
    if (this.busy) { this.again = true; return; }
    const where = location(), key = this.asked = JSON.stringify(where);
    this.busy = true; this.at = Date.now();
    cx.spawn(async (cx) => {
      try { await this.read(where, () => JSON.stringify(location()) === key, cx); }
      // Git or the machine did not answer: the last state stays, and the next read comes sooner.
      catch { this.at = Date.now() - EVERY_MS + RETRY_MS; }
      finally {
        this.busy = false;
        cx.notify();
        if (this.again) { this.again = false; this.refresh(cx); }
      }
    });
  }

  async read({ cwd, on }, current, cx) {
    const place = idOf(on, cwd), was = this.known();
    let r = cwd ? await exec("git", listArgs(cwd), { on }) : null;
    // The pane's folder can be gone with its worktree: the repo still answers.
    if (r && r.code !== 0 && was) r = await exec("git", listArgs(pathOf(was.repo)), { on });
    const all = r?.code === 0 ? parseWorktrees(r.stdout) : [];
    if (!all.length) {
      // A folder known to be in a repo keeps its answer: one failed command must not end a pin.
      if (current() && !was) { this.repos.set(place, null); this.last = null; }
      return;
    }
    const repo = idOf(on, all[0].path), pin = this.pins.get(repo) ?? null, old = this.lists.get(repo) ?? [];
    // With one worktree only the list runs.
    const own = all.length > 1 ? await dirsIn(cwd, on) : null;
    // The folder that holds a bare repo and its worktrees: known too, so a `cd ..` there keeps the pick.
    const box = all[0].bare ? all[0].path.slice(0, all[0].path.lastIndexOf("/")) : null;
    const boxed = box && !this.repos.get(idOf(on, box)) && typeof (await gitFile(box, on)) === "string";
    const trees = (await usable(all, on, pin, this.roots, own)).map((tree) =>
      ({ gitDir: null, count: null, add: null, del: null, print: null, active: false, ...old.find((o) => o.path === tree.path), ...tree }));
    if (!current()) return;
    // No answer keeps the root known while it is still listed; a removed one falls back to the worktree around it.
    const root = own?.root ?? (trees.find((tree) => tree.path === was?.root) ?? deepest(trees, cwd))?.path ?? null;
    if (this.last?.repo !== repo) this.last = null;
    if (boxed) this.repos.set(idOf(on, box), { repo, root: null });
    this.repos.set(place, { repo, root });
    this.lists.set(repo, trees);
    // Read again: the person can have picked during the reads above.
    const now = this.pins.get(repo);
    if (now && !trees.some((tree) => tree.path === now)) {
      this.move(repo, null, cx, true);
      notify({ title: `${folderOf(now)} was removed`, body: "Following the focused pane again.", level: "warning" });
    }
    cx.notify();
    if (all.length < 2) return;
    const first = this.shown(), order = [...trees].sort((a, b) => Number(b.path === first) - Number(a.path === first));
    const read = new Map();
    for (const tree of order.slice(0, MAX_TREES)) {
      read.set(tree.path, await readTree(tree, on).catch(() => null));
      if (!current()) return;
    }
    this.apply(repo, read, on);
  }

  // `read`: Map path -> the state read, null when git failed there (its last state stays).
  apply(repo, read, on) {
    const shown = this.shown(), now = shown && idOf(on, shown), at = Date.now();
    // The worktree left a moment ago starts again from here: its last edits were on screen. Not after a time away (another
    // repo, another app): those edits were not seen.
    if (this.last && this.last.id !== now && at - this.last.at < EVERY_MS + RETRY_MS) this.seen.delete(this.last.id);
    this.last = now && { id: now, repo, at };
    this.lists.set(repo, this.lists.get(repo).map((tree) => {
      const next = { ...tree, ...read.get(tree.path) }, id = idOf(on, tree.path);
      if (next.print !== null && (tree.path === shown || !this.seen.has(id))) this.seen.set(id, next.print);
      return { ...next, active: next.print !== null && this.seen.get(id) !== next.print };
    }));
  }

  // How many worktrees that are not shown have changes not seen yet.
  activity() {
    const shown = this.shown();
    return this.trees.filter((tree) => tree.active && tree.path !== shown).length;
  }
}

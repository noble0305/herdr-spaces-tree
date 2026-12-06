// The Git tab's one place that runs a write: readSnapshot (the repo state the buttons and the re-check use) and
// ActionGate (press, confirm, the re-check, the run, the outcome). Pure: io = { exec, readTextFile } is handed in.
import { dirsArgs, parseDirs, statusArgs2, parseStatus2, refsArgs, parseRefs, remotesArgs, parseRemotes, stashTopArgs,
  parseStashTop, OP_FILES, opOf } from "./git-log.js";
import { WriteLock } from "./git-lock.js";
import { BAD_NAME, CHECK_FAILED, branchNameError, cardOf, checkNameCommand, commandOf, disabledReason, noAnswerOf, outcomeOf,
  pickable, sameForAction, staleOf, trackCommand } from "./git-actions.js";

// A git read that must succeed: a non-zero exit is an error, as a rejection is.
async function gitRead(io, args, on) {
  const r = await io.exec("git", args, { on });
  if (r.code !== 0) throw new Error((r.stderr || "").split("\n")[0] || `git exited with ${r.code}`);
  return r.stdout;
}

// The refs; `old` when git does not know worktreepath (before 2.23), read again without it.
async function readRefs(io, root, on) {
  try {
    return { ...parseRefs(await gitRead(io, refsArgs(root), on)), old: false };
  } catch (error) {
    // The field name only: git translates the rest.
    if (!/worktreepath/.test(error?.message)) throw error;
    return { ...parseRefs(await gitRead(io, refsArgs(root, true), on)), old: true };
  }
}

// -> Snapshot, or { error } when any read fails (then every action is disabled and a re-check counts as changed).
export async function readSnapshot(io, where) {
  const on = where?.on ?? null;
  try {
    const dirs = parseDirs(await gitRead(io, dirsArgs(where.cwd), on));
    if (!dirs) return { error: "Not a git repository" };
    const { root, gitDir } = dirs;
    const [status, refs, remotes, stash, present] = await Promise.all([
      gitRead(io, statusArgs2(root), on).then(parseStatus2),
      readRefs(io, root, on),
      gitRead(io, remotesArgs(root), on).then(parseRemotes),
      gitRead(io, stashTopArgs(root), on).then(parseStashTop),
      Promise.all(OP_FILES.map(([file]) => io.readTextFile(`${gitDir}/${file}`, { on }).then((text) => (text === null ? null : file)))),
    ]);
    const upstream = refs.upstream ? { ...refs.upstream, short: status.upstreamShort } : null;
    return { root, gitDir, on, head: status.head, branch: status.branch, upstream, ahead: status.ahead, behind: status.behind,
      remotes, changed: status.changed, unmerged: status.unmerged, op: opOf(present.filter(Boolean)), stash, refs: refs.refs,
      ...(refs.old ? { oldGit: true } : {}) };
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}

export class ActionGate {
  // One argument: a private lock, as before ADR-0018. The host passes the lock it shares with the Changes tab.
  constructor(io, lock = new WriteLock()) {
    this.io = io;
    this.lock = lock;
    this.card = null;
    this.result = null;
    this.nameError = null;
    this.pending = null;
  }

  // A setter too: a locked test assigns `running` during a re-check.
  get running() {
    return this.lock.running;
  }

  set running(value) {
    this.lock.running = value;
  }

  get confirming() {
    return this.lock.checking !== null;
  }

  // AC45: no command runs here. Fetch answers "run" (the caller then awaits run()); the others open a card.
  // `wanted`: the { full, sha } of the row, for Switch only.
  press(action, snap, wanted) {
    if (this.confirming || disabledReason(action, snap, this.running)) return null;
    const target = action === "switch" ? pickable(snap, wanted) : undefined;
    if (target === null) return null;
    this.card = null;
    this.nameError = null;
    if (action === "fetch") {
      this.pending = cardOf("fetch", snap);
      return "run";
    }
    // R14: a card replaces a Fetch not yet run, so the two can never both write.
    this.pending = null;
    this.card = cardOf(action, snap, target);
    return "card";
  }

  // Fetch only, after press() answered "run". R14: never while another action re-checks or runs.
  async run() {
    const card = this.pending;
    this.pending = null;
    if (!card || this.running || this.confirming) return null;
    return this.execute(card, "");
  }

  cancel() {
    this.card = null;
    this.nameError = null;
    this.pending = null;
  }

  // Leaving the tab or another repo: the card goes, a running action does not stop. With the repo shown now (root and
  // machine, R14), a result panel of another repo goes too.
  drop(root, on = null) {
    this.cancel();
    if (root !== undefined && this.result && (this.result.root !== root || this.result.on !== on)) this.result = null;
  }

  dismiss() {
    this.result = null;
  }

  // AC47, AC52: the name check, the re-check on the folder focused now, then the one write.
  async confirm(where, input) {
    const card = this.card;
    if (!card || this.confirming || this.running) return null;
    const name = String(input ?? "").trim();
    if (card.action === "branch") {
      this.nameError = branchNameError(name);
      if (this.nameError) return null;
    }
    const fresh = await this.recheck(card, where, name);
    // The card was dropped or replaced while the re-check ran, or git refused the name.
    if (fresh === null || this.card !== card) return null;
    // R14: another action started while the re-check ran; the card stays for a later confirm.
    if (this.running) return null;
    this.card = null;
    this.nameError = null;
    if (!sameForAction(card, fresh)) {
      this.result = staleOf(card);
      return this.result;
    }
    // No await since the re-check: execute sets `running` before anything else can run.
    return this.execute(card, input);
  }

  // `confirming` covers only the reads; `running` alone guards the write. -> the fresh snapshot, or null for a refused name.
  async recheck(card, where, name) {
    this.lock.checking = { action: card.action, root: card.root, on: card.on };
    try {
      if (card.action === "branch") {
        const { cmd, args } = checkNameCommand(card.root, name);
        const check = await this.io.exec(cmd, args, { on: card.on }).catch(() => null);
        // R14: a check that did not answer says nothing about the name.
        if (!check || check.code !== 0) {
          if (this.card === card) this.nameError = check ? BAD_NAME : CHECK_FAILED;
          return null;
        }
      }
      return await readSnapshot(this.io, where);
    } finally {
      this.lock.checking = null;
    }
  }

  // AC49, AC50: one exec, never cancelled; a rejection is a failure, never a success. A switch to a remote branch is two, under
  // one hold of the lock: the second runs only when the first made the branch.
  async execute(card, input) {
    const steps = [...(card.action === "switch" && card.target.kind === "remote" ? [trackCommand(card.root, card.target)] : []), commandOf(card, input)];
    this.result = null;
    this.running = { action: card.action, root: card.root, on: card.on };
    let outcome;
    try {
      let result;
      for (const { cmd, args, timeout } of steps) {
        result = await this.io.exec(cmd, args, timeout ? { on: card.on, timeout } : { on: card.on });
        if (result.code !== 0) break;
      }
      outcome = outcomeOf(card, result, result.code === 0 ? {} : await this.after(card));
    } catch (error) {
      outcome = noAnswerOf(card, error?.message ?? error, card.action === "switch" ? await this.after(card) : {});
    }
    this.running = null;
    this.result = outcome;
    return outcome;
  }

  // What a failed action left, read with the lock still held.
  async after(card) {
    if (card.action === "pop") return this.topStash(card);
    return card.action === "switch" ? { fresh: await readSnapshot(this.io, { cwd: card.root, on: card.on }) } : {};
  }

  // R7: the top stash after a failed Pop. Unknown counts as gone, so the panel never claims a stash that is not there.
  async topStash(card) {
    try {
      const r = await this.io.exec("git", stashTopArgs(card.root), { on: card.on });
      return { stash: r.code === 0 ? parseStashTop(r.stdout) : null };
    } catch {
      return { stash: null };
    }
  }
}

// The Changes tab's one place that runs a write (ADR-0018): readFileState (the state of one file a Discard compares) and
// ChangesGate (press, run, open, confirm, the steps, the outcome). Pure: io = { exec, readTextFile, trash } is handed in.
import { QUIET } from "./changes.js";
import { dirsArgs, parseDirs, statusArgs2, OP_FILES, opOf } from "./git-log.js";
import { fold } from "./git-model.js";
import { WriteLock } from "./git-lock.js";
import { classOf, reasonOf, safePath, stageSteps, unstageSteps, discardSteps, entryOf2, cardOf, sameState, blockedBy, onDiskOf,
  doneOf, failedOf, noAnswerOf, notRunOf, trashFailedOf } from "./changes-actions.js";

// The plan's texts, word for word.
export const PRESS_STALE = "The file changed. Check again.";
const CONFIRM_STALE = "The file changed since you asked. Nothing was discarded.";
const NOTE_EDITS = "Save or discard the note's edits first.";
const twinText = (other) => `Case twin of ${other}: use a terminal`;

// Exit 0 when the path exists, a dangling link too; exit 1 when it does not.
const EXISTS_SCRIPT = '[ -e "$1" ] || [ -L "$1" ]';

// A git read that must succeed: a non-zero exit is an error, as a rejection is.
async function gitRead(io, args, on) {
  const r = await io.exec("git", args, { on });
  if (r.code !== 0) throw new Error((r.stderr || "").split("\n")[0] || `git exited with ${r.code}`);
  return r.stdout;
}

// "exists" | "absent" | "unknown": a check that did not answer says nothing.
async function existsOf(io, abs, on) {
  try {
    const r = await io.exec("sh", ["-c", EXISTS_SCRIPT, "herdsidian", abs], { on });
    return r.code === 0 ? "exists" : r.code === 1 ? "absent" : "unknown";
  } catch {
    return "unknown";
  }
}

// The work tree of one path: "file:<hash>", "absent", "other" (exists, not a readable file) or "unknown".
async function diskOf(io, root, path, on, exists) {
  const hash = await io.exec("git", [...QUIET, "-C", root, "hash-object", "--no-filters", "--", path], { on }).catch(() => null);
  const oid = hash?.code === 0 ? String(hash.stdout ?? "").trim() : "";
  if (/^[0-9a-f]{40,64}$/.test(oid)) return `file:${oid}`;
  const there = await exists;
  return there === "exists" ? "other" : there;
}

// Every path the v2 status lists: the path of each record and the old path of a rename or copy.
function listedPaths(status2Stdout) {
  const parts = String(status2Stdout ?? "").split("\0"), out = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const fields = rec.split(" ");
    if (rec[0] === "?") out.push(rec.slice(2));
    else if (rec[0] === "1") out.push(fields.slice(8).join(" "));
    else if (rec[0] === "u") out.push(fields.slice(10).join(" "));
    else if (rec[0] === "2") {
      out.push(fields.slice(9).join(" "));
      if (parts[i + 1]) out.push(parts[i + 1]);
      i++;
    }
  }
  return out;
}

// Ruling A: on a folding volume (APFS) two names with one folded key can be one file, so a Discard could write the other.
function twinOf(row, paths) {
  const own = [row.path, row.from].filter((p) => typeof p === "string" && p !== "");
  const keys = new Set(own.map(fold));
  return paths.find((q) => q && !own.includes(q) && keys.has(fold(q))) ?? null;
}

// -> { error } | { root, gitDir, on, head, oid, op, entry, disk, target, twin }. Reads only; every call passes { on }.
export async function readFileState(io, where, row) {
  const on = where?.on ?? null;
  try {
    if (!row || !safePath(row.path)) return { error: "Not a safe path" };
    const dirs = parseDirs(await gitRead(io, dirsArgs(where.cwd), on));
    if (!dirs) return { error: "Not a git repository" };
    const { root, gitDir } = dirs;
    const cls = classOf(row.xy, row.path);
    const exists = existsOf(io, `${root}/${row.path}`, on);
    const fromExists = cls === "renamed" ? (safePath(row.from) ? existsOf(io, `${root}/${row.from}`, on) : "unknown") : null;
    const [status, present, index, disk, there, fromThere] = await Promise.all([
      gitRead(io, statusArgs2(root), on),
      Promise.all(OP_FILES.map(([file]) => io.readTextFile(`${gitDir}/${file}`, { on }).then((text) => (text === null ? null : file)))),
      gitRead(io, [...QUIET, "-C", root, "ls-files", "-z"], on),
      diskOf(io, root, row.path, on, exists),
      exists,
      fromExists,
    ]);
    const { head, oid, entry } = entryOf2(status, row);
    // AC14: where a Discard would restore a file: the path of a delete, the old path of a rename.
    const target = cls === "deleted" ? there : cls === "renamed" ? fromThere : null;
    const twin = twinOf(row, [...String(index).split("\0"), ...listedPaths(status)]);
    return { root, gitDir, on, head, oid, op: opOf(present.filter(Boolean)), entry, disk, target, twin };
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
}

// A note with unsaved edits of a file this Discard writes (AC15).
const noteHolds = (note, root, row) => Boolean(note?.dirty) && typeof note.path === "string"
  && [row.path, classOf(row.xy, row.path) === "renamed" ? row.from : null].some((p) => p && note.path === `${root}/${p}`);

export class ChangesGate {
  constructor(io, lock = new WriteLock()) {
    this.io = io;
    this.lock = lock;
    this.card = null;
    this.result = null;
    // What press accepted: { action, root, on, row, steps } for run() or open().
    this.pending = null;
    // The press read in flight; a drop or cancel clears it, so open() then opens no card.
    this.opening = null;
  }

  // No command runs here. Stage and Unstage answer "run"; Discard answers "read" (the caller then awaits open()).
  press(action, row, ctx) {
    if (this.lock.busy) return null;
    const base = { action, root: ctx.root, on: ctx.on ?? null, path: row.path };
    if (reasonOf(action, row, { busy: null, op: ctx.op, on: base.on })) return null;
    this.cancel();
    this.result = null;
    if (action === "discard") {
      if (noteHolds(ctx.note, ctx.root, row)) {
        this.refuse(base, NOTE_EDITS);
        return null;
      }
      this.pending = { action, root: base.root, on: base.on, row };
      return "read";
    }
    // AC27: the row must be the one of the latest read.
    if (ctx.latest?.(row.path) !== row.xy) {
      this.refuse(base, PRESS_STALE);
      return null;
    }
    const steps = action === "stage" ? stageSteps(ctx.root, row) : action === "unstage" ? unstageSteps(ctx.root, row, ctx.head) : null;
    if (!steps) return null;
    this.pending = { action, root: base.root, on: base.on, row, steps };
    return "run";
  }

  // Stage or Unstage after press() answered "run". The lock is checked and taken in one turn.
  async run() {
    const pending = this.pending;
    if (!pending || pending.action === "discard") return null;
    this.pending = null;
    if (this.lock.busy) return null;
    const base = { action: pending.action, root: pending.root, on: pending.on, path: pending.row.path };
    const mark = { action: base.action, root: base.root, on: base.on };
    this.lock.running = mark;
    try {
      return this.finish(await this.execute(base, pending.steps));
    } finally {
      if (this.lock.running === mark) this.lock.running = null;
    }
  }

  // Discard after press() answered "read": the press read (AC11, AC14), then a card. -> "card" | Outcome | null.
  async open() {
    const pending = this.pending;
    if (!pending || pending.action !== "discard") return null;
    this.pending = null;
    if (this.lock.busy) return null;
    const { row, root, on } = pending;
    const token = {};
    const mark = { action: "discard", root, on };
    this.opening = token;
    this.lock.checking = mark;
    let fresh;
    try {
      fresh = await readFileState(this.io, { cwd: root, on }, row);
    } finally {
      if (this.lock.checking === mark) this.lock.checking = null;
    }
    // Dropped, cancelled or replaced while the read ran.
    if (this.opening !== token) return null;
    this.opening = null;
    const base = { action: "discard", root, on, path: row.path };
    if (fresh.error) return this.refuse(base, PRESS_STALE);
    const blocked = blockedBy(row, fresh);
    if (blocked) return this.refuse(base, blocked);
    if (fresh.twin) return this.refuse(base, twinText(fresh.twin));
    const e = fresh.entry;
    // A path that is not a readable file (a folder, a socket) is never discarded: the Trash would take all of it.
    if (!e || fresh.root !== root || e.xy !== row.xy || (e.from ?? null) !== (row.from ?? null) || fresh.target === "unknown"
      || fresh.disk === "unknown" || fresh.disk === "other") return this.refuse(base, PRESS_STALE);
    this.card = cardOf(row, fresh);
    return this.card ? "card" : this.refuse(base, PRESS_STALE);
  }

  // The re-check on the repo focused now (AC12, AC14, AC15), then the steps in order. `running` is held from the first
  // line, so the Git tab shows "Discard is running" during the re-check too.
  async confirm(where, note) {
    const card = this.card;
    if (!card || this.lock.busy) return null;
    const mark = { action: "discard", root: card.root, on: card.on };
    this.lock.running = mark;
    try {
      if (noteHolds(note, card.root, card)) return this.close(card, NOTE_EDITS);
      const reason = reasonOf("discard", card, { busy: null, op: null, on: card.on });
      if (reason) return this.close(card, reason);
      // Another machine is another repo: nothing is read or run there for this card.
      if ((where?.on ?? null) !== card.on) return this.close(card, CONFIRM_STALE);
      const fresh = await readFileState(this.io, where, card);
      if (this.card !== card) return null;
      if (fresh.error) return this.close(card, CONFIRM_STALE);
      const blocked = blockedBy(card, fresh);
      if (blocked) return this.close(card, blocked);
      if (fresh.twin) return this.close(card, twinText(fresh.twin));
      if (!sameState(card, fresh)) return this.close(card, CONFIRM_STALE);
      const steps = discardSteps(card.root, card, { head: card.head, on: card.on, onDisk: onDiskOf(fresh.disk) });
      if (!steps) return this.close(card, CONFIRM_STALE);
      this.card = null;
      return this.finish(await this.execute(card, steps));
    } finally {
      if (this.lock.running === mark) this.lock.running = null;
    }
  }

  cancel() {
    this.card = null;
    this.pending = null;
    this.opening = null;
  }

  // Leaving the tab or another repo: the card and a press read go, a running action does not stop. With the repo shown
  // now (root and machine), a result panel of another repo goes too.
  drop(root, on = null) {
    this.cancel();
    if (root !== undefined && this.result && (this.result.root !== root || this.result.on !== on)) this.result = null;
  }

  dismiss() {
    this.result = null;
  }

  // A refusal with a text: the panel shows it, nothing ran.
  refuse(base, text) {
    this.result = notRunOf(base, text);
    return this.result;
  }

  // A refusal at confirm closes the card.
  close(card, text) {
    if (this.card === card) this.card = null;
    this.result = notRunOf(card, text);
    return this.result;
  }

  // AC35: a success stores no result.
  finish(outcome) {
    this.result = outcome.kind === "done" ? null : outcome;
    return outcome;
  }

  // The steps in order; the first failure stops the list. A git step passes { on } only (Herdr's own timeout).
  async execute(base, steps) {
    let last = null;
    for (const step of steps) {
      if (step.kind === "git") {
        try {
          last = await this.io.exec("git", step.args, { on: base.on });
        } catch (error) {
          return noAnswerOf(base, error?.message ?? error);
        }
        if (last.code !== 0) return failedOf(base, last);
        continue;
      }
      // AC24: the Trash is local only.
      if (base.on) return notRunOf(base, "No Trash on a remote machine: use a terminal");
      let moved;
      try {
        moved = await this.io.trash(step.abs);
      } catch (error) {
        return trashFailedOf(base, String(error?.message ?? error));
      }
      if (!moved?.ok) return trashFailedOf(base, moved?.reason ?? "unknown");
    }
    return doneOf(base, last);
  }
}

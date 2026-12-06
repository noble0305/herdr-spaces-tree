// The Changes tab's per-file actions, pure: the row class of an XY pair, the stage mark, the offered actions and their
// disabled reasons, the fixed git argument arrays of Stage, Unstage and Discard, the v2 entry of one file, the Discard
// card and its compare, and the outcomes. No herdr, gpui-kit or gpui-base import, so Node tests import it.
import { DEFAULT_TIMEOUT_MS, LABELS, fullOf, linesOf, noAnswerText } from "./git-actions.js";

// Decision 4: a closed table. A pair outside it is "unsupported" and gives no command.
const CLASS_OF = new Map(Object.entries({
  modified: [" M", " T", "M ", "T ", "MM", "MT", "TM", "TT"],
  deleted: [" D", "D ", "MD", "TD"],
  added: ["A ", "AM", "AT", "AD", " A"],
  renamed: ["R ", "RM", "RT", "RD"],
  copied: ["C ", "CM", "CT", "CD"],
  conflict: ["DD", "AU", "UD", "UA", "DU", "AA", "UU"],
}).flatMap(([cls, pairs]) => pairs.map((xy) => [xy, cls])));

export function classOf(xy, path) {
  if (xy === "??") return String(path ?? "").endsWith("/") ? "folder" : "untracked";
  return CLASS_OF.get(xy) ?? "unsupported";
}

const NO_MARK = new Set(["conflict", "unsupported", "untracked", "folder"]);

// AC6: a staged letter with nothing after it is staged; with a work-tree letter too, partly staged.
export function stageMark(xy, path) {
  if (NO_MARK.has(classOf(xy, path)) || xy[0] === " ") return null;
  return xy[1] === " " ? "staged" : "partly";
}

// AC32, in draw order. Conflict and unusual rows offer all three, each drawn disabled with its reason.
export function offered(xy, path) {
  const cls = classOf(xy, path);
  if (cls === "conflict" || cls === "unsupported") return ["discard", "unstage", "stage"];
  if (cls === "folder") return ["discard", "stage"];
  return ["discard", ...(xy[0] !== " " && xy[0] !== "?" ? ["unstage"] : []), ...(xy[1] !== " " ? ["stage"] : [])];
}

// A Discard of these classes ends in the Trash, which a remote machine does not have.
const NEEDS_TRASH = ["untracked", "added", "copied", "renamed"];

// The plan's disabled reasons, the first that applies.
export function reasonOf(action, row, ctx) {
  if (ctx?.busy) return `${LABELS[ctx.busy.action]} is running`;
  const cls = classOf(row.xy, row.path);
  if (cls === "conflict") return "Resolve the conflict first";
  if (cls === "unsupported") return "Unusual git state: use a terminal";
  if (action !== "discard") return null;
  if (ctx?.op) return `Finish the ${ctx.op} first`;
  if (cls === "folder") return "A whole folder: use a terminal";
  if (ctx?.on && NEEDS_TRASH.includes(cls)) return "No Trash on a remote machine: use a terminal";
  return null;
}

// One XY per entry of parseStatus (changes.js), read the same way: a rename or copy is followed by its old path.
export function xyList(statusStdout) {
  const parts = String(statusStdout ?? "").split("\0"), out = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.startsWith("## ")) continue;
    const xy = entry.slice(0, 2);
    out.push(xy);
    if (/[RC]/.test(xy)) i++;
  }
  return out;
}

// AC23: a path relative to the root that cannot leave it.
export const safePath = (path) => typeof path === "string" && path !== "" && !path.startsWith("/") && !path.includes("\0")
  && !path.split("/").includes("..");

// A folder entry ("dir/") never goes to the Trash.
export const trashTarget = (root, path) => (typeof root === "string" && root.startsWith("/") && safePath(path) && !path.endsWith("/")
  ? `${root}/${path}` : null);

// The plan's arrays S1, U1, U2, U3, W1, word for word. Each path is one whole argument after the only "--".
const G = (root) => ["-C", root, "--literal-pathspecs"];
const git = (root, ...rest) => ({ kind: "git", args: [...G(root), ...rest] });
const S1 = (root, path) => git(root, "add", "--", path);
const U1 = (root, path) => git(root, "restore", "--source=HEAD", "--staged", "--", path);
const U2 = (root, from, path) => git(root, "restore", "--source=HEAD", "--staged", "--", from, path);
// The sub-command and its flag are two items: the index entry goes, the file stays.
const U3 = (root, path) => git(root, "rm", "--cached", "--", path);
const W1 = (root, path) => git(root, "restore", "--worktree", "--", path);

// Out of the index when there is no commit: an added file with work-tree edits is staged first, so no force is needed (D2).
const unindex = (root, row, head) => {
  if (head) return [U1(root, row.path)];
  return row.xy[1] === "M" || row.xy[1] === "T" ? [S1(root, row.path), U3(root, row.path)] : [U3(root, row.path)];
};

// The checks every builder shares: a safe path and a class in the table.
function classFor(row) {
  if (!row || !safePath(row.path)) return null;
  const cls = classOf(row.xy, row.path);
  return cls === "conflict" || cls === "unsupported" ? null : cls;
}

export function stageSteps(root, row) {
  const cls = classFor(row);
  if (!cls) return null;
  if (cls === "untracked" || cls === "folder") return [S1(root, row.path)];
  return row.xy[1] !== " " ? [S1(root, row.path)] : null;
}

export function unstageSteps(root, row, head) {
  const cls = classFor(row);
  if (!cls) return null;
  if (cls === "modified" || cls === "deleted") return head && row.xy[0] !== " " ? [U1(root, row.path)] : null;
  if (cls === "added") return row.xy === " A" ? null : unindex(root, row, head);
  if (cls === "renamed") return head && safePath(row.from) ? [U2(root, row.from, row.path)] : null;
  if (cls === "copied") return head ? [U1(root, row.path)] : null;
  return null;
}

// Never --staged and --worktree in one command (Decision 3): the index goes back first, then the work tree from it.
// The Trash step is local only and always last.
export function discardSteps(root, row, { head, on, onDisk } = {}) {
  const cls = classFor(row);
  if (!cls || cls === "folder") return null;
  if (cls === "modified" || cls === "deleted") return head ? [U1(root, row.path), W1(root, row.path)] : null;
  if (on) return null;
  const abs = trashTarget(root, row.path);
  if (abs === null) return null;
  const trash = onDisk ? [{ kind: "trash", abs }] : [];
  if (cls === "untracked") return [{ kind: "trash", abs }];
  if (cls === "added") return [...unindex(root, row, head), ...trash];
  if (!head) return null;
  if (cls === "renamed") return safePath(row.from) ? [U2(root, row.from, row.path), W1(root, row.from), ...trash] : null;
  // A copy's source is in no step (AC17).
  if (cls === "copied") return [U1(root, row.path), ...trash];
  return null;
}

// Every mode field and the submodule field of a v2 record; 160000 is a submodule.
const isSub = (sub, modes) => sub.startsWith("S") || modes.includes("160000");
const spaced = (xy) => xy.replace(/\./g, " ");

// One v2 record as { path, entry, oid }, or null for a header or an ignored file.
function recordOf(rec, next) {
  const kind = rec[0];
  if (kind === "?") return { path: rec.slice(2), oid: null, entry: { xy: "??", from: null, mI: null, hI: null, sub: false } };
  if (kind === "1" || kind === "2") {
    const fields = rec.split(" ");
    const [, xy, sub, mH, mI, mW, hH, hI] = fields;
    const path = fields.slice(kind === "1" ? 8 : 9).join(" ");
    return { path, oid: hH, entry: { xy: spaced(xy), from: kind === "2" ? next ?? null : null, mI, hI, sub: isSub(sub, [mH, mI, mW]) } };
  }
  if (kind === "u") {
    const fields = rec.split(" ");
    const [, xy, sub, m1, m2, m3, mW] = fields;
    return { path: fields.slice(10).join(" "), oid: null, entry: { xy: spaced(xy), from: null, mI: null, hI: null, sub: isSub(sub, [m1, m2, m3, mW]) } };
  }
  return null;
}

// `status --porcelain=v2 -z` of the whole repo: the HEAD commit, and the row's entry. An untracked row matches only a
// "? " record and a tracked row only a tracked one, so "D  x" and "?? x" stay apart. `oid` is the file's HEAD object.
export function entryOf2(status2Stdout, row) {
  const parts = String(status2Stdout ?? "").split("\0");
  const untracked = row?.xy === "??";
  let head = null, found = null;
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    if (rec.startsWith("# branch.oid ")) {
      const value = rec.slice("# branch.oid ".length);
      head = value === "(initial)" ? null : value;
      continue;
    }
    if (rec.startsWith("#")) continue;
    const got = recordOf(rec, parts[i + 1]);
    if (rec[0] === "2") i++;
    if (!found && got && got.path === row?.path && (got.entry.xy === "??") === untracked) found = got;
  }
  return { head, oid: found?.oid ?? null, entry: found?.entry ?? null };
}

// What the Discard card shows and what the confirm compares. `state` is readFileState's answer.
export function cardOf(row, state) {
  const entry = state?.entry;
  if (!entry || state.error) return null;
  return {
    action: "discard", root: state.root, on: state.on ?? null, path: row.path, from: entry.from ?? null, xy: entry.xy,
    kind: classOf(entry.xy, row.path), head: state.head ?? null, oid: state.oid ?? null, hI: entry.hI, mI: entry.mI, disk: state.disk,
  };
}

// Whether a read disk state means a file is there: the card text and discardSteps' onDisk read it the same way.
export const onDiskOf = (disk) => disk !== "absent";

// AC10, word for word. The path is drawn as plain text (D7).
export function confirmOf({ kind, path, from, disk }) {
  switch (kind) {
    case "modified":
      return { text: `Discard all changes to ${path}? Staged and unstaged edits go back to the last commit. This cannot be undone.`, yes: "Discard" };
    case "deleted":
      return { text: `Restore ${path} from the last commit?`, yes: "Restore" };
    case "untracked":
      return { text: `Move ${path} to the Trash? Git does not track it, so the Trash will hold the only copy.`, yes: "Move to Trash" };
    case "added":
    case "copied":
      return onDiskOf(disk)
        ? { text: `Unstage ${path} and move it to the Trash? It is not in the last commit.`, yes: "Move to Trash" }
        : { text: `Unstage ${path}? It is not in the last commit and not on disk.`, yes: "Unstage" };
    case "renamed":
      return { text: `Undo the rename of ${from} to ${path}? ${from} comes back from the last commit and ${path} goes to the Trash.`, yes: "Undo rename" };
    default:
      return { text: "", yes: "" };
  }
}

// AC12: the fresh read must equal what the card was built on. An unknown disk or target never passes, and neither does a
// path that is not a readable file (ADR-0018: a folder is never discarded).
export function sameState(card, fresh) {
  if (!card || !fresh || fresh.error || !fresh.entry) return false;
  if (fresh.root !== card.root || (fresh.on ?? null) !== card.on || fresh.op) return false;
  if ((fresh.head ?? null) !== card.head || (fresh.oid ?? null) !== card.oid) return false;
  const e = fresh.entry;
  if (e.xy !== card.xy || (e.from ?? null) !== card.from || e.hI !== card.hI || e.mI !== card.mI || e.sub) return false;
  if (card.disk === "unknown" || card.disk === "other" || fresh.disk !== card.disk || fresh.target === "unknown") return false;
  return true;
}

// The refusals with their own text, in order: a submodule (D4), an operation, a file back where Discard would restore (AC14).
export function blockedBy(row, fresh) {
  if (fresh?.entry?.sub) return "Submodule: use a terminal";
  if (fresh?.op) return `Finish the ${fresh.op} first`;
  if (fresh?.target === "exists") {
    const cls = classOf(row.xy, row.path);
    if (cls === "deleted") return `${row.path} exists on disk now. Nothing was restored.`;
    if (cls === "renamed") return `${row.from} exists on disk now. Nothing was restored.`;
  }
  return null;
}

const baseOf = (b) => ({ action: b.action, root: b.root, on: b.on ?? null, path: b.path });

// Outcome = { action, root, on, path, kind, title, lines, full }. `base` = { action, root, on, path }.
export const doneOf = (base, result) => ({ ...baseOf(base), kind: "done", title: `${LABELS[base.action]} done`, lines: [],
  full: fullOf(result?.stdout, result?.stderr) });

// AC33: git's first 4 readable lines; Copy gives the full text.
export function failedOf(base, result) {
  const { stdout = "", stderr = "" } = result ?? {};
  const err = linesOf(stderr);
  return { ...baseOf(base), kind: "failed", title: `${LABELS[base.action]} failed`, lines: (err.length ? err : linesOf(stdout)).slice(0, 4),
    full: fullOf(stdout, stderr) };
}

// AC34: a rejected exec or a timeout; git may have done part of the work.
export const noAnswerOf = (base, message) => ({ ...baseOf(base), kind: "no-answer", title: `${LABELS[base.action]} failed`,
  // A Changes write passes no timeout: Herdr's default applies.
  lines: [noAnswerText(DEFAULT_TIMEOUT_MS / 1000)], full: String(message ?? "") });

export const notRunOf = (base, text) => ({ ...baseOf(base), kind: "not-run", title: `${LABELS[base.action]} did not run`, lines: [text], full: "" });

// The Trash step failed: an untracked file was not moved; any other file already left the index.
export const trashFailedOf = (card, reason) => ({ ...baseOf(card), kind: "failed", title: `${LABELS[card.action]} failed`,
  lines: [card.kind === "untracked" ? `${card.path} was not moved to the Trash: ${reason}` : `${card.path} is out of the index but still on disk: ${reason}`],
  full: String(reason ?? "") });

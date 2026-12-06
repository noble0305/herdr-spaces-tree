// The Changes tab of the right sidebar (V2): the files `git status` lists for the repo shown (placeOf), with their
// +N / −N counts, a per-file diff inside the tab, and Stage, Unstage and Discard of one file behind ChangesGate (the one
// place a Changes write runs, ADR-0018). Plan: .spec/herdsidian-changes-actions-plan.md.
// In full width, from 760 px, the list and the diff show side by side (ADR-0019). Plan: .spec/herdsidian-changes-ide-plan.md.
// main.js makes the ChangesWatch once in init (its count feeds the tab badge) and the ChangesTab on the first render.
// `host`: { cx, selectTab, files, vault, changes, textMenu, lock, note } from main.js. host.cx is valid only during init: the watch uses it in its
// constructor and nowhere else; later work uses the context each call or task is given.
import { div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { exec, readTextFile, watchFolder, shared, setShared, notify, layout, window } from "herdr";
import { RADIUS, tokens, diffTokens, changeTokens, selectTokens } from "./tokens.js";
import { placeOf, gateExec, GONE_ROOT } from "./files-view.js";
import { SIDEBAR_STORE, SIDEBAR_LAYOUT_STORE, SIDEBAR_HIDDEN_STORE, SIDEBAR_FULL_STORE, shownTabs, fullState } from "./sidebar.js";
import { diffView, diffMenuOn, paneParts, selectKey, toTop, zoomOf } from "./diff-view.js";
import { DiffPane } from "./diff-pane.js";
import { emptyFor, cleanState } from "./empty-state-view.js";
import { badgeOf, splitPath, maxChange, sizeBar, neighbors, diffKey } from "./diff.js";
import { topArgs, statusArgs, diffArgs, patchArgs, classifyTop, publishes, readRoots, parseStatus, parseNumstat, mergeRows, relevant, summary,
  sumStats, wholeFile, cappedBody, patchBody, execFailed, BINARY, DEBOUNCE_MS, MAX_WAIT_MS } from "./changes.js";
import { OP_FILES, opOf } from "./git-log.js";
import { folderOf } from "./git-model.js";
import { trashItem } from "./vault-io.js";
import { xyList, stageMark, offered, reasonOf, confirmOf, notRunOf } from "./changes-actions.js";
import { ChangesGate, PRESS_STALE } from "./changes-gate.js";
import { MARK_W, stageMarkOf, endWidth, rowActions, headerActions } from "./changes-actions-view.js";
import { gitCard } from "./git-card-view.js";
import { IDE, NARROW_TEXT, diffWidth, listWidth, modeKey } from "./changes-ide.js";
import { ideFrame, ideBand, idePlaceholder, selectRow } from "./changes-ide-view.js";
import { changeMenu } from "./text-menu.js";

// Written when the count changes: { count } for the sidebar Changes tab badge.
const CHANGES_KEY = "herdsidian.changes";
// The list column's width in two columns, in localStorage.
const LIST_KEY = "changes.list";
const EMPTY = { state: "loading", root: null, branch: null, files: [], count: 0, error: null, total: { add: 0, del: 0 }, head: false, on: null,
  xy: [], op: null };

const shownNow = () => shownTabs(shared(SIDEBAR_STORE), shared(SIDEBAR_LAYOUT_STORE), shared(SIDEBAR_HIDDEN_STORE)).includes("changes");

const inFront = () => window()?.active !== false;

// Full width, read from the layout at the moment of use, as the header button does: a kept value can be old at a press.
const fullNow = () => fullState(layout(), shared(SIDEBAR_FULL_STORE)).on;

// The operation in progress at list time, with no git command. A failed read counts as no file: the gate asks git again.
async function readOp(gitDir, on) {
  const present = await Promise.all(OP_FILES.map(([file]) =>
    readTextFile(`${gitDir}/${file}`, { on }).then((text) => (text === null ? null : file), () => null)));
  return opOf(present.filter(Boolean));
}

// What git says about the repo shown: { state, root, branch, files, count, error, total, head, on, xy, op }.
// xy: one XY pair per listed entry, so xy[i] belongs to files[i]. op: "merge", "rebase"…, null, or
// undefined when that read did not ask (needOp asks then).
// state: "loading", "ready", "nofolder", "norepo", "unknown" or "error". `rev` counts the reads applied; `onApply` is the tab's hook.
export class ChangesWatch {
  constructor(host) {
    this.host = host;
    this.data = EMPTY; this.key = null; this.busy = false; this.again = false; this.watched = null; this.generation = 0;
    this.watchedGit = null; // the git dir of a linked worktree, watched with its root
    this.attempt = null; this.readyRoot = null; this.rev = 0; this.onApply = null;
    this.dataKey = null; // the location the data was read for; `key` is the one last asked for
    this.asking = null; // the data needOp reads the operation for
    this.dir = null; // the folder the last applied read checked (the empty state names it)
    // The diff's focus, tabs and lines scroll handles, and the scroll handle of the list in two columns: made here because init is
    // the one place both kinds are known to work (P0-a, F1).
    this.handles = { focus: host.cx.focus_handle(), tabs: ScrollHandle.new(), list: ScrollHandle.new(),
      lines: VirtualListScrollHandle.new() };
    this.refresh(host.cx);
    // The 10 s timer is the fallback: it reads only when no local folder watch works (a remote repo, or the watch failed).
    host.cx.timer.every(10000, (cx) => { if (!this.watched) this.refresh(cx); });
    // Focus may move to another repo while the Changes tab is not shown: the badge follows (key compare, git only on a change).
    host.cx.timer.every(2000, (cx) => this.check(cx));
    // A folder watch can miss an event, and tracked files in an ignored folder (`build`) start no read: while someone looks
    // at the tab, git is read now and then also with a working watch.
    this.front = true;
    host.cx.timer.every(30000, (cx) => { if (this.looked()) this.refresh(cx); });
  }

  // The Changes tab is shown in the window in front.
  looked() {
    return inFront() && shownNow();
  }

  // Cheap: another repo is read as soon as the folder shown differs from the one last read, and a linked worktree again
  // once its git dir is known (a commit writes only there).
  check(cx) {
    // Back from another app: what changed meanwhile shows at once.
    const front = inFront(), back = front && !this.front;
    this.front = front;
    if ((back && shownNow()) || JSON.stringify(placeOf(this.host)) !== this.key || (this.watched && this.linkedDir(this.watched) !== this.watchedGit)) this.refresh(cx);
  }

  // The data is of the folder shown now. After a focus move it is of the old one until the new read is applied.
  settled() {
    return this.dataKey === JSON.stringify(placeOf(this.host));
  }

  // A worktree was picked: the old list goes in the same turn, so no button of it can act.
  moved(cx) {
    this.data = EMPTY; this.dataKey = null; this.readyRoot = null;
    this.refresh(cx);
  }

  linkedDir(root, on = null) {
    return this.host.worktrees?.gitDir(root, on) ?? null;
  }

  opAt(root, on) {
    return readOp(this.linkedDir(root, on) ?? `${root}/.git`, on);
  }

  refresh(cx) {
    const where = placeOf(this.host), key = JSON.stringify(where), pin = this.host.worktrees?.pinned() ?? null;
    this.key = key;
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    // Only the Changes rows use the operation: a read for the badge alone opens no file of the git dir.
    const withOp = this.onApply !== null && shownNow();
    cx.spawn(async (cx) => {
      let next;
      try { next = await this.read(where, withOp, pin); }
      catch (e) { next = { ...EMPTY, state: "error", error: String(e) }; }
      this.busy = false;
      // The picked worktree did not answer as itself: the list read ends the pick when it is gone.
      // With no pick, another root than the bar names: the list is old.
      const named = this.host.worktrees?.shown() ?? null;
      if (pin ? next.state !== "ready" : next.state === "ready" && named !== null && named !== next.root) this.host.worktrees.refresh(cx);
      // Focus moved to another folder while git ran: that answer is stale, and the rerun below reads the new one.
      // So is one that began with another pick: the same folder can be followed first and picked then.
      if (this.key === key && (this.host.worktrees?.pinned() ?? null) === pin) { this.dir = where.cwd ?? null; this.dataKey = key; this.apply(next, where.on, cx); }
      // The folder is the same, so nothing else asks for the read of the new pick.
      else if (this.key === key) this.again = true;
      if (this.again) { this.again = false; this.refresh(cx); }
    });
  }

  // A Discard control is drawn (a hovered row, a diff back from hidden) and the last read did not ask for the operation.
  needOp(cx) {
    const d = this.data;
    if (d.state !== "ready" || d.op !== undefined || this.asking === d) return;
    this.asking = d;
    cx.spawn(async (cx) => {
      const op = await this.opAt(d.root, d.on);
      // A newer list read came first. With the same files it made no redraw, so ask for it here; a known operation ends it.
      if (this.data !== d) return this.needOp(cx);
      this.data = { ...d, op };
      cx.notify();
    });
  }

  async read({ cwd, on }, withOp, pin) {
    this.attempt = null; // the repo being read, so an error can be told from one in the repo of the last good read
    if (!cwd) return { ...EMPTY, state: "nofolder" };
    const top = await exec("git", topArgs(cwd), { on }).catch(() => null);
    const found = classifyTop(top);
    if (found.kind !== "repo") return { ...EMPTY, state: found.kind };
    // The picked worktree was removed and git answers for the repo around its folder: show nothing of that one.
    if (pin && found.root !== pin) return { ...EMPTY, state: "unknown" };
    const root = this.attempt = found.root;
    const status = await exec("git", statusArgs(root), { on });
    if (status.code !== 0) throw new Error(status.stderr.trim() || "Cannot read the git status");
    const { branch, entries } = parseStatus(status.stdout);
    const head = branch?.head !== false;
    const [diff, op] = await Promise.all([exec("git", diffArgs(root, head), { on }).catch(() => null), withOp ? this.opAt(root, on) : undefined]);
    const stats = diff?.code === 0 ? parseNumstat(diff.stdout) : new Map();
    return { state: "ready", root, branch: branch?.name ?? "detached HEAD", files: mergeRows(entries, stats), count: entries.length, error: null,
      total: sumStats(stats), head, on: on ?? null, xy: xyList(status.stdout), op };
  }

  apply(next, on, cx) {
    const changed = JSON.stringify(next) !== JSON.stringify(this.data);
    this.data = next;
    this.rev++;
    const { sameRoot, readyRoot } = readRoots(next.state, this.attempt, this.readyRoot);
    this.readyRoot = readyRoot;
    const published = shared(CHANGES_KEY);
    if (publishes(next.state, { sameRoot }) && published?.count !== next.count) setShared(CHANGES_KEY, { count: next.count });
    this.follow(next.root, on, cx);
    if (changed) cx.notify();
    this.onApply?.(cx);
  }

  // One folder watch for the repo shown, and one for its git dir in a linked worktree (its index and HEAD are not under
  // the root). A remote repo has none: the timer reads it.
  follow(root, on, cx) {
    if (!root || on) { this.watched = null; this.generation++; return; }
    const gitDir = this.linkedDir(root);
    if (this.watched === root && this.watchedGit === gitDir) return;
    this.watched = root; this.watchedGit = gitDir;
    const generation = ++this.generation;
    for (const folder of gitDir ? [root, gitDir] : [root]) this.watchOne(folder, root, generation, cx);
  }

  watchOne(folder, root, generation, cx) {
    cx.spawn(async (cx) => {
      let pending = null; // a watchFolder() call already started, so no batch is lost while we wait
      const next = () => (pending ??= watchFolder(folder));
      try {
        while (this.generation === generation) {
          const changed = await next();
          pending = null;
          if (this.generation !== generation) return;
          if (!relevant(changed, root)) continue;
          // One git refresh per quiet period: a relevant batch inside the wait restarts it, an ignored one does not.
          // The total wait from the first relevant batch is capped, so constant writes still refresh.
          const start = Date.now();
          let timer = cx.sleep(DEBOUNCE_MS).then(() => null);
          for (;;) {
            const batch = next().then((c) => ({ c }));
            batch.catch(() => {}); // a failure is handled where the pending call is awaited
            const won = await Promise.race([timer, batch]);
            if (this.generation !== generation) return;
            if (!won) break;
            pending = null; // the batch won the race: it is consumed
            if (!relevant(won.c, root)) continue;
            const left = MAX_WAIT_MS - (Date.now() - start);
            if (left <= 0) break;
            timer = cx.sleep(Math.min(DEBOUNCE_MS, left)).then(() => null);
          }
          this.refresh(cx);
        }
      } catch { if (this.generation === generation) { this.watched = null; this.generation++; } }
    });
  }
}

const MINUS = "−";
const GONE = "This file has no changes any more.";
const BAR = 5;

// The row an action works on: file `i` of one ready read, with its repo, so a handler kept from an older render can
// never act on a file of the same name in another repo.
const rowAt = (d, i) => ({ path: d.files[i].path, from: d.files[i].from, xy: d.xy[i], root: d.root, on: d.on });

// The XY of `row` in the read `d`, or null. One path can be two rows ("D  x" and "?? x"): the untracked one is its own file.
function latestXy(d, row) {
  const i = d.files.findIndex((f) => f.path === row.path && f.from === row.from && (f.status === "untracked") === (row.xy === "??"));
  return i < 0 ? null : d.xy[i];
}

// One file's diff body: an untracked file read whole, any other the patch of one git call. Never throws.
async function readBody({ root, head, on }, file) {
  if (file.status === "untracked") {
    const read = await readTextFile(`${root}/${file.path}`, { on }).then((text) => ({ text }), (error) => ({ error }));
    return cappedBody(wholeFile(read));
  }
  return patchBody(await exec("git", patchArgs(root, file.path, file.from, head), { on }).catch(execFailed));
}

export class ChangesTab {
  constructor(host) {
    this.host = host;
    // list: the last ready read (the watch's data), so a diff kept through a git error still has its tabs.
    // shown: the diff drawn ({ root, on, file, rev, body }); pending: the one being read. pane: its mode, widths and wrapped rows.
    this.pane = new DiffPane(); this.list = null; this.shown = null; this.pending = null;
    this.generation = 0;
    this.hook = (cx) => this.applied(cx);
    // Each command of the gate wakes the view first: a confirmed step starts after the re-check, outside any handler.
    // host.lock is shared with the Git tab (ADR-0018); a host without one gives the gate its own.
    this.tasks = new Set();
    this.gate = new ChangesGate({ exec: (cmd, args, opts) => { this.wake(); return gateExec(this.host, cmd, args, opts); }, readTextFile,
      trash: (abs) => { this.wake(); return trashItem(abs); } }, host.lock);
    // hovered: the path under the pointer. menuFor: the row the last right-click opened a menu for ({ rev, row }).
    // repoKey: the repo of the card and the result. away: not shown since the last left().
    // askOp: the tab came back from hidden with a diff open, and that diff view is still open.
    this.hovered = null; this.menuFor = null; this.repoKey = null; this.away = true; this.askOp = false;
    // width: the tab's, in logical px, null until the first size event. mode: the layout of the last sync (modeKey).
    this.width = null; this.mode = null;
    // listPx: the width chosen for the list column. drag: { x, width } while its handle is dragged.
    const stored = Number(localStorage.getItem(LIST_KEY));
    this.listPx = Number.isFinite(stored) && stored > 0 ? stored : IDE.list;
    this.drag = null;
  }

  // main.js, on each render with another tab or the rail shown: an open card, a press read and a menu's row go (AC13); a
  // running action does not stop. No command.
  left() {
    this.gate.drop();
    this.pane.drop();
    this.away = true; this.hovered = null; this.menuFor = null;
    this.endDrag();
  }

  // The list column's handle. A drag ends on the release, on a move with the button up (released outside the window), or
  // when the two columns go. The width reached is kept and stored.
  endDrag() {
    if (!this.drag) return false;
    this.drag = null;
    localStorage.setItem(LIST_KEY, String(this.listPx));
    return true;
  }

  listShown() {
    return listWidth(this.listPx, this.width);
  }

  handle() {
    return {
      down: (e, cx) => {
        cx.stop_propagation();
        // A double click goes back to the first width.
        if (e.click_count === 2) this.listPx = IDE.list;
        this.drag = { x: e.position.x / zoomOf(), width: this.listShown() };
        cx.notify();
      },
      move: (e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.endDrag(); return cx.notify(); }
        const next = listWidth(this.drag.width + e.position.x / zoomOf() - this.drag.x, this.width);
        if (next === this.listShown()) return;
        this.listPx = next;
        cx.notify();
      },
      up: (_e, cx) => { if (this.endDrag()) cx.notify(); },
    };
  }

  // A worktree was picked: an open card, a press read and a menu's row go in the same turn.
  moved() {
    this.gate.cancel();
    this.hovered = null; this.menuFor = null;
  }

  visible() {
    return !this.away && shownNow();
  }

  // The layout now: "normal", "full" (one column) or "ide" (two columns).
  modeNow() {
    return modeKey(fullNow(), this.width);
  }

  // The read the actions work on: the watch's, or the last ready one while git fails in that same repo (a lock race).
  latest() {
    const watch = this.host.changes(), d = watch.data;
    if (d.state === "ready") return d;
    const kept = d.state === "error" && this.list?.root === watch.readyRoot && this.list.on === (placeOf(this.host).on ?? null);
    return kept ? this.list : null;
  }

  // `target`: { root, on }, of a row, an outcome or an open diff. The repo shown now: same root and same machine.
  here(target) {
    const d = this.latest();
    return Boolean(d) && d.root === target.root && d.on === (target.on ?? null);
  }

  // The focus or the pick moved and this row is of the folder shown before. With a pick the row must be of it; else the list
  // must be the one read for the folder shown now: where that folder belongs is only a guess until git answered.
  old(row) {
    const { worktrees } = this.host;
    if (!worktrees) return false;
    const pin = worktrees.pinned();
    // The same path can be picked on two machines.
    return pin ? pin !== row.root || (worktrees.location().on ?? null) !== (row.on ?? null) : !this.host.changes().settled();
  }

  // One action on one row, from its icon, its menu or the diff header. It uses only the row handed in, never the open
  // diff. No await between press() and run() or open(): the lock is checked and taken in this turn.
  act(action, row, cx) {
    const d = this.latest();
    // A row kept from a repo that is not shown any more, or drawn before the read of the folder shown now.
    if (!this.here(row) || this.old(row)) { this.host.changes().refresh(cx); return cx.notify(); }
    const before = this.gate.result;
    // A kept list is older than git's failure: the file can be in conflict now, and `git add` would mark it resolved. So no
    // XY is the latest then, and Stage and Unstage are refused. Discard reads the file itself.
    const latest = () => (d === this.host.changes().data ? latestXy(d, row) : null);
    const answer = this.gate.press(action, row, { root: row.root, on: row.on, head: d.head, op: d.op, latest, note: this.host.note?.() ?? null });
    if (answer === "run") this.finish(this.gate.run(), cx);
    else if (answer === "read") this.finish(this.gate.open(), cx);
    // Refused with a text: the list is behind git (AC27). A press while another action runs changes nothing.
    else if (this.gate.result && this.gate.result !== before) this.host.changes().refresh(cx);
    cx.notify();
  }

  // The card's confirm button: the gate re-checks the folder shown now and the note open now, then runs.
  confirm(cx) {
    if (!this.gate.card) return;
    // Changes hidden while the card was open: close it, run nothing.
    if (!this.visible()) { this.gate.drop(); return cx.notify(); }
    // The layout changed and nothing was drawn since: the card belongs to the old one, so it closes and nothing runs (AC21).
    if (this.modeNow() !== this.mode) { this.gate.cancel(); return cx.notify(); }
    this.finish(this.gate.confirm(placeOf(this.host), this.host.note?.() ?? null), cx);
    cx.notify();
  }

  // A row of the popup menu, through Notes. The popup's target only names a row: it must be the one the menu was opened
  // for, and the action uses the row remembered here. One menu gives one request.
  request(op, target, cx) {
    const menu = this.menuFor;
    this.menuFor = null;
    if (!menu || !this.visible()) return;
    const { row, rev } = menu;
    if (row.root === target.root && row.on === (target.on ?? null) && row.path === target.path && rev === target.rev) return this.act(op, row, cx);
    const d = this.latest();
    if (d) this.gate.result = notRunOf({ action: op, root: d.root, on: d.on, path: target.path }, PRESS_STALE);
    this.host.changes().refresh(cx);
    cx.notify();
  }

  // A redraw through every live action task. A failed redraw is ignored: it must never turn a started write into a failure.
  wake() {
    for (const task of this.tasks) {
      try { task.cx.notify(); } catch { /* a dead context: the next redraw shows the state */ }
    }
  }

  // The end of an action: git is read again at once (AC8), and the outcome is in the panel while this repo is shown, else
  // in a notice (AC28). Notes draws both tabs, so a redraw here also shows the Git tab that the shared lock is free.
  finish(promise, cx) {
    cx.spawn(async (cx) => {
      const task = { cx };
      this.tasks.add(task);
      try {
        const outcome = await promise;
        if (!outcome) return;
        // The press read opened a card: the keyboard moves to the tab, so escape closes it.
        if (outcome === "card") { if (this.visible()) this.host.changes().handles?.focus?.focus(); return; }
        // Focus already moved, or the folder is gone: the next read can drop the panel before anyone sees it, so the notice
        // tells it.
        if (outcome.lines.includes(GONE_ROOT) || !this.visible() || !this.host.changes().settled() || !this.here(outcome)) {
          notify({ title: `${folderOf(outcome.root)}: ${outcome.title}`, ...(outcome.lines[0] ? { body: outcome.lines[0] } : {}),
            level: outcome.kind === "done" ? "success" : outcome.kind === "not-run" ? "warning" : "error" });
          // Another folder of the same repo keeps the panel: it has git's full text and Copy.
          if (this.gate.result === outcome && !(this.visible() && this.here(outcome))) this.gate.dismiss();
        }
        this.host.changes().refresh(cx);
      } finally {
        this.tasks.delete(task);
        cx.notify();
      }
    });
  }

  // Shows the file in the Files tab. The preview is made on that tab's next render.
  open(root, path, cx) {
    // An explicit false: Files is hidden, so nothing is selected and nothing is opened. Other returns count as yes.
    if (this.host.selectTab("files") === false) return;
    this.host.files().open(`${root}/${path}`, cx);
  }

  // The watch applied a read: work only while this tab is the one shown; otherwise the next render catches up.
  applied(cx) {
    if (shownNow()) this.sync(cx);
  }

  // Another layout: the card and a press read in flight go (AC21); a result stays and a running write does not stop.
  // -> whether two columns just began.
  syncMode() {
    const mode = this.modeNow(), last = this.mode;
    if (mode === last) return false;
    this.mode = mode;
    if (last !== null) this.gate.cancel();
    // The list moves to another parent: its rows are new ones, with no pointer exit for the old.
    if (mode === "ide" || last === "ide") this.hovered = null;
    return mode === "ide";
  }

  // Cheap compares against the layout and the watch; each read it starts runs in a task.
  sync(cx) {
    const began = this.syncMode();
    const watch = this.host.changes(), d = watch.data;
    if (d.state === "ready") this.list = d;
    // Another repo or machine: the card, a press read in flight and a result of the old one go (AC13).
    const repo = this.latest(), key = repo && JSON.stringify([repo.root, repo.on]);
    if (key !== this.repoKey) {
      this.repoKey = key; this.hovered = null; this.menuFor = null;
      this.gate.drop(repo?.root ?? null, repo?.on ?? null);
    }
    // Another repo closes the diff; an error in the repo of the last good read (a lock race) keeps it.
    const open = this.pending ?? this.shown;
    if (open && (d.state === "error" ? watch.readyRoot : d.root) !== open.root) this.close();
    // A newer read than the open diff's: read its patch again once, or say the file left the list.
    // A read still running is left alone: load() checks the rev when it ends and reads once more.
    if (d.state === "ready") {
      const listed = (target) => d.files.find((f) => f.path === target.file.path);
      if (this.pending && this.pending.rev !== watch.rev && !listed(this.pending)) { this.pending = null; this.generation++; }
      if (!this.pending && this.shown && this.shown.rev !== watch.rev) {
        const file = listed(this.shown);
        if (file) this.load(file, cx);
        else this.shown = { ...this.shown, rev: watch.rev, body: { notice: GONE }, rows: null };
      }
    }
    if (began) this.reveal();
  }

  // Two columns: the list scrolls to the open file's row (Herdr leaves a visible row in place).
  reveal() {
    const path = (this.pending ?? this.shown)?.file.path;
    const index = this.list?.files.findIndex((f) => f.path === path) ?? -1;
    if (index >= 0) this.host.changes().handles?.list?.scroll_to_item(index);
  }

  // Reads `file` of the last ready list; the diff shown stays until the answer arrives.
  load(file, cx) {
    const list = this.list, gen = ++this.generation;
    this.pending = { root: list.root, on: list.on, file, rev: this.host.changes().rev };
    // A binary numstat needs no read.
    if (file.status !== "untracked" && file.add === null) return this.show({ notice: BINARY });
    cx.spawn(async (cx) => {
      const body = await readBody(list, file);
      if (gen !== this.generation) return;
      this.show(body);
      // The watch read again while this one ran: one more read, of the newer state, only while this tab is shown.
      if (this.shown.rev !== this.host.changes().rev) this.applied(cx);
      cx.notify();
    });
  }

  show(body) {
    const { root, on, file, rev } = this.pending;
    const moved = this.shown?.file.path !== file.path;
    this.pending = null;
    this.shown = { root, on, file, rev, body, rows: null };
    if (!moved) return;
    toTop(this.host.changes().handles?.lines);
    const index = this.list.files.findIndex((f) => f.path === file.path);
    if (index >= 0) this.host.changes().handles?.tabs?.scroll_to_item(index);
  }

  close() {
    this.shown = null; this.pending = null; this.generation++;
    this.pane.drop();
  }

  openFile(path, cx) {
    const file = this.list?.files.find((f) => f.path === path);
    if (!file || (!this.pending && this.shown?.file.path === path)) return;
    this.load(file, cx);
    if (this.modeNow() === "ide") this.reveal();
    cx.notify();
  }

  // A click on a row. In two columns it also gives the diff the keyboard, so [ and ] work with no click in the diff (D6).
  // The row of a file still loading stays under the pointer there: a second click must not start its read again (AC12).
  pick(path, cx) {
    const ide = this.modeNow() === "ide";
    if (!ide || (this.pending ?? this.shown)?.file.path !== path) this.openFile(path, cx);
    if (ide) this.host.changes().handles?.focus?.focus();
  }

  near() {
    const open = this.pending ?? this.shown;
    return neighbors(this.list?.files ?? [], open?.file.path);
  }

  // Escape closes an open card, in the list and in the diff. No key confirms one. -> whether it did.
  cardKey(e, cx) {
    if (e.keystroke !== "escape" || !this.gate.card) return false;
    this.gate.cancel();
    cx.stop_propagation();
    cx.notify();
    return true;
  }

  key(e, cx) {
    if (this.cardKey(e, cx) || selectKey(this.pane, e, cx)) return;
    const n = this.near();
    const act = diffKey(e.keystroke, {
      prev: () => n.prev && this.openFile(n.prev, cx),
      next: () => n.next && this.openFile(n.next, cx),
      toggle: () => this.pane.toggle(this.pane.mode().mode === "split" ? "unified" : "split"),
      close: () => this.close(),
    });
    if (!act) return;
    act();
    cx.stop_propagation();
    cx.notify();
  }

  // The tab's width in logical px. The redraw follows the tab's own width: at a switch of the columns the diff's can stay equal.
  resized({ width }, cx) {
    const next = width / zoomOf(), moved = next !== this.width;
    this.width = next;
    this.fit();
    if (moved) cx.notify();
  }

  // The width the diff has picks split or unified, before and while a diff shows: its column's, or the tab's.
  fit() {
    this.pane.resized(this.modeNow() === "ide" ? diffWidth(this.width, this.listShown()) : this.width);
  }

  // "+N" green, "−N" red; untracked files say "new" and binary ones "bin" (no counts).
  counts(t, file) {
    const note = (text) => [div().flex_none().text_size(11).text_color(t.muted).child(text)];
    if (file.status === "untracked") return note("new");
    if (file.add === null) return note("bin");
    return [
      ...(file.add > 0 ? [div().flex_none().text_color(t.ansi2).child(`+${file.add}`)] : []),
      ...(file.del > 0 ? [div().flex_none().text_color(t.ansi1).child(`${MINUS}${file.del}`)] : []),
    ];
  }

  // Five blocks: green, red, then empty.
  bar(t, k, file, max) {
    const { add, del } = sizeBar(file, max);
    const color = (i) => (i < add ? t.ansi2 : i < add + del ? t.ansi1 : k.pill);
    return h_flex().id(`changes-bar-${file.path}`).flex_none().gap(1).items_center()
      .children(Array.from({ length: BAR }, (_v, i) => div().w(3).h(9).bg(color(i))));
  }

  // What the drawn actions of the read `d` need: `ctx` as reasonOf reads it, and the press.
  acts(d) {
    return { ctx: { busy: this.gate.lock.busy, op: d.op, on: d.on }, run: (action, row, cx) => this.act(action, row, cx) };
  }

  // A right-click on a row. The row is remembered here; the popup gets its name only. No `acts`: no action is enabled.
  openMenu(row, acts, e, cx) {
    const { root, on, path } = row, rev = this.host.changes().rev;
    this.menuFor = { rev, row };
    const live = acts ? offered(row.xy, path).filter((action) => !reasonOf(action, row, acts.ctx)) : [];
    this.host.textMenu(e, cx, changeMenu({ root, on, path, rev, live, canOpen: true }));
  }

  // The right end of a row: the counts and the bar, and the icons over them while hovered. The slot is at least as wide as
  // the icons in both states, so the path never moves (P3).
  end(t, k, file, { row, max, acts }) {
    const hovered = Boolean(acts) && this.hovered === file.path;
    return h_flex().id(`changes-end-${file.path}`).relative().flex_none().h_full().min_w(endWidth(row)).items_center().justify_end()
      .child(h_flex().gap(8).items_center().when(hovered, (el) => el.opacity(0))
        .children(this.counts(t, file))
        .child(this.bar(t, k, file, max)))
      .when(hovered, (el) => el.child(rowActions(t, row, acts)));
  }

  // `m`: { row, max, acts, marks, selected }. row: what an action works on. acts: null draws no icons. marks: some row has
  // a stage mark, so each keeps its slot. selected: the open file's path in two columns; its row has no hover fill.
  row(t, k, file, m) {
    const sk = m.selected === file.path ? selectTokens(t) : null;
    const badge = badgeOf(file.status), { dir, name } = splitPath(file.path);
    return h_flex().id(`change-${file.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control)
      .cursor_pointer().when(!sk, (el) => el.hover((s) => s.bg(k.pill))).on_click((_e, cx) => this.pick(file.path, cx))
      .on_hover((on, cx) => this.hover(file.path, on, cx))
      .on_mouse_down("right", (e, cx) => this.openMenu(m.row, m.acts, e, cx))
      .when(m.marks, (el) => el.child(stageMarkOf(t, m.row) ?? div().w(MARK_W).flex_none()))
      .child(div().w(10).flex_none().text_size(11).font_semibold().text_color(t[badge.color] ?? t.muted).child(badge.letter))
      .child(h_flex().flex_1().min_w(0).items_center()
        .when(dir !== "", (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child(dir)))
        .child(div().min_w(0).truncate().text_color(sk ? sk.text : t.foreground).child(name)))
      .child(this.end(t, k, file, m))
      .when(Boolean(sk), (el) => selectRow(el, sk));
  }

  // The exit of the row left can come after the entry of the next one.
  hover(path, on, cx) {
    if (on) { this.hovered = path; this.host.changes().needOp(cx); }
    else if (this.hovered === path) this.hovered = null;
    cx.notify();
  }

  // The rows of the read `d`. The mark slot is there only when a row drawn has a mark (D13). `old`: git fails now and these
  // are the last good rows, so they have no actions and no marks.
  rows(t, k, d, { old = false, selected = null } = {}) {
    const max = maxChange(d.files), acts = old ? null : this.acts(d), rows = d.files.map((_f, i) => rowAt(d, i));
    const marks = !old && rows.some((row) => stageMark(row.xy, row.path));
    return d.files.map((file, i) => this.row(t, k, file, { row: rows[i], max, acts, marks, selected }));
  }

  // The summary line of the read `d` and its totals.
  head(t, d) {
    const line = d.state === "ready" ? summary(d.count, d.branch) : d.state === "loading" ? "Loading changes…" : d.error;
    const { add, del } = d.total ?? { add: 0, del: 0 };
    return h_flex().id("changes-head").h(30).flex_none().pr(14).items_center()
      .child(div().id("changes-summary").h(30).flex_1().min_w(0).px(14).flex().items_center().text_size(12).text_color(t.muted).truncate().child(line))
      .when(d.state === "ready" && (add > 0 || del > 0), (el) => el.child(h_flex().id("changes-total").flex_none().gap(6).text_size(12)
        .when(add > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${add}`)))
        .when(del > 0, (el) => el.child(div().text_color(t.ansi1).child(`${MINUS}${del}`)))));
  }

  // The scrolling list of the read `d`. `m`: what rows() takes, and `scroll`, the handle it follows in two columns.
  scroller(t, k, d, m = {}) {
    const more = d.count - d.files.length;
    return v_flex().id("changes-list").flex_1().min_h(0).overflow_y_scrollbar().when(Boolean(m.scroll), (el) => el.track_scroll(m.scroll)).px(6).pb(8)
      .children(this.rows(t, k, d, m))
      .when(more > 0, (el) => el.child(div().px(8).py(6).text_size(11).text_color(t.muted).child(`${more} more files not shown`)));
  }

  // Only while a card is open: escape closes it. With a diff open, diff-view has the handle and the keys.
  keyed(root, focus) {
    return root.when(Boolean(this.gate.card), (el) => el.when(Boolean(focus), (el) => el.track_focus(focus))
      .on_key_down((e, cx) => this.cardKey(e, cx)).on_mouse_down("left", () => focus?.focus()));
  }

  // Two columns: the card in a band on top, then the list beside the open diff or the placeholder.
  columns(t, k, root, d) {
    const { focus, list: scroll } = this.host.changes().handles ?? {};
    const open = this.pending ?? this.shown, card = this.card(t), old = d.state !== "ready";
    // With a diff open, diff-view has the handle and the keys; a press in the band or the list must not lose escape.
    const keyed = open ? root.when(Boolean(this.gate.card), (el) => el.on_mouse_down("left", () => focus?.focus())) : this.keyed(root, focus);
    return keyed
      .when(Boolean(card), (el) => el.child(ideBand(card)))
      .child(ideFrame(k, {
        head: this.head(t, d),
        list: this.scroller(t, k, old ? this.list : d, { old, scroll, selected: open?.file.path ?? null }),
        diff: open ? this.diff(t, true) : idePlaceholder(t),
      }, { width: this.listShown(), on: this.handle() }));
  }

  // The Discard card and the result panel, or null. Built here only; the list, the clean state and the diff place it.
  // Each handler is bound to the card or result it was drawn for: one kept from an older card does nothing.
  card(t) {
    const card = this.gate.card, result = this.gate.result && this.here(this.gate.result) ? this.gate.result : null;
    if (!card && !result) return null;
    const panel = result && { title: result.title, lines: result.lines, failed: result.kind === "failed" || result.kind === "no-answer" };
    return gitCard(t, changeTokens(t), { confirm: card && { ...confirmOf(card), busy: this.gate.lock.busy }, result: panel }, {
      confirm: (cx) => { if (this.gate.card === card) this.confirm(cx); },
      cancel: (cx) => { if (this.gate.card === card) this.gate.cancel(); cx.notify(); },
      copy: (cx) => cx.write_to_clipboard(result.full),
      close: (cx) => { if (this.gate.result === result) this.gate.dismiss(); cx.notify(); },
    }, "changes");
  }

  // The header buttons of the open diff: none while it loads, once its file left the list, or when the list is of another
  // repo or machine than the diff drawn.
  diffActions(open, loading) {
    const d = this.latest();
    if (loading || open.body.notice === GONE || !this.here(open)) return [];
    const i = d.files.findIndex((f) => f.path === open.file.path && f.status === open.file.status);
    return i < 0 ? [] : headerActions({ ...this.acts(d), row: rowAt(d, i) });
  }

  // A read of another file shows its header over "Loading diff…"; a re-read of the same file keeps its rows.
  // `ide`: the diff column. The list is beside it and the card is in the band, so no Back, no file tabs and no card here.
  diff(t, ide = false) {
    const loading = this.pending && this.pending.file.path !== this.shown?.file.path;
    const open = loading ? this.pending : this.shown, file = open.file, files = this.list?.files ?? [];
    const { index, prev, next } = neighbors(files, file.path);
    const parts = paneParts(t, this.pane, open, loading, this.host.changes().handles?.lines);
    const m = { ...parts.m, file, files, index, prev, next, handles: this.host.changes().handles,
      actions: this.diffActions(open, loading), ...(ide ? { hideBack: true, hideTabs: true, noteText: NARROW_TEXT } : { between: this.card(t) }) };
    return diffView(t, diffTokens(t), m, {
      ...parts.on,
      back: (cx) => { this.close(); cx.notify(); },
      openFiles: (cx) => this.open(open.root, file.path, cx),
      prev: (cx) => this.openFile(prev, cx),
      next: (cx) => this.openFile(next, cx),
      pick: (path, cx) => this.openFile(path, cx),
      key: (e, cx) => this.key(e, cx),
      press: () => this.host.changes().handles?.focus?.focus(),
      menu: diffMenuOn(this.host, parts, open, loading, { root: open.root ?? null, canOpen: Boolean(open.root) }),
    });
  }

  render(t, cx) {
    const watch = this.host.changes();
    watch.check(cx);
    watch.onApply = this.hook;
    const back = this.away;
    this.away = !shownNow();
    this.sync(cx);
    this.fit();
    // The header has no row to hover. Kept until the diff closes: a list read started while hidden can end at any time after
    // this, with no operation. needOp asks once per list read and does nothing when the operation is known, so no loop.
    this.askOp = Boolean(this.shown || this.pending) && (this.askOp || (back && !this.away));
    if (this.askOp) watch.needOp(cx);
    const d = watch.data, k = tokens(t);
    const root = v_flex().id("tab-changes").flex_1().min_h(0).text_color(t.foreground).text_size(12.5)
      .on_size_change((size, cx) => this.resized(size, cx));
    // The mode sync() just read: two columns from a list with files, or with a diff open.
    if (this.mode === "ide" && (this.shown || this.pending || (d.state === "ready" && d.count > 0))) return this.columns(t, k, root, d);
    this.endDrag(); // no handle on screen: a drag in progress cannot get its release
    if (this.shown || this.pending) {
      this.hovered = null; // the rows are gone with no pointer exit
      return root.child(this.diff(t));
    }
    const empty = emptyFor(t, k, d.state, watch.dir);
    if (empty) return root.child(empty);
    const card = this.card(t), keyed = this.keyed(root, watch.handles?.focus);
    if (d.state === "ready" && d.count === 0) {
      return keyed.when(Boolean(card), (el) => el.child(card)).child(cleanState(t, k, summary(0, d.branch), d.root ?? watch.dir));
    }
    return keyed.child(this.head(t, d)).when(Boolean(card), (el) => el.child(card)).child(this.scroller(t, k, d));
  }
}

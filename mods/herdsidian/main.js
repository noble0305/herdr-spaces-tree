// An Obsidian vault beside the terminals: browse its folders, find a note by name,
// read it rendered (wikilinks follow) or edit and save it. Obsidian can keep the same
// vault open: saves refuse to overwrite a note changed outside since it was opened.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextView } from "gpui-base";
import { HIDDEN, base, dirOf, hidden, render, linkTarget, resolve } from "./notes.js";
import { changeMarks } from "./marks.js";
import { exec, readTextFile, writeTextFile, watchFolder, pickFolder, theme, settings, nextCommand, run, layout, window,
  agents, panes, spaces, focused, home, notify, props, shared, setShared, keys, openOverlay } from "herdr";
import { alpha, tokens, RADIUS } from "./tokens.js";
import { find } from "./layout.js";
import { headerDots, keycap } from "./ui.js";
import { iconButton } from "./icon-button.js";
import { SIDEBAR_STORE, SIDEBAR_LAYOUT_STORE, SIDEBAR_HIDDEN_STORE, SIDEBAR_WIDTH, readSidebarLayout, readHidden, resolveSidebar,
  moveTab, splitMenu, restoreWidth, SIDEBAR_FULL_STORE, readFull, fullOn, fullOff, fullState, headerInset, normalMax, snapState,
  dragSeen, edgeRelease } from "./sidebar.js";
import { tabControl, railTabs, changeCount, tabTips, tabsWidth, bodyFrame, splitFrame } from "./sidebar-view.js";
import { TabMenu } from "./sidebar-menu-view.js";
import { ReleaseWindow } from "./release-view.js";
import { stepMotion } from "./sidebar-motion.js";
import { dragStep, outside } from "./sidebar-drag.js";
import { placeMenu } from "./actions.js";
import { FilesTab } from "./files-view.js";
import { ChangesTab, ChangesWatch } from "./changes-view.js";
import { GitTab } from "./git-view.js";
import { WriteLock } from "./git-lock.js";
import { WorktreesWatch } from "./worktrees-watch.js";
import { WorktreeBar } from "./worktrees-view.js";
import { zoomOf } from "./diff-view.js";
import { keyHint } from "./keys.js";
import { settings as herdsidianSettings } from "./settings.js"; // herdr has its own settings()
import { buildIndex, updateIndex, missingRaw, neighborhood, layout as ringLayout, toScreen, zoomAt, sectionMessage, placeLabels, AREA } from "./graph.js";
import { emptyDoc, findEntry, autoLinks, contextNotes, suggest, deliveryText, sendOrder, pickAgent, canSend, pushRecent, matchNotes,
  pendingRequest, shouldReload, changedJson } from "./context.js";
import { stateDir, loadContext, saveContext, indexNotes, gitTop, listNotes, capNotice, backoffMs, touches, afterOutage, underVault, recentOf, storeRecent,
  entryTimes, mergeChanged, touchedFolders } from "./io.js";
import { WORKSPACE, DEFAULT_ORDER, needsTimes, parseOrder, sortEntries } from "./note-order.js";
import { ReadScroll } from "./read-scroll.js";
import { graphSection } from "./graph-view.js";
import { graphFold, foldClick } from "./fold.js";
import { sendText, sendToasts } from "./send.js";
import { autoFromIndex, spaceWhere } from "./palette.js";
import { Palette } from "./palette-main.js";
import { VaultSurface } from "./actions-view.js";
import { VaultActions } from "./actions-main.js";
import { TextMenu } from "./text-menu-view.js";
import { TextMenus } from "./text-menu-main.js";
import { editorMenu, readMenu, selectionOf } from "./text-menu.js";
import { noteModel, blocksModel, columnOf, embedItem } from "./note-images.js";
import { NoteImages } from "./images-main.js";
import { embedBlock } from "./images-view.js";

// The ⌘K palette is another copy of this mod; the two copies talk through shared() keys (ADR-0003).
// A key is written only when its value changed, so a write never wakes the other copy for nothing.
const publish = (key, value) => {
  if (changedJson(shared(key), value)) setShared(key, value);
};

const NO_META = new Map();
// hidden() slices the vault off a path, so it only applies to paths under the vault.
const isHidden = (vault, p) => underVault([p], vault) && hidden(vault, p);
const leaf = (path) => (path ?? "").split("/").filter(Boolean).pop() ?? "";

// Like the left sidebar: a rail of icons by width, not a flag, so dragging it narrow counts too.
const width = () => find(layout(), "herdsidian")?.size?.px;
// The block's left edge in layout units (Notes is the right-most block): the window width
// minus Notes' own. Herdr's `window` import shadows the gpui global, hence globalThis.
// viewport_size() is in screen px, so it is divided by Herdr's zoom (1 when unknown).
// Notes does not re-render by itself on a window resize, so the grid can sit up to 5 px off
// at this seam until the next render (measured; accepted, F2 tolerates a seam at Notes).
// 0 when the width or Notes' own is unknown.
export const blockX = () => {
  const total = globalThis.window?.viewport_size?.()?.width, own = width();
  if (typeof total !== "number" || typeof own !== "number") return 0;
  const x = total / zoomOf() - own;
  return x > 0 ? x : 0;
};
const narrow = () => (width() ?? Infinity) < SIDEBAR_WIDTH.narrow;

// Full width (ADR-0013): "on" comes from the layout, the record in shared() holds only what to restore.
const full = () => fullState(layout(), shared(SIDEBAR_FULL_STORE));
// The window width in layout px, or undefined when unknown (viewport_size() is in screen px).
const viewport = () => {
  const total = globalThis.window?.viewport_size?.()?.width;
  return typeof total === "number" ? total / zoomOf() : undefined;
};
// The sizes the snap rule reads (plan Decision 8).
const snapEnv = () => ({ viewport: viewport(), fontSize: settings()?.font_size, cellWidth: settings()?.terminal_cell_width });
// The run of each layout command of a plan, in order.
const runAll = (commands) => { for (const [name, args] of commands) run(name, args); };
const stopPress = (_e, cx) => cx.stop_propagation();

// The layout store with some fields changed: always the whole normalized object, in one write (plan, Stores).
const setLayout = (patch) => setShared(SIDEBAR_LAYOUT_STORE, { ...readSidebarLayout(shared(SIDEBAR_LAYOUT_STORE)), ...patch });
// What the sidebar draws, from the three stores (ADR-0011): every read of the tab, the order and the split goes here.
const sidebar = () => resolveSidebar(shared(SIDEBAR_STORE), shared(SIDEBAR_LAYOUT_STORE), shared(SIDEBAR_HIDDEN_STORE));
const isHiddenTab = (id) => readHidden(shared(SIDEBAR_HIDDEN_STORE)).includes(id);
// Puts the stores right, from fresh reads: a hidden stored tab, a pair with a hidden tab, or a pair that does not match
// the stored tab (plan Decision 2). Nothing when they already agree.
const repairSidebar = () => {
  const { repair } = sidebar();
  if (!repair) return;
  if ("tab" in repair) setShared(SIDEBAR_STORE, { tab: repair.tab });
  if ("split" in repair) setLayout({ split: repair.split });
};

// The order Obsidian shows this vault in; by name when it does not say. A file that cannot be read now says nothing: `last`.
const readOrder = async (vault, last) => {
  const text = await readTextFile(`${vault}/${WORKSPACE}`).catch(() => undefined);
  const order = text === null ? null : parseOrder(text);
  return (order === undefined ? last : order) ?? DEFAULT_ORDER;
};

// Folders and .md files of one folder, in Obsidian's order.
async function directory(path, order) {
  const script = 'for p in "$1"/* "$1"/.[!.]*; do [ -e "$p" ] || continue; name=${p##*/}; if [ -d "$p" ]; then printf "d\\0%s\\0" "$name"; else case "$name" in *.[mM][dD]) printf "f\\0%s\\0" "$name";; esac; fi; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "herdsidian", path]);
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) if (!HIDDEN.has(fields[i + 1])) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  const times = needsTimes(order) ? await entryTimes(path, out.filter((e) => !e.dir).map((e) => e.name)) : null;
  return sortEntries(out, order, times);
}

export default class Notes extends View {
  init(_props, cx) {
    // The palette, the tree's menu and dialogs, the sidebar tab menu, the text menu and the welcome / What's new
    // window are copies of this mod: they start none of the Notes work below.
    if (props()?.overlay) {
      this.overlay = props().vaultSurface ? new VaultSurface(cx) : props().sidebarMenu ? new TabMenu(cx)
        : props().textMenu ? new TextMenu(cx) : props().release ? new ReleaseWindow(cx) : new Palette(cx);
      return;
    }
    // No vault until one is chosen: the panel asks for it.
    this.vault = localStorage.getItem("vault");
    publish("herdsidian.vault", this.vault);
    this.pathEpoch = 0; this.moving = false; this.actions = new VaultActions(this); this.textMenus = new TextMenus(this); this.readSel = null;
    // What the Files and Changes tab objects (Files made in init, Changes on its first render) may call back.
    // A tab picked here also fixes the split pair at once, so a swap is never drawn from a stale pair.
    // A hidden tab is refused: false and no write, so the caller stops (plan Decision 6); else true.
    const selectTab = (tab) => {
      if (isHiddenTab(tab)) return false;
      setShared(SIDEBAR_STORE, { tab });
      repairSidebar();
      return true;
    };
    this.host = { cx, selectTab, files: () => this.tabBody("files"), vault: () => this.vault, changes: () => this.changesWatch,
      textMenu: (event, cx, model) => this.textMenus.open(event, cx, model),
      // One write at a time across the Git and Changes tabs (ADR-0018); `note` tells Discard which note is open and dirty.
      lock: new WriteLock(),
      note: () => ({ path: this.note ? `${this.vault}/${this.note}` : null, dirty: Boolean(this.dirty) }),
      // The folder shown changed by a pick: the cards and the rows of the old one go before anything else runs (ADR-0020).
      picked: (cx) => { this.changesTab?.moved(); this.gitTab.moved(); this.changesWatch.moved(cx); } };
    // Before the watch and the tabs: they ask it which folder to show.
    this.worktrees = this.host.worktrees = new WorktreesWatch(this.host);
    this.worktreeBar = new WorktreeBar(this.worktrees, cx);
    // The tab bar: the last motion step, the drag state, the measured control width and its pointer handlers.
    this.motion = null; this.tabDrag = null; this.tabsPx = null; this.tabOn = this.tabHandlers();
    // The snap (the last { px, viewport } sample, the arm, the px this copy asked for, a move with the left button
    // held since the last release) and the full-width handle's drag.
    this.snapLast = null; this.snapArmed = false; this.ownPx = null; this.leftHeld = false; this.edgeDrag = null;
    // The git watch starts with the mod, not with the tab: its count feeds the Changes tab badge.
    this.changesWatch = new ChangesWatch(this.host);
    // The Files tab object is made here too: its 10 s timer needs init's cx. It does no work while the tab is not shown.
    this.filesTab = new FilesTab(this.host);
    // The Git tab too: its input states and handles need init's cx. Its constructor runs no command.
    this.gitTab = new GitTab(this.host);
    // A fresh request is left to the first render; an old one was already handled.
    const request = shared("herdsidian.request");
    this.handled = pendingRequest(request, null, this.vault, Date.now()).action === "none" ? request?.id ?? null : null;
    this.contextRev = shared("herdsidian.context-rev") ?? null;
    this.entries = new Map(); this.folders = new Set(); this.all = []; this.notice = null;
    this.order = null; // Obsidian's order of this vault, null until read
    this.treeStale = true; // a folder could not be read, or there was no load yet: the next one reads every open folder
    this.opening = new Map(); // folder -> the mark of its newest opening
    this.loading = null; // the load in progress: { vault, again }, `again` the batch that came meanwhile (undefined: none)
    this.readScroll = new ReadScroll();
    this.note = null; this.mode = "read"; this.marks = null; this.baseline = null; this.readFocus = cx.focus_handle(); this.query = ""; this.searching = false; this.generation = 0;
    // Note images (plan Decision 7): the controller runs nothing here; the models come from setMode, the width from the reader.
    this.images = new NoteImages(this); this.readRev = 0; this.model = null; this.markModel = null; this.readWidth = null;
    this.search = InputState.new({ placeholder: "Find a note…" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value().trim(); cx.notify(); });

    // The link graph: the index (built off the UI thread), the neighborhood of the center and its layout.
    this.index = null; this.indexing = false; this.indexGen = 0; this.indexVer = 0; this.reindexAgain = null; this.indexError = null; this.refreshFailed = false;
    this.graph = null; this.graphKey = null; this.suggestions = [];
    this.view = { panX: 0, panY: 0, zoom: 1 }; this.area = { ...AREA }; this.hover = null; this.drag = null;
    this.hidden = localStorage.getItem("graph.hidden") === "1";
    this.foldOverride = null; // the note whose graph the person unfolded by a click (V6); never saved
    this.hops = localStorage.getItem("graph.hops") === "1" ? 1 : 2;
    this.recent = this.vault ? recentOf(this.vault) : [];
    // The Agent context: the focused agent per space, the repo folder per cwd, the context file.
    this.agentMemory = {}; this.repoOf = new Map(); this.liveNotes = null;
    this.ctx = { status: "missing", doc: emptyDoc() }; this.stateDir = null; this.ctxError = null;
    this.picking = false; this.pickQuery = "";
    this.pick = InputState.new({ placeholder: "Find a note to link…" });
    this.pick.on("change", (_e, cx) => { this.pickQuery = this.pick.value().trim(); cx.notify(); });
    this.on = this.callbacks();
    this.loadCtx(cx);

    this.load(cx);
    this.watch(cx);
    // keys.json "mod:herdsidian": "cmd-s": "herdsidian.save", "cmd-e": "herdsidian.mode", "cmd-enter": "herdsidian.send".
    // "layout:herdsidian": "cmd-l": "herdsidian.link" (works while an agent terminal has the keyboard).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "save") this.save(false, cx);
        if (c === "mode" && this.note) this.setMode(this.mode === "read" ? "edit" : "read");
        // Links the open note; with none open, opens the picker without taking the keyboard (none in the rail).
        // Nothing while Notes is hidden: the picker lives in its tab (AC12).
        if (c === "link" && !isHiddenTab("notes")) { if (this.note) this.linkCurrent(cx); else if (!narrow()) this.openPicker(cx, false); }
        // ⌘↵ (keys.json "mod:herdsidian"): the Send to agent button's action; it pastes, never submits (ADR-0002).
        if (c === "send") this.send(cx);
        // From ⌘K → Settings → Layout: Notes width.
        if ((c === "expand" && narrow()) || (c === "rail" && !narrow())) this.collapse();
        // keys.json "layout:herdsidian": "cmd-shift-m": "herdsidian.full". full-off is for other mods: it only leaves.
        if (c === "full" || (c === "full-off" && full().on)) this.toggleFull();
        cx.notify();
      }
    });
  }

  // The context file, read off the UI thread: at start, and again when the palette changed it.
  loadCtx(cx) {
    cx.spawn(async (cx) => {
      try {
        this.stateDir ??= await stateDir();
        const loaded = await loadContext(this.stateDir);
        this.ctx = { status: loaded.status, doc: loaded.doc };
        if (loaded.status === "unsupported") this.ctxError = "Cannot save the agent context: the context file is from a newer Herdsidian";
      } catch (e) { this.ctxError = String(e); }
      cx.notify();
    });
  }

  // What the palette asked for through shared(); a request id is handled once. Called from render,
  // so the work runs in a spawn after the render (no notify or state change inside it).
  handleShared(cx) {
    this.actions.consume(cx);
    this.textMenus.consume(cx);
    const request = shared("herdsidian.request");
    const { action, id } = pendingRequest(request, this.handled, this.vault, Date.now());
    if (request && id !== this.handled) {
      this.handled = id;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        if (action === "open") {
          if (narrow()) this.collapse(); // ↵ in the palette: show the note, not just the rail (AC23).
          this.open(request.path, cx);
        } else if (action === "other-vault") notify({ title: `Note is in another vault: ${leaf(request.vault)}`, level: "warning" });
        else if (action === "choose-vault") this.chooseVault(cx);
        cx.notify();
      });
    }
    const rev = shared("herdsidian.context-rev") ?? null;
    if (shouldReload(rev, this.contextRev)) {
      this.contextRev = rev;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        this.loadCtx(cx);
      });
    }
  }

  // The tree's open folders and the note list, one load at a time: what changes meanwhile takes one merged re-run.
  // `changed`: the watcher's batch (null: everything).
  load(cx, changed = null) {
    const vault = this.vault;
    if (!vault) return;
    if (this.loading?.vault === vault) {
      this.loading.again = this.loading.again === undefined ? changed : mergeChanged(this.loading.again, changed);
      return;
    }
    const run = this.loading = { vault, again: undefined };
    cx.spawn(async (cx) => {
      let done = false;
      try {
        done = await this.loadOnce(vault, changed);
        // A rename or delete since the start would bring old paths back: start over with every folder, and keep `changed`.
        while (!done && this.loading === run) done = await this.loadOnce(vault, null);
      } catch (e) { if (this.loading === run) { this.error = String(e); this.treeStale = true; } }
      if (this.loading !== run) return; // another vault, with its own load
      this.loading = null;
      if (done) this.reindex(cx, changed);
      if (run.again !== undefined) this.load(cx, run.again);
      cx.notify();
    });
  }

  // One read of the folders the batch can have changed (a folder gone since it was opened closes) and of the note list.
  // -> false: the vault or the paths changed meanwhile, and nothing read after that was kept.
  async loadOnce(vault, changed) {
    const epoch = this.pathEpoch, stale = () => this.vault !== vault || this.pathEpoch !== epoch;
    const order = this.order ?? await readOrder(vault, null);
    if (stale()) return false;
    this.order = order;
    const open = ["", ...this.folders];
    const paths = (!this.treeStale && touchedFolders(changed, vault, open)) || open;
    const lists = await Promise.all(paths.map((path) => directory(path ? `${vault}/${path}` : vault, order).catch((e) => {
      if (!path) throw e;
      return null;
    })));
    if (stale()) return false;
    paths.forEach((path, i) => {
      if (path && !this.folders.has(path)) return; // closed during the await
      if (lists[i]) this.entries.set(path, lists[i]);
      else { this.folders.delete(path); this.entries.delete(path); }
    });
    const listed = await listNotes(vault);
    if (stale()) return false;
    this.all = listed.notes; this.error = null; this.treeStale = false; this.notice = capNotice(listed);
    return true;
  }

  // Obsidian wrote its workspace file (it does that all the time): the tree loads again only when the order changed.
  followOrder(vault, cx) {
    cx.spawn(async (cx) => {
      const order = await readOrder(vault, this.order);
      if (this.vault !== vault || this.order === null || order === this.order) return;
      this.order = order;
      this.load(cx);
    });
  }

  // Links of the notes, off the UI thread: all of them the first time, then only the notes the
  // watcher reported (absolute paths; null = all). A run in progress takes one coalesced re-run.
  reindex(cx, changed) {
    const vault = this.vault;
    if (!vault) return;
    // The vault root itself, a flood of folder events, or paths not under the vault (a symlinked
    // vault reported by its real path) say too little: index everything.
    if (changed && (!underVault(changed, vault) || changed.some((p) => p === vault || p === `${vault}/`)
      || changed.filter((p) => !/\.md$/i.test(p) && !isHidden(vault, p)).length > 20)) changed = null;
    if (this.indexing) {
      const queued = this.reindexAgain;
      this.reindexAgain = queued === "all" || !changed ? "all" : [...(queued ?? []), ...changed];
      return;
    }
    const gen = this.indexGen, all = this.all, full = !this.index || !changed;
    this.indexing = true;
    cx.spawn(async (cx) => {
      try {
        if (full) {
          const index = buildIndex(all, await indexNotes(vault, all));
          if (gen === this.indexGen) { this.index = index; this.indexVer++; }
        } else {
          const known = new Set(all), prefix = `${vault}/`;
          const files = changed.filter((p) => p.startsWith(prefix) && /\.md$/i.test(p)).map((p) => p.slice(prefix.length)).filter((p) => known.has(p));
          // A folder renamed or moved reports the folder, not its notes: index the notes that have no entry yet.
          const folders = changed.filter((p) => p.startsWith(prefix) && !/\.md$/i.test(p) && !isHidden(vault, p));
          if (folders.length) {
            for (const p of missingRaw(this.index, all)) if (!files.includes(p)) files.push(p);
          }
          const raw = files.length ? await indexNotes(vault, files) : new Map();
          if (gen === this.indexGen) { this.index = updateIndex(this.index, all, raw); this.indexVer++; }
        }
        if (gen === this.indexGen) { this.indexError = null; publish("herdsidian.auto", autoFromIndex(this.index?.meta, vault)); }
      } catch (e) { if (gen === this.indexGen) this.indexError = String(e); }
      if (gen !== this.indexGen) return;
      this.indexing = false;
      const again = this.reindexAgain;
      this.reindexAgain = null;
      cx.notify();
      if (again) this.reindex(cx, again === "all" ? null : again);
    });
  }

  // One watch per vault shown: a newer one (another vault, or the same again) ends this one.
  // watchFolder resolves only when something changes, so after an outage the full reload (and the
  // cleared error) waits for the next change batch; there is no periodic reload on purpose.
  watch(cx) {
    const vault = this.vault, generation = ++this.generation;
    if (!vault) return;
    cx.spawn(async (cx) => {
      // A failed watch retries after a growing wait; it ends only when the vault changes or the mod unloads.
      let failures = 0;
      while (this.generation === generation) {
        try {
          const changed = await watchFolder(vault);
          if (this.generation !== generation) return;
          const back = afterOutage(failures);
          failures = 0;
          if (back) {
            // Back after an outage: changes made meanwhile were never reported.
            this.error = null;
            this.order = null;
            this.load(cx);
            this.images.changed(null, cx);
            this.refreshNote(cx);
            continue;
          }
          // A batch that says too little (the vault itself, the real paths of a symlinked one) can hide that file.
          if (changed.includes(`${vault}/${WORKSPACE}`) || touchedFolders(changed, vault, []) === null) this.followOrder(vault, cx);
          // Obsidian rewrites .obsidian/ all the time: that's not a note changing.
          if (changed.every((p) => isHidden(vault, p))) continue;
          this.load(cx, changed);
          this.images.changed(changed, cx);
          this.refreshNote(cx, changed);
        } catch (e) {
          if (this.generation !== generation) return;
          // Shown once per outage, not on every retry.
          if (failures === 0) { this.error = `Cannot watch the vault: ${e}`; cx.notify(); }
          failures++;
          await cx.sleep(backoffMs(failures));
        }
      }
    });
  }

  // The open note changed on disk: take the new text unless there are unsaved edits.
  // changed: the absolute paths the watcher reported; the read is skipped when the note is not among them.
  refreshNote(cx, changed = null) {
    const note = this.note;
    if (!note || this.dirty) return;
    if (!touches(changed, this.vault, note)) return;
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${this.vault}/${note}`).catch(() => null);
      if (text === null || this.note !== note || this.dirty || text === this.loaded) return;
      const before = this.loaded;
      this.loaded = text;
      this.readScroll.keep();
      const cursor = this.mode === "edit" ? selectionOf(this.editor) : null;
      this.editor.set_value(text);
      if (cursor) this.editor.set_selected_range({ start: Math.min(cursor.start, text.length), end: Math.min(cursor.end, text.length) });
      // Marks only in read mode; the baseline is the text shown before the first unmarked change.
      if (this.mode === "read") {
        const from = this.baseline ?? before;
        this.marks = changeMarks(from, text);
        this.baseline = this.marks ? from : null;
      }
      this.setMode(this.mode);
      cx.notify();
    });
  }

  setVault(path, cx) {
    if (!path) return;
    // Unsaved changes ask first; the old note closes before the vault switches.
    if (this.dirty) return this.leave((cx) => { this.close(); this.setVault(path, cx); }, cx);
    this.close();
    this.actions.cancelNoteName(cx); // the prompt belongs to the old vault (AC36)
    localStorage.setItem("vault", path);
    publish("herdsidian.vault", path);
    this.vault = path; this.entries = new Map(); this.folders = new Set(); this.all = []; this.selected = null; this.notice = null;
    this.order = null; this.loading = null; this.treeStale = true;
    this.searching = false; this.query = ""; this.error = null; this.search.set_value("");
    // Another vault: its own index, graph, view and recent notes.
    this.indexGen++; this.indexing = false; this.reindexAgain = null; this.indexError = null;
    this.index = null; this.indexVer++; this.graph = null; this.graphKey = null; this.suggestions = [];
    this.view = { panX: 0, panY: 0, zoom: 1 }; this.hover = null; this.drag = null;
    this.recent = recentOf(path); this.picking = false; this.pickQuery = ""; this.pick.set_value("");
    this.load(cx);
    this.watch(cx);
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const f of [...this.folders]) if (f === path || f.startsWith(path + "/")) { this.folders.delete(f); this.entries.delete(f); }
      return cx.notify();
    }
    this.folders.add(path);
    const { vault, order, pathEpoch } = this, mark = {};
    this.opening.set(path, mark);
    cx.spawn(async (cx) => {
      try {
        const list = await directory(`${vault}/${path}`, order ?? DEFAULT_ORDER);
        // A load read this folder meanwhile, or will (another order or paths), or it was opened again: this older answer
        // must not replace the newer one.
        if (this.opening.get(path) === mark && this.vault === vault && this.order === order && this.pathEpoch === pathEpoch && this.folders.has(path) && !this.entries.has(path)) this.entries.set(path, list);
      } catch (e) { if (this.vault === vault) { this.error = String(e); this.treeStale = true; } }
      cx.notify();
    });
  }

  // Runs `next(cx)` now, or after Save / Discard when the open note has unsaved changes.
  leave(next, cx) {
    if (!this.dirty) return next(cx);
    this.asking = next;
    cx.notify();
  }

  open(path, cx, mode = "read") {
    this.actions.cancelNoteName(cx); // an opened note closes the name prompt (AC36)
    // Also for the note already open: reading it again would drop the typed text.
    this.leave((cx) => this.read(path, cx, mode), cx);
  }

  read(path, cx, mode) {
    const vault = this.vault, epoch = this.pathEpoch;
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${vault}/${path}`).catch(() => null);
      if (this.vault !== vault) return; // the vault changed during the read: that note is not in this one
      if (this.pathEpoch !== epoch) return; // a rename or delete during the read: the path may be dead
      if (text === null) {
        this.error = `Cannot read ${path}`;
        // A Discard before this read cleared the mark: the old note stays open, so its text is still unsaved.
        if (this.editor) this.dirty = this.editor.value() !== this.loaded;
        return cx.notify();
      }
      const asking = path === this.note ? this.asking : null;
      this.close(undefined, path === this.note);
      this.note = path; this.selected = path; this.loaded = text; this.error = null; this.asking = asking; this.readSel = null;
      this.recent = pushRecent(this.recent, path);
      storeRecent(this.vault, this.recent);
      const t = theme();
      this.editor = EditorState.new({ language: "markdown", value: text, soft_wrap: true, line_numbers: false, folding: false,
        font_family: settings().font_family, font_size: 13,
        syntax: { keyword: t.accent, string: t.ansi2, comment: t.muted, function: t.ansi4, type: t.ansi5, punctuation: t.muted, constant: t.ansi6 } });
      this.editor.on("change", (_e, cx) => { const d = this.editor.value() !== this.loaded; if (d !== this.dirty) { this.dirty = d; cx.notify(); } });
      this.setMode(mode);
      cx.notify();
    });
  }

  // Also Herdr's teardown hook, called with cx when a popup copy closes: the overlay answers first.
  // keepImages: the same note is read again, so its image states stay while the images are checked again.
  close(cx, keepImages = false) {
    if (this.overlay) return this.overlay.closed(cx);
    this.editor?.release();
    this.editor = null; this.note = null; this.foldOverride = null; this.dirty = false; this.conflict = false; this.asking = null;
    this.clearMarks();
    this.model = null;
    if (keepImages) return;
    this.images.reset();
    this.readScroll.top();
  }

  // The person touched the read view (or left it): the marks go and the baseline is the text now.
  clearMarks(cx) {
    if (this.marks) this.readScroll.keep();
    this.marks = null; this.markModel = null; this.baseline = null; this.readSel = null; // the block views go: their selection with them
    cx?.notify();
  }

  setMode(mode) {
    this.mode = mode; this.readSel = null; // the read view is drawn anew: no selection survives it
    if (mode !== "read") this.clearMarks();
    if (mode !== "read") return;
    // Read again checks the image files again (a new rev); the models are built here, never in render.
    this.readRev++;
    if (this.editor) this.preview = render(this.editor.value());
    this.relink();
  }

  // The embed models of the open note, with the file embeds that resolved as links (Q7). The rev stays.
  relink() {
    const linked = this.images.linked();
    const scheme = this.images.scheme;
    this.model = this.editor ? noteModel(this.editor.value(), linked, scheme) : null;
    this.markModel = this.marks ? blocksModel(this.marks.lines, this.marks.blocks, linked, scheme) : null;
  }

  // force: overwrite even though the note changed outside since it was opened.
  // A write refused for a stale snapshot is a conflict; any other failure is an error.
  save(force, cx) {
    if (!this.note || (!this.dirty && !force)) return;
    // A forced save reads nothing at a path that just moved, and would make the file again there (AC55, AC57).
    const moving = () => notify({ title: "The note is moving. Save again in a moment.", level: "warning" });
    if (this.moving) return moving();
    const note = this.note, path = `${this.vault}/${note}`, editor = this.editor, text = editor.value(), epoch = this.pathEpoch;
    cx.spawn(async (cx) => {
      try {
        const expected = force ? await readTextFile(path) : this.loaded;
        // The same risk if a rename or delete began during that read.
        if (force && (this.moving || this.pathEpoch !== epoch)) return moving();
        await writeTextFile(path, text, expected);
      } catch (e) {
        const now = await readTextFile(path).catch(() => null);
        if (this.note === note) { if (now !== null && now !== this.loaded) this.conflict = true; else this.error = `Cannot save: ${e}`; }
        // The same editor under another path: the note moved during the write. It stays dirty, with its text.
        else if (this.editor === editor) notify({ title: "The note moved while saving. Save it again.", level: "warning" });
        return cx.notify();
      }
      // The write landed before a move: the text moved with the file, and the editor is still that note.
      if (this.note !== note && this.editor !== editor) return;
      this.loaded = text; this.dirty = this.editor.value() !== text; this.conflict = false; this.error = null;
      this.clearMarks(); // our own write is not an outside change (AC2)
      const next = this.asking; this.asking = null;
      if (next && !this.dirty) next(cx);
      cx.notify();
    });
  }

  newNote(cx) {
    if (!this.vault) return this.chooseVault(cx);
    this.actions.askNoteName("", cx);
  }

  // A link in the rendered note: another note, a web page, or a relative .md path.
  follow(url, cx) {
    // The file-link scheme of this mount and hsimg:<n> are the image controller's, also when they open nothing.
    if (this.images.openLink(url)) return;
    if (/^(?:https?|mailto):/i.test(url)) return exec(window()?.platform === "macos" ? "open" : "xdg-open", [url]);
    const target = linkTarget(url);
    if (!target) return;
    const hit = resolve(this.all, this.note, target);
    if (hit) this.open(hit, cx);
    else { this.error = `No note named "${target}"`; cx.notify(); }
  }

  // `tone`: "folder" (foreground name), "note" (muted name) or "selected" (the last note opened).
  // `menu`: the right-click handler of this row.
  row(id, t, depth, icon, label, action, extra, tone = "note", menu = null) {
    const selected = tone === "selected", tk = tokens(t);
    return h_flex().id(id).h(28).flex_none().pl(8 + depth * 16).pr(8).gap(8).items_center().rounded(RADIUS.card).cursor_pointer()
      .when(selected, (el) => el.bg(tk.accentSoft)).when(!selected, (el) => el.hover((s) => s.bg(tk.pill))).on_click(action)
      .when(Boolean(menu), (el) => el.on_mouse_down("right", menu))
      .child(icon)
      .child(div().flex_1().min_w(0).truncate().text_color(tone === "note" ? t.muted : t.foreground).when(selected, (el) => el.font_medium()).child(label))
      .when(Boolean(extra), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).truncate().max_w(140).child(extra)));
  }

  rows(prefix, depth, out, t) {
    for (const e of this.entries.get(prefix) ?? []) {
      const path = prefix ? `${prefix}/${e.name}` : e.name, open = this.folders.has(path), selected = !e.dir && path === this.selected;
      out.push(this.row(`note-${path}`, t, depth,
        e.dir ? h_flex().gap(8).flex_none().items_center()
          .child(svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(9).text_color(t.muted))
          .child(svg("mods/herdsidian/folder.svg").size(16).text_color(t.accent))
          : h_flex().gap(8).flex_none().items_center().child(div().w(9)).child(svg("mods/files/file.svg").size(14).text_color(selected ? t.accent : t.muted)),
        e.dir ? e.name : base(e.name),
        (_e, cx) => (e.dir ? this.toggle(path, cx) : this.open(path, cx)),
        null, e.dir ? "folder" : selected ? "selected" : "note", this.actions.rowMenu(path, e.dir ? "dir" : "note")));
      if (e.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  found(t) {
    const q = this.query;
    const hits = matchNotes(this.all, q, 200);
    return hits.length
      ? hits.map((p) => this.row(`hit-${p}`, t, 0, svg("mods/files/file.svg").size(14).flex_none().text_color(p === this.selected ? t.accent : t.muted), base(p),
        (_e, cx) => this.open(p, cx), dirOf(p) || null, p === this.selected ? "selected" : "note", this.actions.rowMenu(p, "note")))
      : [div().p(8).text_size(12).text_color(t.muted).child("No note matches")];
  }

  // To the rail, or back to the width it had. layout.resize does not clamp what it stores, so restoreWidth does (AC9).
  // In full width it ends full width at the rail, and the width from before full width is the one Expand restores.
  collapse() {
    const tree = layout(), raw = shared(SIDEBAR_FULL_STORE);
    if (fullState(tree, raw).on) {
      const plan = fullOff(tree, raw, { rail: true });
      if (typeof plan.width === "number") localStorage.setItem("width", String(plan.width));
      return this.leaveFull(plan);
    }
    const rail = narrow();
    if (!rail) localStorage.setItem("width", String(width() ?? SIDEBAR_WIDTH.start));
    this.ownPx = rail ? restoreWidth(localStorage.getItem("width")) : SIDEBAR_WIDTH.rail;
    run("layout.resize", { id: "herdsidian", px: this.ownPx });
  }

  // Full width on or off, from the layout and the record read now (never from a render's copy).
  // On: the record is stored first, then the commands run. Off: the commands run, then the record is cleared.
  toggleFull() {
    const tree = layout(), raw = shared(SIDEBAR_FULL_STORE), { can, on } = fullState(tree, raw);
    if (!can) return;
    if (on) return this.leaveFull(fullOff(tree, raw));
    this.enterFull(fullOn(tree));
  }

  enterFull(plan) {
    if (!plan) return;
    setShared(SIDEBAR_FULL_STORE, plan.record);
    runAll(plan.commands);
  }

  // Full width ends before a send focuses the agent's terminal, which it hides (as Go to agent, plan Decision 7).
  leaveFullForAgent() {
    const tree = layout(), raw = shared(SIDEBAR_FULL_STORE);
    if (fullState(tree, raw).on) this.leaveFull(fullOff(tree, raw));
  }

  // The plan's first command is the resize: its px is kept, so the snap does not read it as a drag.
  leaveFull(plan) {
    runAll(plan.commands);
    setShared(SIDEBAR_FULL_STORE, null);
    this.ownPx = plan.commands[0][1].px;
  }

  // A left release anywhere in the window (the rail too): it ends the handle's drag, or acts on an armed snap
  // (plan Decisions 8, 9). Every release drops the arm; only a drag with the left button held snaps.
  released(e, cx) {
    const held = this.leftHeld;
    this.leftHeld = false;
    if (this.edgeDrag) return this.edgeReleased(e, cx);
    if (!this.snapArmed) return;
    this.snapArmed = false;
    const tree = layout(), s = snapState(tree, snapEnv());
    if (held && s.over) this.enterFull(fullOn(tree, { width: s.width }));
    cx.notify();
  }

  // Every pointer move in the window: the handle's drag takes it; else a move with the left button held marks a
  // drag in progress, and a move with no left button drops the arm (the release was missed).
  windowMoved(e, cx) {
    if (this.edgeDrag) return this.edgeMoved(e, cx);
    if (e?.pressed_button === "left") { this.leftHeld = true; return; }
    this.leftHeld = false;
    if (!this.snapArmed) return;
    this.snapArmed = false;
    cx.notify();
  }

  // The handle's release: full width ends at the released width, under the limit the record's columns leave.
  edgeReleased(e, cx) {
    this.edgeDrag = null;
    const tree = layout(), raw = shared(SIDEBAR_FULL_STORE), env = snapEnv();
    if (fullState(tree, raw).on) {
      const record = readFull(raw), leftPx = find(tree, "sidebar")?.size?.px;
      const limit = normalMax({ ...env, left: (record?.left ?? true) ? leftPx : 0, divider: tree?.divider?.width });
      const px = edgeRelease({ x: e?.position?.x / zoomOf(), viewport: env.viewport, limit });
      if (px !== null) this.leaveFull(fullOff(tree, raw, { px }));
    }
    cx.notify();
  }

  // The handle's press: the drag starts here; the press is stopped, so it does not drag the window.
  edgePressed(e, cx) {
    cx.stop_propagation();
    const x = e?.position?.x / zoomOf();
    this.edgeDrag = { x: Number.isFinite(x) ? x : 0 };
    cx.notify();
  }

  // Every pointer move while the handle is dragged: a move with no left button cancels; else the preview line follows.
  edgeMoved(e, cx) {
    if (!this.edgeDrag) return;
    if (e?.pressed_button !== "left") { this.edgeDrag = null; return cx.notify(); }
    const x = e.position?.x / zoomOf();
    if (!Number.isFinite(x) || x === this.edgeDrag.x) return;
    this.edgeDrag = { x };
    cx.notify();
  }

  // One sample of the block's px per render: a px change in the same window that this copy did not ask for, while
  // the left button is held, is a drag step and arms the snap. A new window size or this copy's own px drops it.
  // Only the copy's own fields change: no store, no command.
  sampleSnap() {
    const sample = { px: width(), viewport: viewport() };
    if (sample.viewport !== this.snapLast?.viewport || sample.px === this.ownPx) this.snapArmed = false;
    else if (this.leftHeld && dragSeen(this.snapLast, sample, this.ownPx)) this.snapArmed = true;
    this.snapLast = sample;
  }

  // The tab control's pointer handlers (sidebar-view.js `on`): drag to reorder, the split menu, the measured width.
  tabHandlers() {
    return {
      press: (id, _e, cx) => this.dragTabs({ type: "press", id }, cx),
      move: (id, _e, cx) => this.dragTabs({ type: "move", id }, cx),
      release: (id, _e, cx) => this.dragTabs({ type: "release", id }, cx),
      up: (_e, cx) => this.dragTabs({ type: "up" }, cx),
      // Fires on every pointer move in the window: only a drag in progress listens.
      windowMove: (e, cx) => { if (this.tabDrag && outside(e)) this.dragTabs({ type: "leave" }, cx); },
      menu: (id, e, cx) => this.tabMenu(id, e, cx),
      size: (size, cx) => {
        const px = size.width / zoomOf();
        if (px === this.tabsPx) return;
        this.tabsPx = px;
        cx.notify();
      },
    };
  }

  // One step of the reorder machine (sidebar-drag.js). A reorder writes only the order, never { tab } (AC12, AC16).
  dragTabs(event, cx) {
    const before = this.tabDrag, { state, move } = dragStep(before, event);
    this.tabDrag = state;
    if (move) setLayout({ order: moveTab(readSidebarLayout(shared(SIDEBAR_LAYOUT_STORE)).order, move.from, move.to) });
    // A move gives a new state object each time: draw again only when the feedback changed.
    if (move || state?.from !== before?.from || state?.over !== before?.over) cx.notify();
  }

  // A right-click on a segment: the split row (Open below or Close below, none on the top tab) and Hide tab, in a popup
  // copy of this mod. Nothing for a hidden tab, or when one tab alone is enabled: it cannot be hidden (AC7, AC33).
  tabMenu(id, e, cx) {
    cx.stop_propagation();
    const { tab: top, bottom, order } = sidebar();
    if (order.length < 2 || !order.includes(id)) return;
    const item = splitMenu(id, top, bottom);
    const place = placeMenu(e.position, item ? 2 : 1, globalThis.window?.viewport_size?.(), settings()?.zoom);
    openOverlay({ mod: "herdsidian", kind: "popup", frame: "none", ...place, props: { sidebarMenu: { tab: id, op: item?.op ?? null } } });
  }

  // The search box comes and goes; hiding it clears the search.
  toggleSearch(cx) {
    const rail = narrow();
    if (rail) this.collapse();
    this.searching = !this.searching || rail;
    if (this.searching) this.search.focus();
    else { this.search.set_value(""); this.query = ""; }
    cx.notify();
  }

  // `order` holds the enabled tabs only: the two Notes actions go with Notes when it is hidden (AC12).
  rail(t, tab, order) {
    const k = tokens(t), notes = order.includes("notes");
    // The layout block drags the window (window_drag): a press on the rail does not.
    return v_flex().id("herdsidian").size_full().pt(8).gap(4).items_center().bg(k.glass).on_mouse_down("left", stopPress)
      // A drag of the rail's edge is seen, and its release drops the arm, here too (the snap, Decision 8).
      .on_window_mouse_up("left", (e, cx) => this.released(e, cx))
      .on_window_mouse_move((e, cx) => this.windowMoved(e, cx))
      .child(iconButton("notes-expand", t, "panel-right", "Expand sidebar", () => this.collapse()))
      .children(railTabs(t, k, { tab, order, onSelect: (id) => { if (this.host.selectTab(id) !== false) this.collapse(); } }))
      .when(notes && Boolean(this.vault), (el) => el.child(iconButton("notes-search-rail", t, "search", "Find a note", (_e, cx) => this.toggleSearch(cx))))
      .when(notes && !this.note, (el) => el.child(iconButton("notes-new-rail", t, "square-pen", "New note", (_e, cx) => { this.collapse(); this.newNote(cx); })));
  }

  chooseVault(cx) {
    cx.spawn(async (cx) => { this.setVault(await pickFolder({ prompt: "Choose an Obsidian vault" }), cx); cx.notify(); });
  }

  browser(t) {
    if (!this.vault) return v_flex().flex_1().flex_basis(0).min_h(120).p(16).gap(10).text_size(12.5).text_color(t.muted)
      .child("Choose a folder of Markdown notes, or create an empty one to start. An Obsidian vault works too; Obsidian is not needed.")
      .child(div().id("notes-choose").self_start().px(10).h(28).flex().items_center().rounded(RADIUS.card).bg(t.solid).text_color(t.solid_foreground)
        .cursor_pointer().on_click((_e, cx) => this.chooseVault(cx)).child("Choose a vault"));
    return v_flex().flex_1().flex_basis(0).min_h(120)
      .when(this.searching, (el) => el.child(div().px(10).pb(6).flex_none().child(h_flex().h(30).px(8).gap(6).items_center().rounded(RADIUS.card).bg(tokens(t).pill)
        .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.muted))
        .child(Input.new(this.search).flex_1().text_size(12.5).text_color(t.foreground)))))
      .child(v_flex().id("notes-tree").flex_1().min_h(0).px(6).pb(8).overflow_y_scrollbar()
        .when(!this.query, (el) => el.on_mouse_down("right", this.actions.rowMenu("", "root")))
        .children(this.query ? this.found(t) : this.rows("", 0, [], t)));
  }

  pill(id, t, label, on, action) {
    return div().id(id).px(8).h(22).flex().items_center().rounded(RADIUS.control).text_size(11.5).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.raised)).hover((s) => s.text_color(t.foreground))
      .on_click(action).child(label);
  }

  reader(t, cx) {
    const read = this.mode === "read";
    const banner = (text, actions) => v_flex().mx(10).mb(6).px(10).py(8).gap(6).flex_none().rounded(RADIUS.card)
      .bg(alpha(t.blocked, 0.12)).text_size(12).text_color(t.foreground).child(div().child(text)).child(h_flex().gap(6).children(actions));
    const act = (id, label, action) => div().id(id).px(8).h(22).flex().items_center().rounded(RADIUS.control).bg(t.raised).cursor_pointer()
      .hover((s) => s.bg(tokens(t).pill)).on_click(action).child(label);
    return v_flex().flex_1().flex_basis(0).min_h(120)
      .child(h_flex().h(34).px(10).gap(6).flex_none().items_center()
        .child(this.pill("mode-read", t, "Read", read, (_e, cx) => { this.setMode("read"); cx.notify(); }))
        .child(this.pill("mode-edit", t, "Edit", !read, (_e, cx) => { this.setMode("edit"); cx.notify(); }))
        .child(keycap(t, "⌘E"))
        .child(div().flex_1())
        .when(this.dirty, (el) => el.child(div().size(7).rounded_full().bg(t.working)))
        .child(this.pill("save", t, "Save", false, (_e, cx) => this.save(false, cx)))
        .child(keycap(t, "⌘S")))
      .when(this.conflict, (el) => el.child(banner("Changed outside Herdr since you opened it.", [
        act("reload", "Reload", (_e, cx) => { this.asking = null; this.read(this.note, cx, this.mode); }),
        act("overwrite", "Overwrite", (_e, cx) => this.save(true, cx)),
      ])))
      .when(Boolean(this.asking) && !this.conflict, (el) => el.child(banner("Unsaved changes.", [
        act("ask-save", "Save", (_e, cx) => this.save(false, cx)),
        act("ask-discard", "Discard", (_e, cx) => { const next = this.asking; this.dirty = false; this.asking = null; next(cx); cx.notify(); }),
        act("ask-cancel", "Cancel", (_e, cx) => { this.asking = null; cx.notify(); }),
      ])))
      .child(read ? this.readMenuFrame(this.readView(t, cx)) : div().id("notes-edit").flex_1().min_h(0).px(6).on_mouse_down("right", (e, cx) => this.editMenu(e, cx))
        .child(Editor.new(this.editor).size_full()));
  }

  // The rendered note: one TextView.markdown, or, while change marks show, one per block with the
  // changed blocks tinted. Any scroll, key press or mouse release in the view clears the marks. A press
  // must not: clearing swaps the TextViews, which would eat the click on a link.
  readView(t, cx) {
    const frame = div().id("notes-read").flex_1().min_h(0).px(16).pb(16).overflow_y_scrollbar().text_size(13).text_color(t.foreground);
    // The last settled selection, kept with the source its view rendered and its note; a null from another view keeps it.
    const note = this.note;
    const view = (id, markdown) => TextView.markdown(id, markdown).selectable(true).on_link_click((url, cx) => this.follow(url, cx))
      .on_selection_change((sel) => { if (sel) this.readSel = { id, sel, markdown, note }; else if (this.readSel?.id === id) this.readSel = null; });
    const marks = this.marks;
    // The zero-embed rule: a note with no embed goes on below exactly as before images (plan Decision 1).
    const model = this.drawnModel();
    if (model?.embeds.length) return this.imageView(t, cx, frame, view, model);
    if (!marks) return this.readScroll.frame(frame, [view(`md-${this.note}`, this.preview)], zoomOf);
    return this.markedBlocks(t, frame, (i) => [view(`md-${this.note}-${i}`, marks.rendered[i])]);
  }

  // The reader while change marks show: one wrapper per block, the changed ones tinted; `bodyOf(i)` gives the
  // children of block i, `bare(i)` whether an embed touches its top (then no space is drawn there). Any scroll, key press
  // or mouse release in the frame clears the marks.
  markedBlocks(t, frame, bodyOf, bare = () => false) {
    const marks = this.marks, tk = tokens(t), marked = new Set(marks.marked), clear = (_e, cx) => this.clearMarks(cx);
    const area = frame.track_focus(this.readFocus).on_scroll_wheel(clear).on_key_down(clear)
      .on_mouse_up("left", clear).on_mouse_up("right", clear).on_mouse_up("middle", clear);
    return this.readScroll.frame(area, marks.blocks.map((_block, i) => (marked.has(i)
      // The bar floats over the block's left edge: it takes no width from the text.
      ? div().relative().bg(tk.changeMark).child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent))
      : div()).mt(bare(i) ? 0 : marks.gaps[i]).children(bodyOf(i))), zoomOf);
  }

  // The embed model the reader draws: per block while change marks show, else the whole note.
  drawnModel() {
    return this.marks ? this.markModel : this.model;
  }

  // A note with embeds: text parts and embed blocks in source order; with marks each block keeps its wrapper and
  // holds its parts. Render only asks for a load (it runs after the render) and reads the states as they are.
  imageView(t, cx, frame, view, model) {
    this.images.want(this.readRev, model, cx);
    const tk = tokens(t), on = this.images.handlers();
    const column = columnOf({ measured: this.readWidth, layoutPx: full().on ? undefined : width(), viewport: viewport() });
    const parts = (list, id) => list.map((part, k) => {
      if (part.kind === "text") return div().child(view(`${id}-p${k}`, part.markdown));
      const embed = model.embeds[part.n], item = embed ? embedItem(embed, this.images.stateOf(embed), column) : null;
      return item ? embedBlock(t, tk, item, on) : null;
    }).filter(Boolean);
    const marks = this.marks;
    if (!marks) return this.readScroll.frame(frame, parts(model.groups[0].parts, `md-${this.note}`), zoomOf);
    const embedAt = (i, end) => { const part = model.groups[i]?.parts?.at(end); return Boolean(part) && part.kind !== "text"; };
    return this.markedBlocks(t, frame, (i) => {
      const id = `md-${this.note}-${i}`, group = model.groups[i];
      return group?.parts ? parts(group.parts, id) : [view(id, marks.rendered[i])];
    }, (i) => embedAt(i, 0) || embedAt(i - 1, -1));
  }

  // The right-click menu sits on a frame around the reader: notes-read's own handlers only clear the marks, and
  // a press there must not (see readView); opening the menu clears nothing. With an image it also measures the column.
  readMenuFrame(reader) {
    const sized = Boolean(this.drawnModel()?.embeds.some((e) => e.kind === "image"));
    return v_flex().id("notes-read-menu").flex_1().min_h(0).on_mouse_down("right", (e, cx) => this.readMenu(e, cx)).child(reader)
      .when(sized, (el) => el.on_size_change((size, cx) => {
        const px = size?.width / zoomOf();
        if (!Number.isFinite(px) || px === this.readWidth) return;
        this.readWidth = px;
        cx.notify();
      }));
  }

  // Right-click on the rendered note: copy, copy as Markdown and send the selection, copy the path, edit.
  readMenu(event, cx) {
    if (!this.note) return;
    const sel = this.readSel?.note === this.note ? this.readSel : null;
    const model = readMenu({ selection: sel?.sel ?? null, markdown: sel?.markdown, path: `${this.vault}/${this.note}` });
    // The drawn text holds internal links for embeds; Copy as Markdown gives the note's own text.
    if (model.texts["copy-md"]) model.texts["copy-md"] = this.images.sourceOf(model.texts["copy-md"]);
    this.textMenus.open(event, cx, { ...model, target: { surface: "read", note: this.note } });
  }

  // Right-click on the note being edited: cut, copy, paste, select all, send the selection, copy the path.
  editMenu(event, cx) {
    if (!this.note || !this.editor) return;
    const value = this.editor.value(), range = selectionOf(this.editor);
    const model = editorMenu({ surface: "edit", value, range, path: `${this.vault}/${this.note}` });
    this.textMenus.open(event, cx, { ...model, target: { surface: "edit", note: this.note, range, length: value.length } });
  }

  // The focused agent, its space and its folder, read live (A3, F3). The memory of the last agent
  // per space is assigned here, not notified, so clicking in this panel keeps the agent (AC21).
  // Called from render: the shared write (which re-renders every mod) is deferred to a spawn, and only when changed.
  focus(cx) {
    const all = spaces();
    const picked = pickAgent({ agents: agents(), focused: focused(), spaces: all, memory: this.agentMemory });
    this.agentMemory = picked.memory;
    if (changedJson(shared("herdsidian.memory"), picked.memory)) {
      const memory = picked.memory;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        publish("herdsidian.memory", memory);
      });
    }
    const agent = picked.agent, space = all.find((s) => s.id === picked.spaceId) ?? null;
    const cwd = agent ? panes().find((p) => p.pane === agent.pane)?.cwd ?? null : null;
    return { agent, space, cwd, liveIds: all.map((s) => s.id) };
  }

  // focus() plus this space's context notes (links, the agent's pins, auto links), in A4 order.
  scene(cx) {
    const f = this.focus(cx);
    if (this.liveNotes?.of !== this.all) this.liveNotes = { of: this.all, set: new Set(this.all) };
    const where = spaceWhere(f.space, this.vault, f.agent);
    const entry = where ? findEntry(this.ctx.doc, where, f.liveIds) : null;
    const auto = autoLinks(this.index?.meta ?? NO_META, f.cwd, home());
    return { ...f, where, notes: contextNotes(entry, f.agent?.address ?? null, auto, this.liveNotes.set) };
  }

  // The graph's center: the open note, else the first context note (AC12).
  center(notes) {
    return this.vault ? this.note ?? notes[0]?.path ?? null : null;
  }

  // The Graph section's model for graph-view.js. While hidden it does no more than the header needs.
  // The neighborhood, layout, git folder and suggestions come from refresh(), never from here (AC17).
  graphModel(cx) {
    const m = {
      hidden: this.hidden, folded: false, foldDetail: null, hops: this.hops, count: 0, omitted: 0, message: null, error: null,
      nodes: [], labels: [], area: this.area, segments: [], hotSegments: [], hover: this.hover,
      agentLabel: null, agentOnlyAllowed: false, chips: [], suggestions: [],
      canAddCurrent: Boolean(this.note), send: { ok: false, reason: null },
      picking: false, pickState: this.pick, pickHits: [],
    };
    if (this.hidden) { this.focus(cx); return m; }

    const s = this.scene(cx), center = this.center(s.notes);
    const linked = new Set(s.notes.map((n) => n.path));
    const key = JSON.stringify([this.vault, this.indexVer, center, this.hops, s.cwd, s.space?.name ?? null, s.space?.machine ?? null, this.recent, [...linked]]);
    if (key !== this.graphKey) {
      this.graphKey = key;
      this.refresh(key, { center, hops: this.hops, cwd: s.cwd, space: s.space, linked: [...linked] }, cx);
    }

    const g = this.graph;
    if (g) { m.count = g.nodes.length; m.omitted = g.omitted; }
    // Reading a note folds the graph to its header (V6); the header still needs the count.
    const fold = graphFold({ hidden: this.hidden, note: this.note, override: this.foldOverride, count: m.count });
    m.folded = fold.folded; m.foldDetail = fold.detail;
    if (g && !fold.folded) {
      const screen = toScreen(g.positions, g.edges, this.view, this.area);
      m.segments = screen.segments;
      if (this.hover) m.hotSegments = toScreen(g.positions, g.edges.filter(([a, b]) => a === this.hover || b === this.hover), this.view, this.area).segments;
      const hinted = new Set(this.suggestions), far = this.view.zoom >= 1.5;
      for (const n of g.nodes) {
        const p = screen.nodes.get(n.path);
        if (!p?.inside) continue;
        const kind = n.hop === 0 ? "center" : n.hop === 1 ? "near" : "far";
        m.nodes.push({ path: n.path, label: base(n.path), x: p.x, y: p.y, size: kind === "center" ? 14 : kind === "near" ? 10 : 8,
          kind, linked: linked.has(n.path), suggested: hinted.has(n.path), degree: n.degree, hovered: n.path === this.hover });
      }
      // Hop-2 labels only on hover or at zoom >= 1.5 (D3); the rest are culled by priority so none overlap.
      m.labels = placeLabels(m.nodes.filter((n) => n.kind !== "far" || far || n.hovered), undefined, this.area);
    }
    m.message = sectionMessage({ vault: this.vault, error: this.indexError, index: this.index, center, graph: g });
    m.error = this.indexError ?? this.ctxError;

    const agent = s.agent;
    m.agentLabel = agent ? `${agent.program?.name ?? agent.app ?? "Agent"} · ${s.space?.name ?? agent.space_name}` : null;
    m.agentOnlyAllowed = Boolean(agent);
    m.chips = s.notes.map((n) => ({ path: n.path, label: base(n.path), scope: n.scope }));
    m.suggestions = this.suggestions.filter((p) => !linked.has(p)).map((p) => ({ path: p, label: base(p) }));
    m.send = this.sending ? { ok: false, reason: "Sending…" } : canSend({ agent, space: s.space, notes: s.notes });
    m.picking = this.picking;
    if (this.picking) m.pickHits = matchNotes(this.all, this.pickQuery, 6).map((p) => ({ path: p, label: base(p) }));
    return m;
  }

  // Off the render path: the repo folder of the agent's cwd (git, local spaces only), the
  // neighborhood and its layout, and the suggestions. A newer key makes this run stale.
  refresh(key, input, cx) {
    cx.spawn(async (cx) => {
      await cx.sleep(0); // let the render that started this finish first: no work or notify inside it
      try {
        const { cwd, space } = input;
        let top = null;
        if (cwd && space?.machine == null) {
          let pending = this.repoOf.get(cwd); // the in-flight or finished git call, shared by every refresh
          if (!pending) {
            pending = gitTop(cwd); // never rejects
            this.repoOf.set(cwd, pending);
          }
          top = await pending;
          if (top === null) this.repoOf.delete(cwd); // not cached: a later `git init` is seen
        }
        if (this.graphKey !== key) return;
        const index = this.index;
        const g = index && input.center ? neighborhood(index, input.center, input.hops) : null;
        this.graph = g && { ...g, positions: ringLayout(g) };
        this.suggestions = index && space
          ? suggest({ notes: index.notes, meta: index.meta, spaceName: space.name, repoName: leaf(top ?? cwd), recent: this.recent, linked: input.linked })
          : [];
        if (this.refreshFailed) { this.refreshFailed = false; this.indexError = null; }
      } catch (e) { this.indexError = String(e); this.refreshFailed = true; }
      cx.notify();
    });
  }

  // The Graph section's callbacks (graph-view.js `on`); every one ends with the gpui `cx`.
  callbacks() {
    return {
      toggle: (cx) => {
        const next = foldClick({ hidden: this.hidden, note: this.note, override: this.foldOverride });
        this.foldOverride = next.override;
        if (next.hidden !== this.hidden) {
          this.hidden = next.hidden;
          if (this.hidden) localStorage.setItem("graph.hidden", "1"); else localStorage.removeItem("graph.hidden");
        }
        this.hover = null; this.drag = null; this.picking = false;
        cx.notify();
      },
      setHops: (n, cx) => { this.hops = n === 1 ? 1 : 2; localStorage.setItem("graph.hops", String(this.hops)); cx.notify(); },
      fit: (cx) => { this.view = { panX: 0, panY: 0, zoom: 1 }; cx.notify(); },
      open: (path, cx) => this.open(path, cx),
      hover: (path, hovered, cx) => {
        if (hovered) this.hover = path;
        else if (this.hover === path) this.hover = null;
        else return;
        cx.notify();
      },
      dragStart: (point, cx) => { this.drag = { x: point.x, y: point.y, panX: this.view.panX, panY: this.view.panY }; cx.notify(); },
      dragMove: (point, cx) => {
        const d = this.drag;
        if (!d) return;
        this.view = { ...this.view, panX: d.panX + point.x - d.x, panY: d.panY + point.y - d.y };
        cx.notify();
      },
      dragEnd: (cx) => { if (this.drag) { this.drag = null; cx.notify(); } },
      wheel: (point, deltaY, cx) => { this.view = zoomAt(this.view, point, deltaY, this.area); cx.notify(); },
      size: ({ width, height }, cx) => {
        if (width === this.area.width && height === this.area.height) return;
        this.area = { width, height };
        cx.notify();
      },
      unlink: (path, scope, cx) => this.change(scope === "auto" ? { type: "exclude", note: path } : { type: "unlink", note: path }, cx),
      scope: (path, agentOnly, cx) => this.change({ type: "scope", note: path, agentOnly }, cx),
      pin: (path, cx) => this.change({ type: "link", note: path }, cx),
      pick: (cx) => this.openPicker(cx),
      pickChoose: (path, cx) => { this.closePicker(); this.change({ type: "link", note: path }, cx); },
      pickClose: (cx) => { this.closePicker(); cx.notify(); },
      addCurrent: (cx) => this.linkCurrent(cx),
      send: (cx) => this.send(cx),
    };
  }

  // focus: the "+ add note" button focuses the input; ⌘L leaves the keyboard where it is (for example in the agent).
  openPicker(cx, focus = true) {
    if (!this.vault) return; // No vault: no section to draw the picker in.
    if (this.hidden) { this.hidden = false; localStorage.removeItem("graph.hidden"); }
    this.picking = true; this.pickQuery = ""; this.pick.set_value("");
    if (focus) this.pick.focus();
    cx.notify();
  }

  closePicker() {
    this.picking = false; this.pickQuery = ""; this.pick.set_value("");
  }

  // Links the note open in the reader to this space; nothing when none is open (AC22).
  linkCurrent(cx) {
    if (this.note) this.change({ type: "link", note: this.note }, cx);
  }

  // One change to the context file (create on first link, keep other spaces), then the new doc.
  change(change, cx) {
    const s = this.scene(cx);
    if (!s.where) { this.ctxError = this.vault ? "No space to link notes to" : "Choose a vault first"; return cx.notify(); }
    cx.spawn(async (cx) => {
      try {
        this.stateDir ??= await stateDir();
        const doc = await saveContext(this.stateDir, change, s.where, s.liveIds);
        this.ctx = { status: "ok", doc }; this.ctxError = null;
      } catch (e) { this.ctxError = String(e); }
      cx.notify();
    });
  }

  // Send to agent (plan Decision 5, D4): paths only, at most 600 characters, never submitted.
  // Copy, then focus the agent's terminal and paste; if that cannot apply the text stays copied.
  send(cx) {
    const s = this.scene(cx);
    if (this.sending) return; // A second click while the first send runs.
    if (!this.vault || !s.agent || !canSend({ agent: s.agent, space: s.space, notes: s.notes }).ok) return;
    const { text, skipped, overflow = 0 } = deliveryText(sendOrder(s.notes, this.center(s.notes)), this.vault, s.agent);
    const name = s.agent.program?.name ?? s.agent.app ?? "the agent", address = s.agent.address;
    const toasts = sendToasts(name, skipped, overflow);
    if (!text) return notify({ title: toasts.nothing, level: "warning" });
    this.leaveFullForAgent();
    sendText(cx, this, { text, address, name, more: toasts.more }, { run, focused, notify });
  }

  render(cx) {
    if (this.overlay) return this.overlay.render(cx);
    this.handleShared(cx);
    const t = theme();
    // The tab, the enabled order and the bottom tab are resolved (plan Decision 1), so this render already draws a
    // swap, and never a hidden tab, whatever the stores say.
    const { tab, bottom, order, splitTop, repair } = sidebar();
    // Another mod wrote { tab } or the hidden list: the stores are put right after this render, from fresh reads.
    if (repair) cx.spawn(async (cx) => { await cx.sleep(0); repairSidebar(); });
    const rail = narrow(), shown = bottom ? [tab, bottom] : [tab];
    this.sampleSnap();
    const { can, on } = full();
    // The Git tab in neither section: its card goes and its next show reloads (AC17, AC45, AC28). No command runs.
    if (!shown.includes("git") || rail) this.gitTab?.left(cx);
    // The same for Changes: an open Discard card goes when the tab is not shown.
    if (!shown.includes("changes") || rail) this.changesTab?.left();
    // The name prompt lives in the Notes tab: it closes when Notes is not shown (no cx here: render may not notify).
    if (this.actions.naming && !shown.includes("notes")) this.actions.closeNoteName();
    // The first frame's control width: the full-width button and its gap take 36 px more of the header.
    const firstWidth = tabsWidth(width());
    const step = stepMotion(this.motion, { top: tab, shown, order, wide: !rail,
      width: rail ? null : this.tabsPx ?? (firstWidth !== null && can ? firstWidth - 36 : firstWidth) });
    this.motion = step.state;
    // The first render of a switch draws the start values; one more render draws the end ones (plan Decision 4).
    if (step.again) cx.spawn(async (cx) => { await cx.sleep(0); cx.notify(); });
    if (rail) return this.rail(t, tab, order);
    const k = tokens(t);
    const frame = (id) => bodyFrame(id, id === "notes" ? this.notesTab(t, cx) : this.tabBody(id).render(t, cx), step.body);
    // The split group is a native element with no pointer handlers: a plain column around it stops the press.
    const body = bottom
      ? v_flex().flex_1().min_h(0).child(splitFrame(t, k, { top: { tab, frame: frame(tab) }, bottom: { tab: bottom, frame: frame(bottom) }, splitTop,
        // on_resize sizes are window px (plan R5); only the top panel's height is stored.
        onResize: (sizes) => {
          const top = sizes?.[0] / zoomOf();
          if (Number.isFinite(top) && top !== splitTop) setLayout({ splitTop: top });
        },
        onClose: (_e, cx) => { setLayout({ split: null }); cx.notify(); } }))
      : frame(tab);
    // Once for both sections, and only with a tab that shows a repo.
    const bar = shown.some((id) => id !== "notes") ? this.worktreeBar.render(cx) : this.worktreeBar.close(cx);
    const hints = herdsidianSettings().keyHints;
    // The snap's hint: armed by a drag and past the limit, so the squashed frame reads as a preview (Decision 8).
    const hint = this.snapArmed && snapState(layout(), snapEnv()).over;
    return v_flex().id("herdsidian").size_full().min_h(0).bg(k.glass).text_color(t.foreground).text_size(13)
      .when(on || hint, (el) => el.relative())
      .on_window_mouse_up("left", (e, cx) => this.released(e, cx))
      .on_window_mouse_move((e, cx) => this.windowMoved(e, cx))
      .child(h_flex().h(52).flex_none().relative().overflow_hidden().pl(headerInset({ on, ...window(), lights: layout()?.traffic_lights, zoom: zoomOf() }))
        .pr(8).gap(8).items_center()
        // The block's left edge is the window width minus Notes' own width, so the grid lines up with the toolbar's.
        .child(headerDots(k, "herdsidian", blockX()))
        .child(tabControl(t, k, { tab, count: changeCount(shared("herdsidian.changes")), activity: this.worktrees.activity() > 0, tips: tabTips(keys(), shared("layout"), hints),
          onSelect: (id, cx) => { this.host.selectTab(id); cx.notify(); },
          // The pill's old slot may be a tab hidden since: then it sits on the drawn tab.
          order, pillTab: order.includes(step.pillTab) ? step.pillTab : tab, width: step.state.width, slide: step.slide, drag: this.tabDrag, on: this.tabOn })
          // The layout block drags the window (window_drag): only the free part of the header does.
          .on_mouse_down("left", stopPress).when(on, (el) => el.max_w(420)))
        // In full width the free strip after the tabs is where the window is dragged from.
        .when(on, (el) => el.child(div().id("notes-header-drag").flex_1().h_full()))
        .when(can, (el) => el.child(this.fullButton(t, k, on, hints)))
        .child(iconButton("notes-collapse", t, "panel-right", "Collapse to rail", () => this.collapse()).on_mouse_down("left", stopPress)))
      .when(Boolean(bar), (el) => el.child(bar.on_mouse_down("left", stopPress)))
      .child(body.on_mouse_down("left", stopPress))
      .when(hint, (el) => el.child(h_flex().id("notes-snap-hint").absolute().left(0).top(0).bottom(0).gap(8).items_center()
        .child(div().w(2).h_full().bg(t.accent))
        .child(div().px(8).py(4).rounded(RADIUS.card).bg(t.raised).text_size(12).text_color(t.foreground).child("Release for full width"))))
      .when(on, (el) => el.child(div().id("notes-full-edge").absolute().left(0).top(52).bottom(0).w(6).cursor_col_resize()
        .on_mouse_down("left", (e, cx) => this.edgePressed(e, cx))))
      .when(on && Boolean(this.edgeDrag), (el) => el.child(div().id("notes-full-edge-line").absolute().left(this.edgeDrag.x).top(0).bottom(0).w(2)
        .bg(t.accent)));
  }

  // The full-width button: pressed look while on; the tooltip names ⇧⌘M unless key hints are off (the rule of tabTips).
  // The binding is in "layout:herdsidian": with no layout name shared, that is the layout looked in.
  fullButton(t, k, on, hints) {
    const label = on ? "Exit full width" : "Full width";
    const key = hints === "off" ? null : keyHint(keys(), "herdsidian.full", shared("layout") ?? "herdsidian");
    return iconButton("notes-full", t, "mods/herdsidian/full-width.svg", key ? `${label}  ${key}` : label, () => this.toggleFull())
      .when(on, (el) => el.bg(k.pill).text_color(t.foreground))
      .on_mouse_down("left", stopPress);
  }

  // The Files and Git tab objects are made in init (they need init's cx); the Changes one on the first render of that tab.
  tabBody(tab) {
    if (tab === "files") return (this.filesTab ??= new FilesTab(this.host));
    if (tab === "git") return this.gitTab;
    return (this.changesTab ??= new ChangesTab(this.host));
  }

  // Notes: its own sub-header under the tabs (back, title and path, copy, search, new, vault), then the tree or reader and the graph.
  notesTab(t, cx) {
    const title = this.note ? base(this.note) : this.vault?.split("/").pop() ?? "Notes";
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().pt(2).pr(8).pb(6).pl(8).gap(4).items_center()
        .when(Boolean(this.note), (el) => el.child(iconButton("notes-back", t, "chevron-left", "Back to the notes",
          (_e, cx) => this.leave((cx) => { this.close(); cx.notify(); }, cx))))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().font_semibold().child(title))
          .when(Boolean(this.note), (el) => el.child(div().truncate().text_size(10.5).text_color(t.muted).child(this.note))))
        .when(Boolean(this.note), (el) => el.child(iconButton("notes-copy-path", t, "mods/herdsidian/copy.svg", "Copy the full path", (_e, cx) => {
          cx.write_to_clipboard(`${this.vault}/${this.note}`);
          notify({ title: "Path copied", level: "success" });
        })))
        .when(!this.note, (el) => el
          .when(Boolean(this.vault), (el) => el.child(iconButton("notes-search", t, "search", "Find a note", (_e, cx) => this.toggleSearch(cx))))
          .child(iconButton("notes-new", t, "square-pen", "New note", (_e, cx) => this.newNote(cx)))
          .child(iconButton("notes-vault", t, "folder", "Choose the vault", (_e, cx) => this.chooseVault(cx)))))
      // The New note name prompt, above the tree (plan, Name prompt).
      .when(Boolean(this.actions.naming), (el) => el.child(this.actions.nameRow(t, tokens(t))))
      .when(Boolean(this.error), (el) => el.child(div().px(12).pb(6).text_size(11.5).text_color(t.blocked).child(this.error)))
      .when(Boolean(this.notice), (el) => el.child(div().px(12).pb(6).text_size(11.5).text_color(t.muted).child(this.notice)))
      .child(this.note ? this.reader(t, cx) : this.browser(t))
      // No vault: no graph section, only the choose-a-folder prompt above.
      .when(Boolean(this.vault), (el) => el.child(graphSection(t, this.graphModel(cx), this.on)))
      // Still remember the last agent per space while no vault is chosen (AC21).
      .when(!this.vault, (el) => { this.focus(cx); return el; });
  }
}

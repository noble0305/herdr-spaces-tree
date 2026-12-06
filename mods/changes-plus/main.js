// changes-plus: shipped `changes` diff panel + Stage/Unstage, Send diff to agent, Discard confirm,
// and same-repo multi-agent collision notice.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { agents, checking, spaces, panes, focused, exec, openOverlay, readTextFile, watchFolder, theme, settings, window, props, setShared, shared } from "herdr";
import { ChangesOverlay } from "./actions.js";

const REFRESH_KEY = "changes-plus.refresh";
const NOTES_KEY = "changes-plus.notes";
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25);
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue;
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) if (glyph.length === 1) columns++;
  return columns;
}

const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

function diffRows(lines) {
  let old = 0, next = 0, hunk = "";
  return lines.map((line, idx) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; hunk = line; return { idx, kind: "@", text: line, hunk }; }
    const kind = line[0];
    if (kind === "-") return { idx, kind, number: old++, text: untab(line.slice(1)) || " ", hunk };
    if (kind === "+") return { idx, kind, number: next++, text: untab(line.slice(1)) || " ", hunk };
    if (kind === " ") { old++; return { idx, kind, number: next++, text: untab(line.slice(1)) || " ", hunk }; }
    return { idx, kind: "", text: line, hunk };
  });
}

function lineLabel(startLine, endLine) {
  if (!startLine) return "Diff";
  return endLine && endLine !== startLine ? `L${startLine}–L${endLine}` : `L${startLine}`;
}

export default class ChangesPlus extends View {
  init(_props, cx) {
    if (props()?.menu) { this.overlay = new ChangesOverlay(props(), cx); return; }
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.message = ""; this.handle = cx.focus_handle();
    this.diffScroll = VirtualListScrollHandle.new();
    this.refreshSeen = shared(REFRESH_KEY) ?? 0;
    this.collisionDismissed = null;
    this.annoSelection = null;
    this.rangePicking = false;
    this.annoText = "";
    this.annoTyping = false;
    this.notesExpanded = true;
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.annoInput = InputState.new({ placeholder: "写下该行修改意见，Enter 保存批注 (Esc 取消)…" });
    this.annoInput.on("change", (_e, cx) => { this.annoText = this.annoInput.value(); cx.notify(); });
    this.annoInput.on("submit", (_e, cx) => this.saveAnnotation(cx));
    this.annoInput.on("focus", (_e, cx) => { this.annoTyping = true; cx.notify(); });
    this.annoInput.on("blur", (_e, cx) => { this.annoTyping = false; cx.notify(); });
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const req = shared(REFRESH_KEY);
    if (req && req !== this.refreshSeen) {
      this.refreshSeen = req;
      setShared(REFRESH_KEY, null);
      this.refresh(cx, true);
      return;
    }
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) { return this.context === context && key() === context.key; }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = []; this.open = null;
      this.setLines([]); this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.loading = false;
    }
    const context = this.context, now = Date.now();
    if (!cwd) { context.catchUp = false; context.dirtyAt = 0; context.pollAt = now + 10000; return; }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.setLines([]); this.open = null; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started; context.pollAt = pollAt; context.watchAt = watchAt;
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const staged = xy[0] !== " " && xy[0] !== "?";
          const unstaged = xy[1] !== " ";
          files.push({ path, status: s, fresh, staged, unstaged, ...(stats[path] ?? { add: 0, del: 0 }) });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        if (!this.open && !this.closed && files.length) this.open = files[0].path;
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open === path) {
      this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
      if (this.pendingScrollIdx != null) {
        const targetIdx = Math.max(0, Math.min(this.rows.length - 1, this.pendingScrollIdx));
        this.pendingScrollIdx = null;
        this.diffScroll.scroll_to_item(targetIdx, "center");
      }
    }
  }

  repoKey() {
    return this.root ? `${this.on || "local"}::${this.root}` : "";
  }

  repoNotes() {
    const rk = this.repoKey();
    if (!rk) return [];
    const list = shared(NOTES_KEY)?.[rk];
    return Array.isArray(list) ? list : [];
  }

  setRepoNotes(nextList) {
    const rk = this.repoKey();
    if (!rk) return;
    const all = { ...(shared(NOTES_KEY) ?? {}) };
    if (nextList.length) all[rk] = nextList;
    else delete all[rk];
    setShared(NOTES_KEY, all);
  }

  selectDiffRow(rowIdx, cx) {
    const row = this.rows[rowIdx];
    if (!row || !this.open || row.kind === "@" || row.kind === "" || row.number === undefined) return;
    if (this.rangePicking && this.annoSelection && this.annoSelection.path === this.open) {
      const a = this.annoSelection.anchorIdx ?? this.annoSelection.startIdx;
      this.annoSelection = {
        ...this.annoSelection,
        startIdx: Math.min(a, rowIdx),
        endIdx: Math.max(a, rowIdx),
      };
      this.rangePicking = false;
      this.annoInput.focus();
      cx.notify();
      return;
    }
    const existing = this.repoNotes().find(n => n.path === this.open && rowIdx >= n.startIdx && rowIdx <= n.endIdx);
    if (existing) {
      this.annoSelection = { id: existing.id, path: this.open, startIdx: existing.startIdx, endIdx: existing.endIdx, anchorIdx: existing.startIdx };
      this.annoText = existing.comment;
      this.annoInput.set_value(existing.comment);
    } else {
      this.annoSelection = { id: null, path: this.open, startIdx: rowIdx, endIdx: rowIdx, anchorIdx: rowIdx };
      this.annoText = "";
      this.annoInput.set_value("");
    }
    this.rangePicking = false;
    this.annoInput.focus();
    cx.notify();
  }

  selectionSummary(sel) {
    if (!sel) return { startLine: 0, endLine: 0, snippet: "" };
    const slice = this.rows.slice(sel.startIdx, sel.endIdx + 1).filter(r => r.kind !== "@" && r.kind !== "");
    const nums = slice.map(r => r.number).filter(n => typeof n === "number");
    const startLine = nums.length ? Math.min(...nums) : 0;
    const endLine = nums.length ? Math.max(...nums) : startLine;
    const snippet = slice.slice(0, 12).map(r => `${r.kind || " "}${r.text}`).join("\n");
    return { startLine, endLine, snippet };
  }

  saveAnnotation(cx) {
    const sel = this.annoSelection;
    const text = (this.annoText ?? this.annoInput.value() ?? "").trim();
    if (!sel || !text || !this.root) return;
    const { startLine, endLine, snippet } = this.selectionSummary(sel);
    const list = [...this.repoNotes()];
    const note = {
      id: sel.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      path: sel.path,
      startIdx: sel.startIdx,
      endIdx: sel.endIdx,
      startLine,
      endLine,
      snippet,
      comment: text,
      createdAt: Date.now(),
    };
    const idx = sel.id ? list.findIndex(n => n.id === sel.id) : -1;
    if (idx >= 0) list[idx] = note;
    else list.push(note);
    this.setRepoNotes(list);
    this.annoSelection = null;
    this.rangePicking = false;
    this.annoText = "";
    this.annoInput.set_value("");
    this.notesExpanded = true;
    cx.notify();
  }

  deleteAnnotation(id, cx) {
    this.setRepoNotes(this.repoNotes().filter(n => n.id !== id));
    if (this.annoSelection?.id === id) {
      this.annoSelection = null;
      this.rangePicking = false;
      this.annoText = "";
      this.annoInput.set_value("");
    }
    cx.notify();
  }

  jumpToNote(note, cx) {
    if (!note) return;
    if (this.open !== note.path) {
      this.open = note.path;
      this.closed = false;
      this.pendingScrollIdx = note.startIdx;
      const context = this.context;
      cx.spawn(async cx => {
        try { await this.load(note.path, context); }
        catch {}
        cx.notify();
      });
    } else {
      this.diffScroll.scroll_to_item(note.startIdx, "center");
    }
    this.annoSelection = { id: note.id, path: note.path, startIdx: note.startIdx, endIdx: note.endIdx, anchorIdx: note.startIdx };
    this.annoText = note.comment;
    this.annoInput.set_value(note.comment);
    this.notesExpanded = true;
    cx.notify();
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.annoSelection = null; this.rangePicking = false;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (this.current(context) && this.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  toggleStage(f, cx) {
    if (!this.root || this.busy) return;
    this.busy = true; this.note = null;
    const root = this.root, on = this.on, args = f.staged
      ? (this.hasHead ? ["restore", "--staged", "--", f.path] : ["reset", "HEAD", "--", f.path])
      : ["add", "--", f.path];
    cx.spawn(async cx => {
      try {
        const r = await exec("git", args, { cwd: root, on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      } catch (e) { this.note = `Stage failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
  }

  openMenu(f) {
    openOverlay({
      mod: "changes-plus",
      kind: "popup",
      width: 224,
      height: 196,
      props: { menu: true, mode: "menu", file: { ...f, root: this.root, on: this.on, hasHead: this.hasHead } },
    });
  }

  openSend(f, notes = null) {
    const file = f ?? (this.files[0] ?? (this.root ? { path: this.repoNotes()[0]?.path ?? "", fresh: false, root: this.root, on: this.on, hasHead: this.hasHead } : null));
    if (!file) return;
    openOverlay({
      mod: "changes-plus",
      kind: "dialog",
      width: 472,
      height: notes?.length ? 470 : 430,
      props: { menu: true, mode: "send", file: { ...file, root: this.root, on: this.on, hasHead: this.hasHead }, notes: notes ?? this.repoNotes(), repoKey: this.repoKey() },
    });
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    const hasStaged = this.files.some(f => f.staged);
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        const cmds = hasStaged ? [["commit", "-m", message]] : [["add", "-A"], ["commit", "-m", message]];
        for (const args of cmds) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  sameRepoAgents() {
    if (!this.root || this.on) return 0;
    const pMap = new Map(panes().map(p => [p.pane, p]));
    let n = 0;
    for (const a of agents()) {
      const cwd = pMap.get(a.pane)?.cwd;
      if (cwd && (cwd === this.root || cwd.startsWith(this.root + "/"))) n++;
    }
    return n;
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ idx, kind, number, text }, t, size, sel, annotatedIndices) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    const inSel = Boolean(sel && idx >= sel.startIdx && idx <= sel.endIdx);
    const hasNote = annotatedIndices.has(idx);
    const clickable = number !== undefined && kind !== "";
    return h_flex().w_full().h(height).flex_none().gap(8).when(clickable, el => el.cursor_pointer())
      .when(inSel, el => el.bg(t.accent + "24").border_l(2).border_color(t.accent))
      .when(!inSel && hasNote, el => el.bg(t.blocked + "14").border_l(2).border_color(t.blocked))
      .when(!inSel && !hasNote && kind === "+", (e) => e.bg(t.ansi2 + "18"))
      .when(!inSel && !hasNote && kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .hover(s => clickable ? s.bg(inSel ? t.accent + "30" : t.hover) : s)
      .child(h_flex().w(this.gutter(size) + 8).flex_none().items_center().justify_end().gap(3)
        .when(hasNote || inSel, el => el.child(div().size(5).rounded_full().flex_none().bg(inSel ? t.accent : t.blocked)))
        .child(div().text_right().text_color(inSel ? t.accent : hasNote ? t.blocked : t.dim).child(number === undefined ? "" : String(number))))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  renderComposer(t, cx) {
    const sel = this.annoSelection;
    if (!sel || sel.path !== this.open) return null;
    const { startLine, endLine, snippet } = this.selectionSummary(sel);
    const firstLine = snippet.split("\n")[0]?.trim() || "";
    const hasText = Boolean((this.annoText ?? "").trim());
    return v_flex().id("cp-anno-composer").flex_none().mx(8).my(6).p(8).gap(6).rounded(8).border_1()
      .border_color(t.accent + "88").bg(t.raised)
      .child(h_flex().items_center().gap(6).text_size(11)
        .child(div().px(6).py(1).rounded(4).bg(t.accent + "24").text_color(t.accent).font_semibold().child(lineLabel(startLine, endLine)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(firstLine))
        .child(h_flex().id("cp-anno-range").h(20).px(6).items_center().rounded(4).cursor_pointer()
          .bg(this.rangePicking ? t.accent + "28" : t.background).border_1().border_color(this.rangePicking ? t.accent : t.border)
          .text_size(10).text_color(this.rangePicking ? t.accent : t.muted)
          .tooltip(this.rangePicking ? "请点击 Diff 中的结束行" : "点击后再选另一行作为区间终点")
          .on_click((_e, cx) => { this.rangePicking = !this.rangePicking; cx.notify(); })
          .child(this.rangePicking ? "点选结束行…" : "选区间"))
        .when(Boolean(sel.id), el => el.child(div().id("cp-anno-del").h(20).px(6).flex().items_center().rounded(4).cursor_pointer()
          .text_size(10).text_color(t.ansi1).hover(s => s.bg(t.ansi1 + "20"))
          .on_click((_e, cx) => this.deleteAnnotation(sel.id, cx)).child("删除")))
        .child(div().id("cp-anno-close").px(4).text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.annoSelection = null; this.rangePicking = false; cx.notify(); }).child("×")))
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border_1()
          .border_color(this.annoTyping ? t.accent : t.input).bg(t.background).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.annoInput).h_full().text_size(11.5).text_color(t.foreground)))
        .child(div().id("cp-anno-save").h(28).px(10).flex().items_center().rounded(6)
          .bg(hasText ? t.solid : t.background).border_1().border_color(hasText ? t.solid : t.border)
          .text_size(11.5).font_medium().text_color(hasText ? t.solid_foreground : t.dim)
          .when(hasText, el => el.cursor_pointer())
          .on_click((_e, cx) => this.saveAnnotation(cx)).child(sel.id ? "更新" : "添加")));
  }

  renderNotesTray(t, repoNotes, openFile, cx) {
    if (!repoNotes.length) return null;
    return v_flex().id("cp-notes-tray").flex_none().border_t(1).border_color(t.border).bg(t.chrome + "66")
      .child(h_flex().h(28).px(10).gap(6).items_center()
        .child(h_flex().id("cp-notes-toggle").flex_1().min_w(0).gap(6).items_center().cursor_pointer()
          .on_click((_e, cx) => { this.notesExpanded = !this.notesExpanded; cx.notify(); })
          .child(svg(`mods/workspace-chrome/${this.notesExpanded ? "chevron-down" : "chevron-right"}.svg`).size(12).text_color(t.dim))
          .child(div().size(6).rounded_full().flex_none().bg(t.blocked))
          .child(div().text_size(11.5).font_medium().text_color(t.foreground).child(`行内批注 (${repoNotes.length})`)))
        .child(div().id("cp-notes-clear").px(6).py(2).rounded(4).text_size(10.5).text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.ansi1))
          .on_click((_e, cx) => { this.setRepoNotes([]); cx.notify(); }).child("清空"))
        .child(h_flex().id("cp-notes-send").h(22).px(8).gap(4).items_center().rounded(5)
          .bg(t.solid).text_size(11).font_medium().text_color(t.solid_foreground).cursor_pointer()
          .hover(s => s.opacity(0.9))
          .on_click(() => this.openSend(openFile, repoNotes))
          .child(`发送 ${repoNotes.length} 条 → Agent`)))
      .when(this.notesExpanded, el => el.child(v_flex().max_h(112).px(8).pb(6).gap(3).overflow_y_scrollbar()
        .children(repoNotes.map((n) => h_flex().id(`cp-note-${n.id}`).h(24).px(7).gap(6).items_center().rounded(5).cursor_pointer()
          .bg(t.background).border_1().border_color(n.path === this.open && this.annoSelection?.id === n.id ? t.accent : t.border)
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.jumpToNote(n, cx))
          .child(div().px(4).rounded(3).bg(t.blocked + "22").text_size(10).text_color(t.blocked).font_medium().child(`${n.path.split("/").pop()}:${lineLabel(n.startLine, n.endLine)}`))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(n.comment))
          .child(div().id(`cp-note-del-${n.id}`).px(4).text_size(11).text_color(t.dim).hover(s => s.text_color(t.ansi1))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); this.deleteAnnotation(n.id, cx); }).child("×"))))));
  }

  render(cx) {
    if (this.overlay) return this.overlay.render(cx);
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size, add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const stagedCount = this.files.filter(f => f.staged).length;
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    const bare = props()?.bare === true;
    const openFile = this.files.find(f => f.path === this.open);
    const repoAgents = this.sameRepoAgents();
    const showCollision = repoAgents >= 2 && this.collisionDismissed !== this.root;
    const repoNotes = this.repoNotes();
    const annotatedIndices = new Set();
    for (const n of repoNotes) {
      if (n.path === this.open) {
        for (let i = n.startIdx; i <= n.endIdx; i++) annotatedIndices.add(i);
      }
    }
    const sel = this.annoSelection?.path === this.open ? this.annoSelection : null;

    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.annoTyping) { this.annoSelection = null; this.rangePicking = false; this.annoTyping = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
        else if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Changes"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} files`))
        .child(div().flex_1())
        .when(Boolean(openFile || repoNotes.length), el => el.child(h_flex().id("cp-send-open").h(22).px(7).gap(4).items_center().rounded(5)
          .bg(repoNotes.length ? t.accent + "22" : t.raised).border_1().border_color(repoNotes.length ? t.accent + "66" : t.border)
          .text_size(10.5).text_color(repoNotes.length ? t.accent : t.muted).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(repoNotes.length ? `发送 ${repoNotes.length} 条批注 + Diff 给 Agent` : "将当前文件 Diff 发给 Agent 审查/修复 (点击代码行可写行内批注)")
          .on_click(() => this.openSend(openFile, repoNotes))
          .child(svg("mods/workspace-chrome/panel-right.svg").size(11))
          .child(repoNotes.length ? `Send (${repoNotes.length})` : "Send")))
        .child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      .when(showCollision, el => el.child(h_flex().mx(8).mb(4).px(8).py(5).gap(6).flex_none().items_center().rounded(6)
        .bg(t.blocked + "1a").border_1().border_color(t.blocked + "44")
        .child(div().size(6).rounded_full().flex_none().bg(t.blocked))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.blocked).cursor_pointer()
          .tooltip("点击拆分新 Git Worktree 避免多 Agent 同目录撞车")
          .on_click(() => {
            const sp = spaces().find(s => s.active);
            openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: sp?.id, folder: this.root, action: "new" } });
          })
          .child(`${repoAgents} agents in same folder · Split worktree?`))
        .child(div().id("cp-col-dismiss").px(4).text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.collisionDismissed = this.root; cx.notify(); }).child("×"))))
      .child(div().flex_1().min_h(44).max_h(this.files.length * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(this.files.map((f) => {
          const parts = f.path.split("/"), name = parts.pop();
          const fileNoteCount = repoNotes.filter(n => n.path === f.path).length;
          return h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(7).items_center().rounded(7).cursor_pointer()
            .when(this.open === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.pick(f.path, cx))
            .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(f); })
            .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
            .when(f.staged, el => el.child(div().px(4).rounded(3).bg(t.ansi2 + "24").text_size(9.5).font_semibold().text_color(t.ansi2).child("S")))
            .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(240).min_w(0).truncate().child(name)))
            .when(fileNoteCount > 0, el => el.child(div().px(5).rounded_full().bg(t.blocked + "24").text_size(10).font_semibold().text_color(t.blocked).child(String(fileNoteCount))))
            .child(div().id(`cp-stg-${f.path}`).px(4).rounded(4).text_size(11).text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground))
              .tooltip(f.staged ? "Unstage file" : "Stage file")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); this.toggleStage(f, cx); })
              .child(f.staged ? "−" : "+"))
            .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
            .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
        })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 28)).h_full()
            .child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
              (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size, sel, annotatedIndices)))
              .track_scroll(this.diffScroll)
              .on_item_click((idxKey, cx) => this.selectDiffRow(Number(idxKey), cx))
              .size_full())))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes"))))
      .when(Boolean(this.annoSelection && this.annoSelection.path === this.open), (e) => e.child(this.renderComposer(t, cx)))
      .when(repoNotes.length > 0, (e) => e.child(this.renderNotesTray(t, repoNotes, openFile, cx)))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(12).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : stagedCount ? `Commit (${stagedCount})` : "Commit")));
  }
}

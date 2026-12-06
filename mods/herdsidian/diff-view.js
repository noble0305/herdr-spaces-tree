// The diff view of the Changes and Git tabs: header, file tabs, note and the virtual list of rows. Plans:
// .spec/herdsidian-changes-v2-plan.md and .spec/herdsidian-git-tab-plan.md.
// diffView is a function of a plain model `m` plus callbacks `on`; changes-view.js and git-view.js own the state, and
// paneParts builds the part of `m` and `on` that comes from their DiffPane.
// A row made inside the list renderer has no id, no handler, no hover and no tooltip (the host throws): the handlers sit outside it.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar } from "gpui-base";
import { settings, window as appWindow } from "herdr";
import { RADIUS, CLEAR, textSelectTokens, tokens } from "./tokens.js";
import { iconButton } from "./icon-button.js";
import { ROW_H, CODE_SIZE, MAX_LINES, SIGN_W, cellCols, gutter, splitPath, numWidth } from "./diff.js";
import { diffMenu } from "./text-menu.js";
import { EDGE_PX, STEP_MS, STRIP_PX, colAt, lineCell, rowPart, selectedLines, selectionMenu, selectionText, touched } from "./diff-select.js";

const MINUS = "−";
const HATCH = "mods/herdsidian/diff-hatch.svg";
const ARROW_UP = "mods/herdsidian/arrow-up.svg";
const ARROW_DOWN = "mods/herdsidian/arrow-down.svg";
const MONO = "Menlo";
const SIGNS = { context: " ", add: "+", del: MINUS };

// A header button that cannot act: muted, no hover, no click.
const idleButton = (id, t, icon, tip) =>
  div().id(id).size(28).flex_none().flex().items_center().justify_center().text_color(t.muted).tooltip(tip)
    .child(svg(icon).size(14));

// A Changes action of the header (22 px): enabled it runs; disabled (`reason`) it is muted, has no hover and shows the reason.
const actionButton = (t, a) => {
  const base = div().id(`diff-act-${a.action}`).size(22).flex_none().flex().items_center().justify_center().rounded(RADIUS.control).text_color(t.muted)
    .tooltip(a.reason ?? a.tip).child(svg(a.icon).size(14));
  return a.reason ? base : base.hover((s) => s.bg(tokens(t).pill).text_color(t.foreground)).cursor_pointer().on_click((_e, cx) => a.run(cx));
};

const modeButton = (t, m, on, mode, label) =>
  div().id(`diff-mode-${mode}`).px(7).h(20).flex().items_center().rounded(RADIUS.control).text_size(11.5).cursor_pointer()
    .text_color(m.mode === mode ? t.foreground : t.muted).when(m.mode === mode, (el) => el.bg(t.raised))
    .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => on.toggle(mode, cx)).child(label);

function header(t, k, m, on) {
  const { dir, name } = splitPath(m.file.path);
  return h_flex().id("diff-header").flex_none().pt(2).pr(8).pb(6).pl(8).gap(4).items_center()
    .when(!m.hideBack, (el) => el.child(iconButton("diff-back", t, "chevron-left", m.backTip ?? "Back to the changes", (_e, cx) => on.back(cx))))
    .child(v_flex().id("diff-path").flex_1().min_w(0)
      .child(div().truncate().font_semibold().child(name))
      .child(div().truncate().text_size(10.5).text_color(t.muted).child(`${dir}${name}`)))
    .child(h_flex().flex_none().p(1).gap(1).items_center().rounded(RADIUS.control).bg(k.pill)
      .child(modeButton(t, m, on, "unified", "Unified"))
      .child(modeButton(t, m, on, "split", "Split")))
    .children((m.actions ?? []).map((a) => actionButton(t, a)))
    .child(m.prev ? iconButton("diff-prev", t, ARROW_UP, "Previous file", (_e, cx) => on.prev(cx)) : idleButton("diff-prev", t, ARROW_UP, "Previous file"))
    .child(m.next ? iconButton("diff-next", t, ARROW_DOWN, "Next file", (_e, cx) => on.next(cx)) : idleButton("diff-next", t, ARROW_DOWN, "Next file"))
    .when(!m.hideOpenFiles, (el) => el.child(iconButton("diff-open-files", t, "file-text", "Open in Files", (_e, cx) => on.openFiles(cx))));
}

// One tab per listed file; the open one has a 2 px accent line under it.
function tab(t, dk, file, open, on) {
  return v_flex().id(`diff-tab-${file.path}`).flex_none().cursor_pointer().tooltip(file.path)
    .on_click((_e, cx) => on.pick(file.path, cx))
    .child(h_flex().h(26).px(10).gap(6).items_center().text_size(12).text_color(open ? t.foreground : t.muted)
      .child(div().child(splitPath(file.path).name))
      .when(file.add > 0, (el) => el.child(div().text_size(11).text_color(dk.addText).child(`+${file.add}`)))
      .when(file.del > 0, (el) => el.child(div().text_size(11).text_color(dk.delText).child(`${MINUS}${file.del}`))))
    .child(div().h(2).w_full().when(open, (el) => el.bg(t.accent)));
}

function tabs(t, dk, m, on) {
  return h_flex().id("diff-tabs").flex_none().overflow_x_scroll()
    .when(Boolean(m.handles?.tabs), (el) => el.track_scroll(m.handles.tabs))
    .children(m.files.map((file, i) => tab(t, dk, file, i === m.index, on)));
}

const MARK_W = 4; // what a selected line with no characters shows
// What each ruler measures, 100 of them side by side (see rulers).
const RULERS = { char: "0", wide: "漢", emoji: "😀" };
const RULER_RUN = 100;
// The host has a few fixed tab stops and then draws a tab as nothing: it gets the spaces the wrap counts.
const TAB = " ".repeat(cellCols("\t"));

// The code of one side, clipped; a line too long for the cell already comes cut into rows (wrapRows).
// `part`: its selected characters as [start, end] and the colors for them ({ at, fill, text }), or null.
const codeCell = (dk, cell, part) => {
  const { text, word } = cell, [from, to] = part?.at ?? [0, 0];
  const tint = cell.kind === "add" ? dk.addWord : dk.delWord;
  const cuts = [...new Set([0, ...(word ?? []), from, to, text.length])].sort((a, b) => a - b);
  const pieces = cuts.slice(1).map((end, i) => {
    const start = cuts[i], piece = div().flex_none().whitespace_nowrap().child(text.slice(start, end).replaceAll("\t", TAB));
    if (start >= from && end <= to) return piece.h_full().flex().items_center().bg(part.fill).text_color(part.text);
    return word && start >= word[0] && end <= word[1] ? piece.bg(tint) : piece;
  });
  if (part && from === to) pieces.unshift(div().w(MARK_W).h_full().flex_none().bg(part.fill));
  return div().flex_1().min_w(0).h_full().overflow_hidden()
    .child(h_flex().h_full().flex_none().items_center().text_color(dk.text).children(pieces));
};

const numCell = (dk, nw, n) => div().w(nw).flex_none().px(4).text_right().text_color(dk.numText).child(n === null || n === undefined ? "" : String(n));

// A row that goes on from the line above (cont) shows no sign.
const signCell = (dk, kind, cont) => div().w(SIGN_W).flex_none().text_center()
  .text_color(kind === "add" ? dk.addText : kind === "del" ? dk.delText : dk.numText).child(cont ? "" : SIGNS[kind]);

const lineTint = (dk, kind) => (kind === "add" ? dk.addLine : kind === "del" ? dk.delLine : null);

// A muted line over the whole row: hunk titles use the tint, banners and notes do not.
const banner = (dk, text, tint) =>
  div().w_full().h(ROW_H).flex_none().px(8).flex().items_center().truncate().text_color(dk.numText).when(Boolean(tint), (el) => el.bg(tint)).child(text);

function unifiedRow(dk, nw, row, part) {
  if (row.type === "hunk") return banner(dk, row.title, dk.hunk);
  if (row.type === "note") return h_flex().w_full().h(ROW_H).flex_none().items_center().child(div().w(nw * 2 + SIGN_W).flex_none()).child(div().truncate().text_color(dk.numText).child(row.text));
  return h_flex().w_full().h(ROW_H).flex_none().items_center().when(Boolean(lineTint(dk, row.kind)), (el) => el.bg(lineTint(dk, row.kind)))
    .child(numCell(dk, nw, row.old)).child(numCell(dk, nw, row.new)).child(signCell(dk, row.kind, row.cont))
    .child(codeCell(dk, row, part));
}

// One side of a split row; a null cell is the filler of the side that has no line.
function splitSide(k, dk, nw, cell, part) {
  if (!cell) {
    return div().flex_1().min_w(0).h_full().relative().overflow_hidden()
      .child(svg(HATCH).w(2400).h(ROW_H).absolute().top(0).left(0).text_color(k.line));
  }
  if (cell.kind === "note") return h_flex().flex_1().min_w(0).h_full().items_center().child(div().w(nw + SIGN_W).flex_none()).child(div().truncate().text_color(dk.numText).child(cell.text));
  return h_flex().flex_1().min_w(0).h_full().items_center().when(Boolean(lineTint(dk, cell.kind)), (el) => el.bg(lineTint(dk, cell.kind)))
    .child(numCell(dk, nw, cell.no)).child(signCell(dk, cell.kind, cell.cont))
    .child(codeCell(dk, cell, part));
}

// `left` and `right`: the selected part of each side.
function splitRow(k, dk, nw, row, left, right) {
  if (row.type === "hunk") return banner(dk, row.title, dk.hunk);
  return h_flex().w_full().h(ROW_H).flex_none()
    .child(splitSide(k, dk, nw, row.left, left))
    .child(div().w(1).h_full().flex_none().bg(k.line))
    .child(splitSide(k, dk, nw, row.right, right));
}

const renamed = (file) => `Renamed from ${file.from}`;

// The rows the list shows: a rename note first, the model's rows, the cap note last. Only indexes are mapped, nothing is copied.
function listing(m) {
  const { rows, more } = m.body;
  const head = m.file.from ? [{ type: "banner", text: renamed(m.file) }] : [];
  const tail = more ? [{ type: "banner", text: `Showing the first ${MAX_LINES} of ${more} lines.` }] : [];
  return { head: head.length, count: head.length + rows.length + tail.length, at: (i) => (i < head.length ? head[i] : i < head.length + rows.length ? rows[i - head.length] : tail[i - head.length - rows.length]) };
}

// The side under the pointer; unified has one, the right.
function sideOf(mode, e) {
  const x = e?.local_position?.x, w = e?.bounds?.width;
  return mode === "split" && Number.isFinite(x) && Number.isFinite(w) && x < w / 2 ? "left" : "right";
}

// A right-click on a row: the index in m.body.rows (the rename banner comes first) and, in split, the side under the
// pointer. The banners have no menu.
function menuAt(m, on, key, e, cx) {
  const index = key - listing(m).head;
  if (!Number.isInteger(index) || index < 0 || index >= m.body.rows.length) return;
  on.menu(index, sideOf(m.mode, e), e, cx);
}

// Text that is laid out and not drawn: the host measures no text, but tells the size of an element, and the width of a
// character depends on the font.
const rulers = (on) => Object.entries(RULERS).map(([which, ch]) =>
  div().id(`diff-ruler-${which}`).absolute().top(0).left(0).opacity(0).flex_none().whitespace_nowrap()
    .on_size_change((size) => on.ruler(which, size)).child(ch.repeat(RULER_RUN)));

function code(t, k, dk, m, on) {
  const list = listing(m);
  const nw = numWidth(m.body.rows);
  const sel = m.range ? textSelectTokens(t) : null;
  // The selected part that list item `i` draws on `side`.
  const part = (i, side) => {
    const at = sel && side === m.range.side ? rowPart(m.body.rows, m.range, i - list.head) : null;
    return at && { at, ...sel };
  };
  const row = (r, i) => (r.type === "banner" ? banner(dk, r.text, null)
    : m.mode === "split" ? splitRow(k, dk, nw, r, part(i, "left"), part(i, "right")) : unifiedRow(dk, nw, r, part(i, "right")));
  const lines = v_virtual_list("diff-lines", list.count, ROW_H, (i) => String(i),
    (range) => Array.from({ length: Math.max(0, range.end - range.start) }, (_, i) => row(list.at(range.start + i), range.start + i)))
    .w_full().when(Number.isFinite(m.height), (el) => el.h(m.height)).when(!Number.isFinite(m.height), (el) => el.size_full())
    .when(Boolean(on.menu), (el) => el.on_item_secondary_click((key, e, cx) => menuAt(m, on, Number(key), e, cx)))
    .when(Boolean(m.handles?.lines), (el) => el.track_scroll(m.handles.lines));
  return div().id("diff-code").flex_1().min_h(0).relative().overflow_hidden().font_family(m.font ?? MONO).text_size(CODE_SIZE).text_color(dk.text)
    .when(Boolean(m.wellOn && dk.well), (el) => el.bg(dk.well))
    .on_size_change((size, cx) => on.size(size, cx))
    .when(Boolean(on.select), (el) => el.on_mouse_down("left", (e, cx) => on.select.press(e, cx))
      .on_window_mouse_move((e, cx) => on.select.move(e, cx))
      .on_window_mouse_up("left", () => on.select.release()).children(rulers(on)))
    .child(lines)
    .child(Scrollbar.vertical("diff-lines").viewport_from_layout().absolute().inset_0());
}

const notice = (t, text) => div().id("diff-notice").flex_1().min_h(0).p(12).text_size(12).text_color(t.muted).child(text);

// The header and tabs are the real ones; only the code area waits.
const loading = (t) => div().flex_1().min_h(0).p(12).text_size(12).text_color(t.muted).child("Loading diff…");

// Herdr's zoom (1 when unknown): sizes and event positions come in window px.
export const zoomOf = () => {
  const zoom = settings()?.zoom;
  return typeof zoom === "number" && zoom > 0 ? zoom : 1;
};

// The right-click handler of a shown diff for diffView's `on.menu`, or null while it loads or shows a notice (Changes
// and Git). `root`: the repo root, for the full path and Open in Files; `canOpen`: the Files tab can show the file.
// A row the selection touches has the selection's menu.
export function diffMenuOn(host, parts, open, loading, { root, canOpen }) {
  if (loading || !open.body.hunks) return null;
  const file = open.file, { body: { rows }, range } = parts.m, on = touched(rows, range);
  return (index, side, e, cx) => {
    const at = { path: file.path, full: root ? `${root}/${file.path}` : null, canOpen, absolute: Boolean(host.worktrees?.pinned()) };
    const inside = on && side === on.side && index >= on.from && index <= on.to;
    host.textMenu(e, cx, {
      ...(inside ? selectionMenu({ ...at, lines: selectedLines(rows, range), commit: open.commit?.hash ?? null })
        : diffMenu({ ...at, rows, hunks: open.body.hunks, index, side, from: file.from ?? null, status: file.status ?? null })),
      target: { surface: "diff", root, path: file.path },
    });
  };
}

// The pointer on the code area, for the selection of `pane`. The rows are the ones drawn last (pane.drawn), so a handler
// kept from an older render never reads another diff. `head` and `count`: the list items before the rows, and all of them.
// `lines`: the list's scroll handle, or undefined.
function selectOn(pane, mode, head, count, lines) {
  const { select } = pane;
  const point = (e) => ({ x: e.local_position.x / zoomOf(), y: e.local_position.y / zoomOf() });
  // The row at `y`: the rename banner is the first item of the list.
  const rowAt = (y) => Math.floor((y + (lines?.offset().y ?? 0)) / ROW_H) - head;
  // The position in `row` at `x`. The code of a side starts after its numbers and its sign; the right half of a split, after
  // the 1 px line.
  const posAt = (x, row, side, under) => {
    const { rows } = pane.drawn, half = mode === "split" && side === "right" ? (pane.code.width - 1) / 2 + 1 : 0;
    const cell = lineCell(rows[row], side);
    return { row, col: cell ? colAt(cell.text, x - half - gutter(rows, mode), pane.widths, under) : 0 };
  };
  // The end of a drag is always on screen: a pointer past an edge counts as on it.
  const dragPos = ({ x, y }) => {
    const row = rowAt(Math.min(Math.max(y, 0), (pane.code?.height ?? Infinity) - 1));
    return posAt(x, Math.min(Math.max(row, 0), pane.drawn.rows.length - 1), select.anchor.side);
  };
  // The next item to show while a drag is at an edge, or null. The slack is for a position a hair off a row.
  const next = () => {
    const top = lines.offset().y / ROW_H, view = lines.viewport_size().height / ROW_H;
    const item = pane.edge.y < EDGE_PX ? Math.ceil(top - 0.01) - 1 : pane.edge.y > pane.code.height - EDGE_PX ? Math.floor(top + view + 0.01) : -1;
    return item >= 0 && item < count ? item : null;
  };
  // One row each STEP_MS while the drag is held at an edge, the pointer still or not. One task per pane.
  const scroll = (cx) => {
    if (pane.scrolling || !lines || !select.dragging || !Number.isFinite(pane.code?.height) || next() === null) return;
    pane.scrolling = true;
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          await cx.sleep(STEP_MS);
          if (!select.dragging || !pane.drawn) return;
          // The step before is on screen by now: the selection follows it.
          const moved = select.reach(dragPos(pane.edge)), item = next();
          if (item !== null) lines.scroll_to_item(item);
          // The host scrolls in the next frame, so a step always asks for one.
          if (moved || item !== null) cx.notify();
          if (item === null) return;
        }
      } finally {
        pane.scrolling = false;
      }
    });
  };
  return {
    press: (e, cx) => {
      if (!e?.local_position || !pane.drawn || !pane.code) return;
      const { x, y } = point(e), row = rowAt(y), side = sideOf(mode, e), clicks = e.click_count ?? 1;
      // Not on the scrollbar, the banners or the empty area under the lines.
      if (x > e.bounds?.width / zoomOf() - STRIP_PX || row < 0 || row >= pane.drawn.rows.length) return;
      const shift = Boolean(e.modifiers?.shift), pos = posAt(x, row, side, clicks > 1 && !shift);
      if (select.press({ x, y, pos, side, clicks, shift, rows: pane.drawn.rows })) cx.notify();
    },
    move: (e, cx) => {
      if (!select.held || !pane.drawn) return;
      if (e.pressed_button !== "left") { select.release(); return; }
      pane.edge = point(e);
      if (select.move({ ...pane.edge, pos: dragPos(pane.edge) })) cx.notify();
      scroll(cx);
    },
    release: () => select.release(),
  };
}

// Another file opens at its top: the list keeps one handle for every file.
export const toTop = (lines) => { if (lines?.offset().y > 0) lines.scroll_to_item(0); };

// The keys of the selection, before the diff's own: Escape drops it, the copy key copies it. -> whether it took the key.
export function selectKey(pane, e, cx) {
  const range = pane.select.range();
  if (!pane.drawn || !touched(pane.drawn.rows, range)) return false;
  if (e.keystroke === "escape") pane.select.clear();
  else {
    const text = e.keystroke === (appWindow()?.platform === "macos" ? "cmd-c" : "ctrl-c") ? selectionText(selectedLines(pane.drawn.rows, range)) : null;
    if (text === null) return false;
    cx.write_to_clipboard(text);
  }
  cx.stop_propagation();
  cx.notify();
  return true;
}

// The part of diffView's `m` and `on` that comes from a tab's DiffPane: the mode, the body (loading, rows or a notice),
// the sizes, the font, and the toggle and size callbacks. `open` is the diff named in the header, with
// `reading` while another file is read. `lines`: the scroll handle of the rows.
export function paneParts(t, pane, open, reading, lines) {
  const { mode, note } = pane.mode();
  if (reading || !open.body.hunks) pane.drop();
  const body = reading ? { loading: true } : open.body.hunks ? { rows: pane.rowsOf(open, mode), more: open.body.more } : open.body;
  const font = settings()?.font_family, head = open.file.from ? 1 : 0, range = body.rows ? pane.select.range() : null;
  return {
    m: { mode, note, body, range: touched(body.rows, range) ? range : null, height: pane.code?.height ?? null, wellOn: t.background === CLEAR,
      font: typeof font === "string" && font ? font : undefined },
    on: {
      ...(body.rows ? { select: selectOn(pane, mode, head, head + body.rows.length + (body.more ? 1 : 0), lines) } : {}),
      // A width moves the next press only: nothing is drawn from it.
      ruler: (which, { width }) => pane.measured(which, width, RULER_RUN * zoomOf()),
      toggle: (mode, cx) => { pane.toggle(mode); cx.notify(); },
      size: ({ width, height }, cx) => {
        const zoom = zoomOf();
        if (pane.sized({ width: width / zoom, height: height / zoom })) cx.notify();
      },
    },
  };
}

// -> Element. `m`: { file, files, index, prev, next, mode, note, body, height, wellOn, handles, font?, hideOpenFiles?, backTip? }
//   file/files: list rows { path, from, status, add, del } · prev/next: a path or null · mode: "unified" | "split" as shown
//   note: show the narrow-sidebar note
//   hideOpenFiles: true leaves out the "Open in Files" button (then openFiles is not needed) · backTip: the tooltip of the
//   back button (default "Back to the changes")
//   actions (optional): [{ action, icon, tip, reason, run(cx) }] drawn as diff-act-<action> before the arrows; `reason` set = disabled
//   between (optional): an element drawn under the header (the Changes card)
//   hideBack / hideTabs (optional): true leaves out the back button / the file tabs (the Changes tab in two columns)
//   noteText (optional): the text of the narrow note (default "Split needs a sidebar of 520 px or more: shown unified.")
//   body: { rows, more } (rows from unifiedRows or splitRows; `more` is the real line count when capped) or { notice } or { loading: true }
//   range (optional): the selection, { from: { row, col }, to: { row, col }, side } (rows of body.rows)
//   height: the code area's height in css px, or null · handles: { focus, tabs, lines } made in init, or undefined
// `on`, each with the gpui `cx` last: back(cx) · openFiles(cx) · prev(cx) · next(cx) · pick(path, cx) · toggle(mode, cx)
//   key(event, cx) · press(event, cx) · size({ width, height }, cx) (raw window px; the caller divides by the zoom)
//   select (optional): { press(event, cx), move(event, cx), release() }, the pointer on the code area; with it,
//   ruler(which, size): the size of a run of 100 characters of kind "char", "wide" or "emoji"
//   menu(index, side, event, cx) (optional): a right-click on row `index` of m.body.rows, `side` "left" or "right"
export function diffView(t, dk, m, on) {
  const k = tokens(t);
  return v_flex().id("diff-view").flex_1().min_h(0)
    .when(Boolean(m.handles?.focus), (el) => el.track_focus(m.handles.focus))
    .on_key_down((e, cx) => on.key(e, cx))
    .on_mouse_down("left", (e, cx) => on.press(e, cx))
    .child(header(t, k, m, on))
    .when(Boolean(m.between), (el) => el.child(m.between))
    .when(!m.hideTabs, (el) => el.child(tabs(t, dk, m, on)))
    .when(Boolean(m.note), (el) => el.child(div().id("diff-note").flex_none().px(10).pb(4).text_size(11).text_color(t.muted).child(m.noteText ?? "Split needs a sidebar of 520 px or more: shown unified.")))
    .when(Boolean(m.body.notice && m.file.from), (el) => el.child(banner(dk, renamed(m.file), null)))
    .child(m.body.loading ? loading(t) : m.body.notice ? notice(t, m.body.notice) : code(t, k, dk, m, on));
}

// The selection of diff text with the mouse, by character: the drag, what it covers, and what Copy and Send write.
// Pure (no herdr, gpui-kit or gpui-base import), so Node tests import it. diff-view.js feeds it pointer events; DiffPane keeps
// it. A position is { row, col }: an index in the cut rows the view draws, and a UTF-16 index in the text that row draws.
// Spec: .spec/herdsidian-diff-selection-specification.md.
import { cellCols } from "./diff.js";
import { SIGN, fenceOf, pathRef, sendBlock, textMenuItems } from "./text-menu.js";
import { shortHash } from "./git-model.js";

export const DRAG_PX = 4; // a press that moves less selects nothing
export const EDGE_PX = 20; // a drag this near the top or bottom edge scrolls the list
export const STRIP_PX = 12; // the scrollbar, at the right
export const STEP_MS = 50; // one row of edge scrolling

const same = (a, b) => a.row === b.row && a.col === b.col;

// The code line a row draws on `side`, or null: a title, a note or a filler.
export function lineCell(row, side) {
  const cell = row?.type === "line" ? row : row?.type === "pair" ? row[side] : null;
  return cell && cell.kind !== "note" ? cell : null;
}

// What the eye takes as one character: with its marks, variation selector and skin tone, the ones a zero-width joiner ties,
// and the two letters of a flag.
const CLUSTER = /(?:[\u{1f1e6}-\u{1f1ff}]{2}|[^])(?:[\p{M}\u{fe00}-\u{fe0f}\u{1f3fb}-\u{1f3ff}]|\u200d[^])*/gu;
const clusters = (text) => text.match(CLUSTER) ?? [];

// Text symbols the wrap counts as wide, to be safe, and a monospace font draws as one character.
const SYMBOL = /^[\u2600-\u27bf]/;
const EMOJI = /^(?:\p{Emoji_Presentation}|[\u{1f000}-\u{1faff}])|\ufe0f/u;
function widthOf(cluster, widths) {
  if (cluster === "\t") return cellCols("\t") * widths.char;
  if (EMOJI.test(cluster)) return widths.emoji;
  return cellCols(String.fromCodePoint(cluster.codePointAt(0))) === 2 && !SYMBOL.test(cluster) ? widths.wide : widths.char;
}

// The col at `x` px from the start of the code: the nearest boundary, or with `under` the start of the character there.
// `widths`: { char, wide, emoji } in px; a tab is as wide as the spaces drawn for it.
export function colAt(text, x, widths, under = false) {
  let left = 0, col = 0;
  for (const cluster of clusters(text)) {
    const width = widthOf(cluster, widths);
    // The slack is for a sum of widths a hair off a boundary.
    if (x < left + (under ? width - 0.01 : width / 2)) return col;
    left += width; col += cluster.length;
  }
  return col;
}

const kindOf = (cluster) => (/^[\p{L}\p{N}_]/u.test(cluster) ? "word" : /^\s/u.test(cluster) ? "space" : null);

// The word at a col: a run of letters, digits and _, a run of white space, or one other character.
export function wordAt(text, col) {
  const chars = [];
  let i = 0;
  for (const cluster of clusters(text)) { chars.push({ from: i, to: i + cluster.length, kind: kindOf(cluster) }); i += cluster.length; }
  if (!chars.length) return { from: 0, to: 0 };
  let first = chars.findIndex((c) => col < c.to);
  if (first < 0) first = chars.length - 1;
  const { kind } = chars[first];
  let last = first;
  if (kind) {
    while (chars[first - 1]?.kind === kind) first--;
    while (chars[last + 1]?.kind === kind) last++;
  }
  return { from: chars[first].from, to: chars[last].to };
}

// The first and the last row of the line that row `i` draws: a wrapped line takes several.
function lineRows(rows, i, side) {
  let from = i, to = i;
  while (from > 0 && lineCell(rows[from], side)?.cont) from--;
  while (lineCell(rows[to + 1], side)?.cont) to++;
  return { from, to };
}

// The word at `pos`, also when the wrap cuts it: its two ends as positions.
function wordRange(rows, pos, side) {
  const line = lineRows(rows, pos.row, side), starts = [];
  let text = "";
  for (let i = line.from; i <= line.to; i++) { starts.push(text.length); text += lineCell(rows[i], side).text; }
  const word = wordAt(text, starts[pos.row - line.from] + pos.col);
  // `at` is a col of the whole line; the piece is the one that holds the character at `inside`.
  const place = (at, inside) => {
    let n = starts.length - 1;
    while (starts[n] > inside) n--;
    return { row: line.from + n, col: at - starts[n] };
  };
  return { from: place(word.from, word.from), to: place(word.to, Math.max(word.to - 1, 0)) };
}

// press, move, reach and clear answer whether what is drawn changed.
export class DiffSelect {
  constructor() {
    this.clear();
  }

  clear() {
    const had = Boolean(this.anchor) && this.range() !== null;
    this.anchor = null; // { pos, side }: the start of the selection, or the last plain press
    this.held = null; // { x, y }: the press, while the button is down
    this.dragging = false;
    this.end = null; // the other end, or null
    return had;
  }

  // `clicks`: 2 selects the word at `pos`, 3 and more its line; `rows` is read for them only.
  press({ x, y, pos, side, shift, clicks = 1, rows = [] }) {
    this.held = { x, y };
    this.dragging = false;
    if (shift && this.anchor?.side === side) return this.reach(pos);
    const had = this.anchor ? this.range() : null, cell = clicks > 1 ? lineCell(rows[pos.row], side) : null;
    this.anchor = { pos, side };
    this.end = null;
    if (cell && clicks === 2) {
      const word = wordRange(rows, pos, side);
      this.anchor = { pos: word.from, side };
      this.end = word.to;
    } else if (cell) {
      const line = lineRows(rows, pos.row, side);
      this.anchor = { pos: { row: line.from, col: 0 }, side };
      this.end = { row: line.to, col: lineCell(rows[line.to], side).text.length };
    }
    const now = this.range();
    return Boolean(had || now) && !(had && now && had.side === now.side && same(had.from, now.from) && same(had.to, now.to));
  }

  move({ x, y, pos }) {
    if (!this.held) return false;
    if (!this.dragging && Math.hypot(x - this.held.x, y - this.held.y) < DRAG_PX) return false;
    this.dragging = true;
    return this.reach(pos);
  }

  reach(pos) {
    if (same(this.end ?? this.anchor.pos, pos)) return false;
    this.end = pos;
    return true;
  }

  release() {
    this.held = null;
    this.dragging = false;
  }

  // The selection in reading order, or null.
  range() {
    if (!this.end || same(this.anchor.pos, this.end)) return null;
    const { pos, side } = this.anchor, { end } = this;
    const forward = pos.row < end.row || (pos.row === end.row && pos.col < end.col);
    return forward ? { from: pos, to: end, side } : { from: end, to: pos, side };
  }
}

// A selection that ends at the start of a row does not take that row.
const lastRow = ({ from, to }) => (to.col === 0 && to.row > from.row ? to.row - 1 : to.row);

// The selected text of row `i` as [start, end], also when it is empty; null on a row with no line or outside the range.
function slice(rows, range, i) {
  const cell = range && i >= range.from.row && i <= lastRow(range) ? lineCell(rows[i], range.side) : null;
  return cell && [i === range.from.row ? range.from.col : 0, i === range.to.row ? range.to.col : cell.text.length];
}

// What row `i` draws selected: its characters as [start, end], [0, 0] for an empty line the selection goes on after, or null.
export function rowPart(rows, range, i) {
  const part = slice(rows, range, i);
  if (!part || part[1] > part[0]) return part;
  const cell = lineCell(rows[i], range.side);
  return cell.text === "" && !cell.cont ? part : null;
}

// The rows the selection touches, from a line to a line, or null when it has no character of a line.
export function touched(rows, range) {
  if (!range) return null;
  let from = range.from.row, to = lastRow(range), found = false;
  // The first character found is enough: this runs on each redraw.
  for (let i = from; i <= to && !found; i++) { const part = slice(rows, range, i); found = Boolean(part) && part[1] > part[0]; }
  if (!found) return null;
  while (!lineCell(rows[from], range.side)) from++;
  while (!lineCell(rows[to], range.side)) to--;
  return { from, to, side: range.side };
}

// The selected part of each line, in order: { kind, old, new, text }. The pieces of a wrapped line are one line. A split cell
// has one number: a context line has the same text on both sides, so the other number is in the other cell.
export function selectedLines(rows, range) {
  const out = [], rowsIn = touched(rows, range);
  for (let i = rowsIn?.from ?? 0; rowsIn && i <= rowsIn.to; i++) {
    const cell = lineCell(rows[i], range.side);
    if (!cell) continue;
    const [start, end] = slice(rows, range, i), text = cell.text.slice(start, end);
    if (cell.cont && out.length) { out.at(-1).text += text; continue; }
    // A selection can start in a later piece: the numbers are on the first one.
    const row = rows[cell.cont ? lineRows(rows, i, range.side).from : i];
    const [old, now] = row.type === "line" ? [row.old, row.new] : [cell.kind === "add" ? null : row.left?.no, cell.kind === "del" ? null : row.right?.no];
    out.push({ kind: cell.kind, old: old ?? null, new: now ?? null, text });
  }
  return out;
}

// What a copy writes, or null when there is nothing but white space.
export function selectionText(lines) {
  const text = lines.map((l) => l.text).join("\n");
  return text.trim() ? text : null;
}

// The lines of the file as it is now, or null when only deleted lines are selected.
function newSpan(lines) {
  const numbers = lines.map((l) => l.new).filter((n) => n !== null);
  return numbers.length ? { from: numbers[0], to: numbers.at(-1) } : null;
}

// Where the lines are from. In a commit the file can be another one today, so it gets the commit and no line numbers.
// `absolute`: a picked worktree is shown, so an agent in another one would read a relative path as its own file.
export function selectionRef({ lines, path, full = null, absolute = false, commit = null }) {
  return commit ? `${path} (commit ${shortHash(commit)})` : pathRef(absolute ? full ?? path : path, newSpan(lines));
}

// Copy path:line, or null when there is no line to name.
export const lineRef = (m) => (m.commit || !newSpan(m.lines) ? null : selectionRef(m));

// What Send pastes. With a deleted line it is a diff with its signs, so it does not read as the code of today.
export function selectionBlock({ lines, ref, language }) {
  const diff = lines.some((l) => l.kind === "del");
  return sendBlock(ref, lines.map((l) => (diff ? `${SIGN[l.kind] ?? " "}${l.text}` : l.text)).join("\n"), diff ? "diff" : language);
}

// The menu of a row the selection touches: its rows and what each one writes.
export function selectionMenu({ lines, path, full = null, absolute = false, commit = null, canOpen }) {
  // A drag that starts at the end of a line takes no character of it: that line is not what is sent.
  const sent = lines.slice(Math.max(lines.findIndex((l) => l.text), 0));
  const m = { lines: sent, path, full, absolute, commit }, copy = selectionText(lines), ref = lineRef(m);
  const texts = { "copy-path": full ?? path };
  if (copy !== null) { texts.copy = copy; texts.send = selectionBlock({ lines: sent, ref: selectionRef(m), language: fenceOf(path) }); }
  if (ref) texts["copy-ref"] = ref;
  return { items: textMenuItems("diff-selection", [...Object.keys(texts), ...(canOpen ? ["open-files"] : [])], canOpen ? [] : ["open-files"]), texts };
}

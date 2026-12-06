// The state of one open diff: split or unified, the tab and code widths, and the rows cut to the code width.
// Pure, so the Changes tab and the Git tab share one copy. The host reads the zoom and hands it in.
// `shown` is the diff drawn: { body, rows }; rows are built here once per diff, mode and width, and kept on it.
import { DiffSelect } from "./diff-select.js";
import { CHAR_W, unifiedRows, splitRows, viewMode, wrapRows, wrapCols, cellWidth } from "./diff.js";

export class DiffPane {
  constructor() {
    this.pick = "split"; this.width = null; this.code = null;
    this.select = new DiffSelect();
    this.edge = null; this.scrolling = false; // the last point of a drag, and whether its edge scroll runs (diff-view.js)
    // The px of one character, a wide one and an emoji: what the rulers of the code area measure; until then, as the wrap counts.
    this.widths = { char: CHAR_W, wide: 2 * CHAR_W, emoji: 2 * CHAR_W };
    this.drawn = null; // what the selection is of: { rows, key, root, path, commit, hunks }
  }

  // The diff's own width in logical px (the tab's, or its column's in two columns): it picks split or unified before and
  // while a diff shows.
  resized(width) {
    if (width === this.width) return false;
    this.width = width;
    return true;
  }

  // The code area's size in logical px: the wrap uses its width once known.
  sized(size) {
    if (size.width === this.code?.width && size.height === this.code?.height) return false;
    this.code = size;
    return true;
  }

  // A ruler is `width` window px wide; `count`: its characters times the zoom.
  measured(which, width, count) {
    if (Number.isFinite(width) && width > 0) this.widths[which] = width / count;
  }

  mode() {
    return viewMode(this.pick, this.width);
  }

  toggle(mode) {
    this.pick = mode;
  }

  // AC31: the rows of the shown diff in `mode`, cut to the code width (the tab width until the code area is measured).
  // The rows of a mode are built once per diff; only the last cut is kept, so a sidebar drag holds one copy.
  rowsOf(shown, mode) {
    shown.rows ??= {};
    const rows = (shown.rows[mode] ??= mode === "split" ? splitRows(shown.body.hunks) : unifiedRows(shown.body.hunks));
    const width = this.code?.width ?? this.width;
    // No width yet (or a 0 before layout): no cut, as wrapCols(null) says.
    const cols = Number.isFinite(width) && width > 0 ? wrapCols(cellWidth(width, rows, mode)) : Infinity;
    const key = `${mode}:${cols}`;
    if (shown.rows.cut?.key !== key) shown.rows.cut = { key, rows: wrapRows(rows, mode, cols) };
    this.follow({ rows: shown.rows.cut.rows, key, root: shown.root, path: shown.file?.path, commit: shown.commit?.hash, hunks: shown.body.hunks });
    return shown.rows.cut.rows;
  }

  // The selection stays when the same lines are read again (Changes reads on every change of the repo): then the rows are
  // equal, only the array is new. Anything else drops it, with a drag in progress and its anchor.
  follow(next) {
    const last = this.drawn;
    this.drawn = next;
    if (last?.rows === next.rows || !this.select.anchor) return;
    const same = last && ["key", "root", "path", "commit"].every((k) => last[k] === next[k]) && JSON.stringify(last.hunks) === JSON.stringify(next.hunks);
    if (!same) this.select.clear();
  }

  // No rows are drawn: the diff closed, its tab is not shown, or another file is read.
  drop() {
    this.select.clear();
    this.drawn = null;
  }
}

// Keeps the reader's scroll position while its text views are drawn anew (an outside change, or its marks going away).
// Herdr parses Markdown off the UI thread: a new text view is 0 px high for a frame or more, and a scroll area whose
// content got that short goes to its top. So the content keeps a minimum height, the one the position needs, until the
// new text has its own (measured live, 2026-12-04). Nothing here ends on a timer alone: Herdr does not paint a window that
// is behind another one, and the first frame can come much later.
import { div } from "gpui-kit";
import { ScrollHandle } from "gpui-base";

const SETTLE_MS = 300;

export class ReadScroll {
  constructor() {
    this.handle = ScrollHandle.new();
    this.hold = 0; this.turn = 0; this.kept = 0;
    this.boxed = false; // the box that holds the height is drawn
  }

  // Before the views change.
  keep() {
    const y = this.handle.offset()?.y, height = this.handle.viewport_size()?.height;
    // Still holding: the position is the one kept before.
    if (!(y > 0) || !(height > 0)) return;
    this.hold = Math.max(this.hold, y + height); this.boxed = true; this.kept++;
  }

  // Another note starts at its top.
  top() {
    this.hold = 0; this.boxed = false; this.turn++;
    this.handle.scroll_to_item(0);
  }

  // The content's own height (window px over the zoom). Tall enough: the hold does nothing any more. Shorter: the note lost
  // text, and the hold goes once its height is still.
  sized(height, cx) {
    if (!this.hold || !(height > 0)) return;
    const turn = ++this.turn;
    if (height >= this.hold) { this.hold = 0; return cx.notify(); }
    cx.spawn(async (cx) => {
      // A new keep() starts the wait again: its views can end at the same height, with no size event.
      for (let kept = null; kept !== this.kept && this.turn === turn;) {
        kept = this.kept;
        await cx.sleep(SETTLE_MS);
      }
      if (this.turn !== turn) return;
      this.hold = 0;
      cx.notify();
    });
  }

  // The scroll area with `kids`, every view of the note. The box comes with the first hold, when the views are drawn anew
  // in any case, and stays until another note: without it Herdr makes every text view again, empty (measured live).
  frame(area, kids, zoom) {
    const held = area.track_scroll(this.handle);
    if (!this.boxed) return held.children(kids);
    return held.child(div().min_h(this.hold)
      .child(div().on_size_change((size, cx) => this.sized(size?.height / zoom(), cx)).children(kids)));
  }
}

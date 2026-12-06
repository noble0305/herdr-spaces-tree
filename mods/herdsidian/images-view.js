// The Notes reader's image blocks: the image box, and the 28 px status or remote row (AC11, AC12, AC15, AC4).
// Pure drawing from an item of note-images.js `embedItem`; every press goes to `on`, which reads the state by `n`
// when it runs (a node drawn for another note or rev does nothing there). Pointer handlers sit on these elements
// only: the reader and its wrapper get none (Pitfall 2026-11-26). Colors are theme tokens only.
// on: { open(n, e, cx), menu(n, e, cx), show(n, e, cx), remote(n, e, cx) }.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { RADIUS } from "./tokens.js";

const ROW_HEIGHT = 28;
const ICON = "mods/herdsidian/image.svg";

// An image: a pointer box. A click opens it; a right-click opens the image menu, which stops the press there (see
// NoteImages.menu), so the text menu of the reader does not open too.
function imageBox(item, on) {
  return div().id(item.id).w(item.w).h(item.h).flex_none().cursor_pointer().when(Boolean(item.tip), (el) => el.tooltip(item.tip))
    .on_click((e, cx) => on.open(item.n, e, cx))
    .on_mouse_down("right", (e, cx) => on.menu(item.n, e, cx))
    .child(image(item.rel).w(item.w).h(item.h));
}

// The dashed row shell: icon, then the children.
function rowShell(t, k, id) {
  return h_flex().id(id).h(ROW_HEIGHT).w_full().px(10).gap(8).items_center().rounded(RADIUS.card)
    .border_1().border_dashed().border_color(k.line).text_size(12).text_color(t.muted)
    .child(svg(ICON).size(14).flex_none().text_color(t.muted));
}

function pill(t, k, action, run) {
  return h_flex().id(action.id).h(20).px(8).flex_none().items_center().rounded(RADIUS.control).bg(k.pill)
    .text_size(11.5).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(k.accentSoft))
    .on_click(run).child(action.label);
}

export function embedBlock(t, k, item, on) {
  if (item.kind === "image") return imageBox(item, on);
  const row = rowShell(t, k, item.id);
  if (item.kind === "remote") {
    return row.cursor_pointer().on_click((e, cx) => on.remote(item.n, e, cx)).child(div().flex_1().min_w(0).truncate().child(item.text));
  }
  const action = item.action;
  // The "Show image" row says it once, in its pill.
  if (action?.op !== "show") row.child(div().flex_1().min_w(0).truncate().child(item.text));
  else row.child(div().flex_1());
  if (action) row.child(pill(t, k, action, (e, cx) => on[action.op](item.n, e, cx)));
  return row;
}

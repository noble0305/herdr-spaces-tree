// The drawn parts of the Changes actions (Decision 7): the stage mark, the hover icons of a row, the header buttons.
// No state: changes-view.js owns the hover, the gate and the card, and passes `acts`: { ctx, run(action, row, cx) } with
// ctx = { busy, op, on } as reasonOf reads it. The header list is drawn by diff-view.js (`m.actions`).
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { RADIUS, tokens, changeTokens } from "./tokens.js";
import { stageMark, offered, reasonOf } from "./changes-actions.js";

const ICON_W = 22, GAP = 2;
export const MARK_W = 12;
const PACK = "mods/workspace-chrome";
const ICONS = { discard: "mods/herdsidian/undo.svg", unstage: `${PACK}/minus.svg`, stage: `${PACK}/plus.svg` };
const TIPS = { discard: "Discard changes", unstage: "Unstage", stage: "Stage" };
const MARKS = {
  staged: { icon: `${PACK}/check.svg`, tip: "Staged", color: "foreground" },
  partly: { icon: "mods/herdsidian/stage-partly.svg", tip: "Partly staged", color: "muted" },
};

// The mark of a staged or partly staged row, left of the badge letter; null when the row has none.
export function stageMarkOf(t, row) {
  const kind = stageMark(row.xy, row.path);
  if (!kind) return null;
  const mark = MARKS[kind];
  return div().id(`changes-mark-${row.path}`).w(MARK_W).flex_none().flex().items_center().justify_center().tooltip(mark.tip)
    .child(svg(mark.icon).size(10).text_color(t[mark.color]));
}

// The width the icons of a row take, the same hovered or not, so the counts keep their place (P3).
export function endWidth(row) {
  const n = offered(row.xy, row.path).length;
  return n * ICON_W + Math.max(0, n - 1) * GAP;
}

// One 22 px icon. Enabled: muted, foreground on hover (`hoverColor` overrides it), runs and stops the click. Disabled
// (`reason`): muted, no hover, the reason as tooltip, and a click that only stops before the row.
function actButton(id, t, { icon, tip, reason, run, hoverColor }) {
  const base = div().id(id).size(ICON_W).flex_none().flex().items_center().justify_center().rounded(RADIUS.control).text_color(t.muted)
    .tooltip(reason ?? tip).child(svg(icon).size(14));
  if (reason) return base.on_click((_e, cx) => cx.stop_propagation());
  return base.hover((s) => s.bg(tokens(t).pill).text_color(hoverColor ?? t.foreground)).cursor_pointer()
    .on_click((_e, cx) => { cx.stop_propagation(); run(cx); });
}

// The icons of a hovered row, Discard, Unstage, Stage, as the absolute box at the right of its end slot.
export function rowActions(t, row, acts) {
  const box = h_flex().absolute().top(0).bottom(0).right(0).gap(GAP).items_center();
  for (const action of offered(row.xy, row.path)) {
    const reason = reasonOf(action, row, acts.ctx);
    box.child(actButton(`changes-act-${action}-${row.path}`, t, { icon: ICONS[action], tip: TIPS[action], reason,
      run: (cx) => acts.run(action, row, cx), hoverColor: action === "discard" && !reason ? changeTokens(t).errorText : undefined }));
  }
  return box;
}

// The header buttons of an open file for diff-view's `m.actions`. `acts.row` is the open file's { path, from, xy }.
export function headerActions(acts) {
  const { row } = acts;
  return offered(row.xy, row.path).map((action) => ({ action, icon: ICONS[action], tip: TIPS[action], reason: reasonOf(action, row, acts.ctx),
    run: (cx) => acts.run(action, row, cx) }));
}

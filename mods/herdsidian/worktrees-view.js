// The worktree bar of the right sidebar and its list, drawn once by main.js between the tabs and the body. Drawn inline:
// a popup is another copy of this mod and does not share WorktreesWatch's memory.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, focused, panes, run, spaces, theme } from "herdr";
import { RADIUS, diffTokens, selectTokens, tokens } from "./tokens.js";
import { folderOf } from "./git-model.js";
import { agentName, agentsOf, nameOf } from "./worktrees.js";

const ROW = 28;
const ROWS_SHOWN = 6;
const DOT = 6;
const FOLLOW = "Follow the focused pane";

const countText = ({ count }) => (count === null ? "" : count === 0 ? "No changes" : `${count} ${count === 1 ? "file" : "files"}`);
const icon = (path, color) => svg(path).size(12).flex_none().text_color(color);
// The mark of a worktree that changed; the Changes tab segment draws it too.
export const activityDot = (id, t) => div().id(id).size(DOT).flex_none().rounded(DOT / 2).bg(selectTokens(t).bar);

// The keyboard goes back to the pane it came from, unless another one has it by now. Spawned, because render calls this too.
export const paneBack = (back, cx) => {
  if (back) cx.spawn(async () => { if ((focused()?.pane ?? back) === back) run("pane.focus", { pane: back }); });
};

export class WorktreeBar {
  constructor(watch, cx) {
    this.watch = watch;
    this.open = false;
    this.handle = cx.focus_handle();
    this.back = null; // the pane that had the keyboard when the list opened
  }

  close(cx) {
    if (!this.open) return;
    this.open = false;
    paneBack(this.back, cx);
  }

  toggle(cx) {
    if (this.open) this.close(cx);
    else {
      // The counts are read now, and the list has the keyboard so escape closes it.
      this.open = true;
      this.back = focused()?.pane ?? null;
      this.watch.refresh(cx);
      this.handle.focus();
    }
    cx.notify();
  }

  pick(path, cx) {
    this.close(cx);
    this.watch.pick(path, cx);
    cx.notify();
  }

  key(e, cx) {
    if (e.keystroke !== "escape") return;
    this.close(cx);
    cx.stop_propagation();
    cx.notify();
  }

  // null when there is nothing to choose.
  render(cx) {
    if (this.watch.trees.length < 2) { this.close(cx); return null; }
    const t = theme(), k = tokens(t), sk = selectTokens(t);
    return v_flex().flex_none().child(this.bar(t, k, sk)).when(this.open, (el) => el.child(this.list(t, k, sk)));
  }

  bar(t, k, sk) {
    const watch = this.watch, pinned = watch.pinned(), shown = watch.trees.find((tree) => tree.path === watch.shown()), active = watch.activity();
    // On the accent fill only its own text color is readable in every theme.
    const text = pinned ? sk.text : t.foreground, soft = pinned ? sk.text : t.muted;
    return h_flex().id("worktree-bar").h(ROW).flex_none().mx(6).mb(4).pr(4).gap(4).items_center().rounded(RADIUS.control).text_size(12)
      .when(Boolean(pinned), (el) => el.bg(sk.fill))
      .child(h_flex().id("worktree-toggle").h_full().flex_1().min_w(0).px(8).gap(6).items_center().rounded(RADIUS.control).cursor_pointer()
        .when(!pinned, (el) => el.hover((s) => s.bg(k.pill)))
        .tooltip(pinned ? `Showing ${pinned}` : "Choose the worktree that Files, Changes and Git show")
        .on_click((_e, cx) => this.toggle(cx))
        .child(icon("mods/herdsidian/git-branch.svg", soft))
        .child(div().min_w(0).truncate().text_color(text).child(shown ? nameOf(shown) : "Worktrees"))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(soft).child(pinned ? folderOf(pinned) : "following the pane"))
        .when(active > 0, (el) => el.child(h_flex().id("worktree-activity").flex_none().gap(5).items_center().text_size(11).text_color(text)
          .child(activityDot("worktree-activity-dot", t)).child(`${active} changed`)))
        .child(icon(`mods/files/chevron-${this.open ? "down" : "right"}.svg`, soft)))
      .when(Boolean(pinned), (el) => el.child(div().id("worktree-follow").size(22).flex_none().flex().items_center().justify_center()
        .rounded(RADIUS.control).cursor_pointer().hover((s) => s.bg(k.pill)).tooltip(FOLLOW).on_click((_e, cx) => this.pick(null, cx))
        .child(icon("mods/workspace-chrome/x.svg", sk.text))));
  }

  list(t, k, sk) {
    const watch = this.watch, on = watch.location().on, pinned = watch.pinned();
    const inside = agentsOf(watch.trees, { agents: agents(), panes: panes(), spaces: spaces(), on });
    const height = Math.min(watch.trees.length + 1, ROWS_SHOWN) * ROW;
    return v_flex().id("worktree-list").h(height).flex_none().mx(6).mb(6).overflow_y_scrollbar().track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(this.row(k, sk, "worktree-row-follow", pinned === null, null)
        .child(div().w(DOT).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_color(pinned === null ? sk.text : t.foreground).child(FOLLOW)))
      .children(watch.trees.map((tree) => this.tree(t, k, sk, tree, pinned === tree.path, inside.get(tree.path) ?? [])));
  }

  row(k, sk, id, selected, path) {
    return h_flex().id(id).h(ROW).flex_none().px(8).gap(8).items_center().rounded(RADIUS.control).text_size(12).cursor_pointer()
      .when(selected, (el) => el.bg(sk.fill)).when(!selected, (el) => el.hover((s) => s.bg(k.pill)))
      .on_click((_e, cx) => this.pick(path, cx));
  }

  tree(t, k, sk, tree, selected, inside) {
    const soft = selected ? sk.text : t.muted, first = inside[0], dk = diffTokens(t);
    const active = tree.active && tree.path !== this.watch.shown();
    const who = first && `${agentName(first)}${first.status === "working" ? ", working" : ""}${inside.length > 1 ? ` +${inside.length - 1}` : ""}`;
    return this.row(k, sk, `worktree-row-${tree.path}`, selected, tree.path).tooltip(tree.path)
      .child(active ? activityDot(`worktree-dot-${tree.path}`, t) : div().w(DOT).flex_none())
      .child(div().min_w(0).truncate().text_color(selected ? sk.text : t.foreground).child(nameOf(tree)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(soft).child(folderOf(tree.path)))
      .when(Boolean(who), (el) => el.child(div().flex_none().max_w(130).truncate().text_size(11).text_color(soft).child(who)))
      .child(h_flex().flex_none().gap(5).text_size(11).text_color(soft).child(countText(tree))
        .when(tree.add > 0, (el) => el.child(div().text_color(selected ? sk.text : dk.addText).child(`+${tree.add}`)))
        .when(tree.del > 0, (el) => el.child(div().text_color(selected ? sk.text : dk.delText).child(`−${tree.del}`))));
  }
}

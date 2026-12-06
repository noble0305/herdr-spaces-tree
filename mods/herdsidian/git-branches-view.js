// The branch list of the Git tab: a filter, the local branches and the remote ones with no local branch. A row opens the
// confirm card of a switch (ADR-0021); git-view.js owns the gate. Drawn inline: rows of a virtual list take no handler, and a
// popup is another copy of this mod. Spec: .spec/herdsidian-branch-switch-specification.md.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { focused } from "herdr";
import { RADIUS, tokens } from "./tokens.js";
import { ago } from "./diff.js";
import { CURRENT, switchTargets } from "./git-actions.js";
import { paneBack } from "./worktrees-view.js";

const ROW = 26;
const ROWS_SHOWN = 9;
const ROWS_MIN = 1;
const REASON = 20; // its line, when the whole list is disabled
const FILTER = 48; // the filter box, the paddings and the margin around the rows
const MAX_ROWS = 50;
const ICONS = { local: "mods/herdsidian/git-branch.svg", remote: "mods/herdsidian/cloud.svg" };

export class BranchList {
  // Made in init: the input state needs its cx.
  constructor() {
    this.open = false;
    this.query = "";
    this.back = null; // the pane that had the keyboard when the list opened
    this.filter = InputState.new({ placeholder: "Find a branch…" });
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value(); cx.notify(); });
    this.typing = false; // the filter has the keyboard
    this.filter.on("focus", () => { this.typing = true; });
    this.filter.on("blur", () => { this.typing = false; });
    this.snap = null; this.targets = null;
  }

  show() {
    this.open = true;
    this.back = focused()?.pane ?? null;
    this.filter.set_value(""); this.query = "";
    this.filter.focus(); this.typing = true;
  }

  // With a cx the keyboard goes back to its pane; without one something else takes it.
  close(cx = null) {
    if (!this.open) return;
    this.open = false;
    if (cx) paneBack(this.back, cx);
  }

  // A close the person did not ask for: the keyboard goes back only when the filter has it, never from a note or a terminal.
  drop(cx) {
    this.close(this.typing ? cx : null);
  }

  // Sorted once per snapshot.
  of(snap) {
    if (this.snap !== snap) { this.snap = snap; this.targets = switchTargets(snap); }
    return this.targets;
  }

  // m: { snap, reason: why the whole list is disabled or null, room: the px the list can take or null, now: ms }
  // on: pick(target, event, cx) · canShow(path): whether the worktree picker has that folder
  render(t, m, on) {
    const k = tokens(t), { local, remote } = this.of(m.snap), query = this.query.trim().toLowerCase();
    const all = [...local, ...remote].filter((b) => b.name.toLowerCase().includes(query));
    const shown = all.slice(0, MAX_ROWS), hidden = all.length - shown.length, first = shown.findIndex((b) => b.kind === "remote");
    const line = (text) => h_flex().h(ROW).flex_none().px(8).items_center().text_size(11).text_color(t.muted).child(text);
    const rows = shown.map((b) => this.row(t, k, b, m, on));
    if (first >= 0) rows.splice(first, 0, line("Remote"));
    if (hidden > 0) rows.push(line(`${hidden} more: type to find ${hidden === 1 ? "it" : "them"}`).id("git-branches-more"));
    if (!all.length) rows.push(line("No branch matches").id("git-branches-empty"));
    const fit = Number.isFinite(m.room) ? Math.max(ROWS_MIN, Math.floor((m.room - FILTER - (m.reason ? REASON : 0)) / ROW)) : ROWS_SHOWN;
    return v_flex().id("git-branches").flex_none().mx(8).mb(6).p(4).rounded(RADIUS.card).bg(k.pill).border(1).border_color(k.line)
      .on_key_down((e, cx) => {
        if (e.keystroke !== "escape" || !this.open) return;
        this.close(cx);
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().id("git-branches-filter").h(28).mb(4).flex_none().px(8).gap(6).items_center().rounded(RADIUS.control).bg(t.raised)
        .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.muted))
        .child(Input.new(this.filter).flex_1().text_size(12).text_color(t.foreground)))
      .when(Boolean(m.reason), (el) => el.child(div().id("git-branches-reason").flex_none().px(8).pb(4).text_size(11.5).text_color(t.foreground).child(m.reason)))
      .child(v_flex().id("git-branches-rows").h(Math.min(rows.length, ROWS_SHOWN, fit) * ROW).flex_none().overflow_y_scrollbar().children(rows));
  }

  row(t, k, b, m, on) {
    const current = b.reason === CURRENT, shows = Boolean(b.worktree) && on.canShow(b.worktree);
    const can = !m.reason && (!b.reason || shows), ink = can || current ? t.foreground : t.muted;
    return h_flex().id(`git-branch-row-${b.full}`).h(ROW).flex_none().px(8).gap(6).items_center().rounded(RADIUS.control).text_size(12).text_color(ink)
      .tooltip(shows ? `${b.name}: show ${b.worktree}` : b.reason ? `${b.name}: ${b.reason}` : b.name)
      .when(can, (el) => el.cursor_pointer().hover((s) => s.bg(k.pill)).on_click((e, cx) => on.pick(b, e, cx)))
      .child(svg(current ? "mods/workspace-chrome/check.svg" : ICONS[b.kind]).size(12).flex_none().text_color(current ? t.foreground : t.muted))
      .child(div().flex_1().min_w(0).truncate().when(current, (el) => el.font_semibold()).child(b.name))
      .child(div().flex_none().max_w(170).truncate().text_size(11).text_color(t.muted).child(b.reason ?? (b.at === null ? "" : ago(b.at, m.now))));
  }
}

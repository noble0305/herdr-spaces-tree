// The popup menu of a right-clicked sidebar tab: the split row ("Open below" or "Close below") when one applies, then
// "Hide tab". Notes (main.js) starts it when props().sidebarMenu is set. A split row writes the layout store itself,
// from fresh reads; Hide goes through applyHide (hidden-write.js). Either one closes the menu.
// The root has an explicit width and height: a size_full root paints nothing on a frame "none" surface.
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, setShared, closeOverlay, props } from "herdr";
import { tokens, RADIUS } from "./tokens.js";
import { MENU } from "./actions.js";
import { applyHide } from "./hidden-write.js";
import { SIDEBAR_TABS } from "./keys.js";
import { SIDEBAR_STORE, SIDEBAR_LAYOUT_STORE, SIDEBAR_HIDDEN_STORE, readSidebarLayout, resolveSidebar } from "./sidebar.js";

const LABELS = { "open-below": "Open below", "close-below": "Close below" };

export class TabMenu {
  constructor(cx) {
    const p = props()?.sidebarMenu ?? {};
    this.tab = p.tab;
    this.op = p.op === "close-below" || p.op === "open-below" ? p.op : null;
    // The overlay id is kept at open: props may no longer name it when a row is clicked.
    this.overlay = props()?.overlay;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() {
    closeOverlay(this.overlay);
  }

  // Herdr's close hook (forwarded by Notes): nothing is pending here.
  closed() {}

  // The stores are read again: the tab may have become the top, or been hidden, since the menu opened.
  choose() {
    const { tab: top, bottom, hidden } = resolveSidebar(shared(SIDEBAR_STORE), shared(SIDEBAR_LAYOUT_STORE), shared(SIDEBAR_HIDDEN_STORE));
    const stored = readSidebarLayout(shared(SIDEBAR_LAYOUT_STORE));
    // Close only when this tab is still the bottom one: a stale menu must not close another pair.
    if (this.op === "close-below") {
      if (bottom === this.tab) setShared(SIDEBAR_LAYOUT_STORE, { ...stored, split: null });
    }
    else if (SIDEBAR_TABS.includes(this.tab) && !hidden.includes(this.tab) && this.tab !== top) setShared(SIDEBAR_LAYOUT_STORE, { ...stored, split: { top, below: this.tab } });
    this.close();
  }

  // The same hide as the palette's: a stale press (hidden already, or now the last enabled tab) writes nothing.
  hide() {
    applyHide(this.tab, { onlyHide: true });
    this.close();
  }

  key(e, cx) {
    if (e.key !== "escape") return;
    this.close();
    cx.stop_propagation();
  }

  // The split row when the tab can open or close one below, then always Hide tab.
  rows() {
    const rows = [];
    if (this.op) rows.push({ id: `sidebar-menu-${this.op}`, label: LABELS[this.op], run: () => this.choose() });
    rows.push({ id: "sidebar-menu-hide", label: "Hide tab", run: () => this.hide() });
    return rows;
  }

  render() {
    const t = theme();
    const rows = this.rows();
    return v_flex().id("sidebar-menu").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w(MENU.width).h(rows.length * MENU.row + MENU.pad).p(MENU.pad / 2).rounded(RADIUS.overlay).border_1().border_color(t.border).bg(t.popover)
      .children(rows.map((row) => h_flex().id(row.id).h(MENU.row).px(10).items_center().rounded(RADIUS.control)
        .text_size(12.5).text_color(t.foreground).cursor_pointer()
        .hover((s) => s.bg(tokens(t).pill)).on_click(row.run).child(row.label)));
  }
}

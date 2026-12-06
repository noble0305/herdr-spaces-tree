// The one write of "hide this tab", shared by the palette's "Sidebar tabs" rows and the sidebar tab menu's "Hide tab".
// The stores are read now; a null plan (already hidden, or the last enabled tab) writes nothing. Otherwise the hidden
// list, then the stored tab, then the split are all written in this turn. Never the settings store.
import { shared, setShared } from "herdr";
import { SIDEBAR_STORE, SIDEBAR_LAYOUT_STORE, SIDEBAR_HIDDEN_STORE, readSidebarLayout, readHidden, toggleHidden } from "./sidebar.js";

// toggleHidden also shows a hidden tab (the palette row toggles). `onlyHide` is for a press that means "hide" (the tab
// menu): a tab already hidden then writes nothing. Returns whether it wrote.
export function applyHide(id, { onlyHide = false } = {}) {
  if (onlyHide && readHidden(shared(SIDEBAR_HIDDEN_STORE)).includes(id)) return false;
  const layoutRaw = shared(SIDEBAR_LAYOUT_STORE);
  const plan = toggleHidden(shared(SIDEBAR_STORE), layoutRaw, shared(SIDEBAR_HIDDEN_STORE), id);
  if (!plan) return false;
  setShared(SIDEBAR_HIDDEN_STORE, plan.hidden);
  if (plan.tab) setShared(SIDEBAR_STORE, { tab: plan.tab });
  if ("split" in plan) setShared(SIDEBAR_LAYOUT_STORE, { ...readSidebarLayout(layoutRaw), split: null });
  return true;
}

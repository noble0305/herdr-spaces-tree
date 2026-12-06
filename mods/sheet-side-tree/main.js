import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { agents, checking, keys, layout, openOverlay, props, run, spaces, theme, updates, window } from "herdr";
import { AgentList, groupedBySpace } from "./agents.js";
import { SidebarMenu, formatShortcut, icon } from "./menus.js";
import { NewSpaceDialog } from "./new-space.js";
import { SpaceList } from "./spaces.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, sidebarMode, rememberWidth, toggleSidebar } from "./sidebar.js";

export default class SheetSide extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu === "new-space") { this.newSpace = new NewSpaceDialog(options, cx); return; }
    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }
    this.part = options?.part ?? "spaces";
    const persist = !checking();
    if (this.part === "spaces") {
      this.spaces = new SpaceList(cx, persist);
      this.scroll = ScrollHandle.new();
      this.filterQuery = "";
      this.statusFilter = null;
      this.navIndex = -1;
      this.filterFocused = false;
      this.filterInput = InputState.new({ placeholder: "Filter spaces, agents, or status…" });
      this.filterInput.on("change", (_e, cx) => {
        this.filterQuery = this.filterInput.value();
        this.navIndex = this.filterQuery ? 0 : -1;
        cx.notify();
      });
      this.filterInput.on("submit", (_e, cx) => {
        const idx = this.navIndex >= 0 ? this.navIndex : 0;
        if (this.spaces.jumpToNav(idx)) {
          this.navIndex = -1;
          cx.notify();
        }
      });
      this.filterInput.on("focus", (_e, cx) => { this.filterFocused = true; cx.notify(); });
      this.filterInput.on("blur", (_e, cx) => { this.filterFocused = false; cx.notify(); });
    } else if (this.part === "agents") {
      this.agents = new AgentList(cx, persist);
    }
  }

  button(t, id, glyph, label, action) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(icon(glyph, 15));
  }

  search(t, mac, width) {
    const hint = formatShortcut(keys().find(k => k.section === "global" && k.action === "app.palette")?.keys, mac);
    return h_flex().id("sheet-search").h(28).flex_1().min_w(0).items_center().px(9).gap(8).rounded(7)
      .bg(t.hover).text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("app.palette"))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run"))
      .when(Boolean(hint) && width >= 210, el => el.child(div().flex_none().text_size(11).child(hint)));
  }

  top(t, narrow, mac, width) {
    const label = narrow ? "Expand sidebar" : sidebarMode() === "hide" ? "Hide sidebar" : "Fold sidebar";
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", label,
      toggleSidebar);
    const hasLights = mac && !window()?.fullscreen;
    if (narrow) {
      // On macOS without a titlebar, leave room for traffic lights in top() and place expand button below in spaceList().
      const rail = h_flex().size_full().justify_center();
      return hasLights && window()?.titlebar === "none" ? rail : rail.pt(11).items_center().child(toggle);
    }

    // The window buttons take this row's left side, so the search field sits under them.
    // pt(11): the row's middle meets the tab labels' (46 - 35/2), one line across the top.
    if (hasLights) return h_flex().size_full().pt(11).pr(8).items_center().justify_end().child(toggle);
    return h_flex().size_full().pt(11).pl(10).pr(8).gap(3).items_center().child(this.search(t, mac, width)).child(toggle);
  }

  // "Agents 12": the window has no status row to count them. Grouped by space, no
  // "Needs you" group says how many need you, so the heading does.
  agentsTitle(t) {
    const list = agents();
    const needs = groupedBySpace() ? list.filter(a => a.status === "blocked").length : 0;
    return h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(String(list.length))))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }

  heading(t, title) {
    return h_flex().h(30).flex_none().px(8).items_center().justify_between()
      .text_size(11.5).font_medium().text_color(t.dim).child(title);
  }

  footer(t, narrow) {
    const machine = spaces().find(s => s.active)?.machine ?? null;
    const label = machine ?? "This computer";
    const openMachines = () => openOverlay({ mod: "sheet-side", kind: "popup", width: 220, height: 320,
      props: { menu: "machines" } });
    const openTools = () => openOverlay({ mod: "tools-menu", kind: "popup", width: 320, height: 580 });
    const settings = this.button(t, "sheet-settings", "settings", "Settings", () => run("app.settings"))
      .relative().when(Boolean(updates().app.ready), el => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));
    if (narrow) return h_flex().size_full().items_center().justify_center()
      .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines).w(22))
      .child(this.button(t, "sheet-tools", "layers", "工作台工具箱", openTools).w(22))
      .child(settings.w(22));

    // A hairline like the one over Agents: a long list ends here instead of running into the footer.
    return h_flex().size_full().px(8).gap(4).items_center().border_t(1).border_color(t.border)
      .child(h_flex().id("sheet-machines").h(28).flex_1().min_w(0).px(8).gap(8).items_center().rounded(7)
        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(openMachines)
        .child(icon(machine ? "server" : "monitor", 15))
        .child(div().min_w(0).truncate().child(label)).child(icon("chevron-down", 13)))
      .child(h_flex().id("sheet-tools").h(26).px(7).gap(5).flex_none().items_center().rounded(6)
        .bg(t.raised).border_1().border_color(t.border).text_size(11.5).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .tooltip("工作台工具箱 & 快捷键速查")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(openTools)
        .child(icon("layers", 13))
        .child("工具箱"))
      .child(settings);
  }

  revealSpace() {
    if (this.spaces.activeAt >= 0) this.scroll.scroll_to_item(this.spaces.activeAt);
  }

  cancelSpaceDrag(cx, commitAgent = false) {
    let dirty = false;
    if (this.spaces.pressed !== null) {
      this.spaces.pressed = this.spaces.over = null;
      this.spaces.spaceDragStart = null;
      this.spaces.spaceDragging = false;
      dirty = true;
    }
    if (this.spaces.dragAgent !== null) {
      if (commitAgent && this.spaces.finishAgentDrag()) dirty = true;
      else {
        this.spaces.dragAgent = this.spaces.overAgent = null;
        this.spaces.overAgentPos = null;
        this.spaces.agentDragStart = null;
        this.spaces.agentDragging = false;
        dirty = true;
      }
    }
    if (dirty) cx.notify();
  }

  clearFilter(cx) {
    this.filterQuery = "";
    this.statusFilter = null;
    this.navIndex = -1;
    this.filterInput.set_value("");
    cx.notify();
  }

  statusFilterBar(t) {
    const c = this.spaces?.statusCounts ?? { blocked: 0, working: 0, done: 0 };
    if (!this.statusFilter && c.blocked === 0 && c.working === 0 && c.done === 0) return null;
    const pills = [
      { key: null, label: "All", count: null, color: t.foreground, bg: t.selected },
      ...(c.blocked > 0 || this.statusFilter === "blocked"
        ? [{ key: "blocked", label: "Needs you", count: c.blocked, color: t.blocked, bg: t.blocked + "22" }] : []),
      ...(c.working > 0 || this.statusFilter === "working"
        ? [{ key: "working", label: "Working", count: c.working, color: t.working, bg: t.working + "22" }] : []),
      ...(c.done > 0 || this.statusFilter === "done"
        ? [{ key: "done", label: "Done", count: c.done, color: t.done, bg: t.done + "22" }] : []),
    ];
    return h_flex().id("spaces-status-pills").mx(8).mb(6).gap(4).flex_none().items_center().flex_wrap()
      .children(pills.map((p) => {
        const active = this.statusFilter === p.key;
        const text = p.count !== null ? `${p.label} ${p.count}` : p.label;
        return h_flex()
          .id(`status-pill-${p.key ?? "all"}`)
          .h(21)
          .px(7)
          .rounded_full()
          .items_center()
          .cursor_pointer()
          .text_size(11)
          .when(active, el => el.font_medium().bg(p.bg).text_color(p.color).border_1().border_color(p.color + "55"))
          .when(!active, el => el.bg(t.hover).text_color(t.muted).hover(s => s.bg(t.selected).text_color(t.foreground)))
          .on_click((_e, cx) => {
            this.statusFilter = p.key === null ? null : (this.statusFilter === p.key ? null : p.key);
            this.navIndex = this.filterQuery || this.statusFilter ? 0 : -1;
            cx.notify();
          })
          .child(text);
      }));
  }

  handoffBanners(t, narrow) {
    const jobs = this.spaces?.handoffs?.activeJobs() ?? [];
    if (!jobs.length || narrow) return [];
    return jobs.map((job) => h_flex().id(`ho-job-${job.id}`).mx(8).mb(5).px(8).py(5).gap(7).flex_none().items_center()
      .rounded(7).bg(t.selected).border_1().border_color(t.accent + "55")
      .child(icon("spinner", 12).text_color(t.accent).spin(900))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).tooltip(job.detail).child(job.detail))
      .child(div().id(`ho-cancel-${job.id}`).px(6).py(2).rounded(5).flex_none().text_size(10.5).font_medium()
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click((_e, cx) => { cx.stop_propagation(); this.spaces.handoffs.cancel(job.id, cx); })
        .child("Cancel")));
  }

  blockedBanner(t, narrow) {
    const q = this.spaces?.blockedQueue ?? [];
    if (!q.length) return null;
    const next = this.spaces.nextBlockedTarget()?.item ?? q[0];
    const label = q.length === 1 ? `Needs you · ${next.title}` : `${q.length} need you · ${next.title}`;
    const tip = [next.spaceName, next.parentTitle ? `${next.parentTitle} › ${next.title}` : next.title, next.snippet].filter(Boolean).join(" · ");
    const jump = (_e, cx) => { this.spaces.jumpNextBlocked(); cx.notify(); };
    if (narrow) {
      return h_flex().id("blocked-queue-rail").w(28).h(22).mx("auto").mb(4).flex_none().items_center().justify_center()
        .rounded(6).bg(t.blocked + "26").text_color(t.blocked).text_size(11).font_bold().cursor_pointer()
        .hover(s => s.bg(t.blocked + "3d")).tooltip(tip || label).on_click(jump).child(`!${q.length}`);
    }
    return h_flex().id("blocked-queue-banner").mx(8).mb(6).px(8).py(5).gap(7).flex_none().items_center()
      .rounded(7).bg(t.blocked + "1a").border_1().border_color(t.blocked + "4d").cursor_pointer()
      .hover(s => s.bg(t.blocked + "28")).tooltip(tip || label).on_click(jump)
      .child(h_flex().h(17).px(5).flex_none().items_center().justify_center().rounded_full()
        .bg(t.blocked).text_color(t.background).text_size(10.5).font_bold().child(String(q.length)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(11.5).font_medium().text_color(t.foreground).child(label))
        .when(Boolean(next.snippet), el => el.child(div().truncate().text_size(10.8).text_color(t.blocked).child(next.snippet))))
      .child(div().flex_none().text_size(11).font_medium().text_color(t.blocked).child(q.length > 1 ? "Next →" : "Jump →"));
  }

  spaceList(t, narrow, mac, width) {
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const allSpaces = spaces();
    const spaceRows = this.spaces.rows(t, narrow, allSpaces, narrow ? "" : this.filterQuery, narrow ? -1 : this.navIndex, narrow ? null : this.statusFilter);
    const statusBar = narrow ? null : this.statusFilterBar(t);
    const active = allSpaces.find(s => s.active)?.id;
    if (active !== this.revealed || this.spaces.activeAt !== this.revealedAt || this.narrow !== narrow) {
      this.revealed = active;
      this.revealedAt = this.spaces.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }
    return v_flex().size_full().min_h(0).text_size(13.5)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx, true);
      })
      .on_key_down((e, cx) => {
        if ((e.modifiers?.control || e.modifiers?.platform) && e.key === "f") {
          this.filterInput.focus();
          cx.stop_propagation();
          return;
        }
        const hasActiveFilter = this.filterFocused || Boolean(this.filterQuery) || Boolean(this.statusFilter) || this.navIndex >= 0;
        if (!hasActiveFilter) return;
        const count = this.spaces.navTargets.length;
        if (e.key === "escape" && (this.filterFocused || this.filterQuery || this.statusFilter || this.navIndex >= 0)) {
          this.clearFilter(cx);
          cx.stop_propagation();
        } else if (e.key === "down" && count > 0) {
          this.navIndex = this.navIndex < 0 ? 0 : (this.navIndex + 1) % count;
          const rowIdx = this.spaces.navTargets[this.navIndex]?.rowIdx;
          if (typeof rowIdx === "number" && rowIdx >= 0) this.scroll.scroll_to_item(rowIdx);
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "up" && count > 0) {
          this.navIndex = this.navIndex <= 0 ? count - 1 : this.navIndex - 1;
          const rowIdx = this.spaces.navTargets[this.navIndex]?.rowIdx;
          if (typeof rowIdx === "number" && rowIdx >= 0) this.scroll.scroll_to_item(rowIdx);
          cx.stop_propagation();
          cx.notify();
        } else if (!this.filterQuery && (e.key === "left" || e.key === "right") && this.navIndex >= 0) {
          const target = this.spaces.navTargets[this.navIndex];
          if (target?.kind === "space") {
            this.spaces.setSpaceFolded(target.id, e.key === "left");
            cx.stop_propagation();
            cx.notify();
          }
        }
      })
      .when(searchRow, el => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, width))))
      .when(narrow && mac && window()?.titlebar === "none" && !window()?.fullscreen, el => el.child(
        h_flex().h(28).flex_none().items_center().justify_center().mt(2)
          .child(this.button(t, "sheet-rail-expand", "chevron-right", "Expand sidebar", toggleSidebar)),
      ))
      .child(this.heading(t, narrow ? "" : "Spaces").mt(1).mx(narrow ? 0 : 8)
        .when(narrow, el => el.justify_center().px(0))
        .child(this.button(t, "sheet-new-space", "plus", "New space", () => openOverlay({
          mod: "sheet-side-tree",
          kind: "dialog",
          width: 520,
          height: 556,
          props: { menu: "new-space", machine: spaces().find(s => s.active)?.machine ?? null },
        }))))
      .when(!narrow, el => el.child(
        h_flex().id("spaces-tree-filter").h(30).mx(8).mb(statusBar ? 5 : 7).px(8).gap(6).flex_none().items_center()
          .rounded(7).bg(t.hover).border_1().border_color(this.filterFocused ? t.accent : t.border)
          .tooltip(`Quick filter by space, agent, or status (blocked / working / done) · ${mac ? "⌘F" : "Ctrl+F"} to focus, ↑↓ & Enter to jump, ←→ to fold space, Esc to clear`)
          .child(icon("search", 13).text_color(this.filterFocused || this.filterQuery || this.statusFilter ? t.accent : t.dim))
          .child(div().flex_1().min_w(0).child(Input.new(this.filterInput).h(24).w_full().text_size(12.5).text_color(t.foreground)))
          .when(!this.filterQuery && !this.statusFilter, hint => hint.child(
            div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.dim).flex_none().child(mac ? "⌘F" : "Ctrl F"),
          ))
          .when(Boolean(this.filterQuery) || Boolean(this.statusFilter), clr => clr
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child(`${this.spaces.navTargets.length}`))
            .child(div().id("spaces-tree-filter-clear").px(4).py(1).rounded(4).text_size(12).text_color(t.dim).cursor_pointer()
              .hover(s => s.bg(t.selected).text_color(t.foreground))
              .tooltip("Clear filter (Esc)")
              .on_click((_e, cx) => this.clearFilter(cx))
              .child("×"))),
      ))
      .when(Boolean(statusBar), el => el.child(statusBar))
      .when(Boolean(this.spaces.notice) && !narrow, el => el.child(
        div().mx(8).mb(4).px(8).py(4).rounded(6).flex_none().bg(t.selected).text_size(11).text_color(t.foreground).truncate().child(this.spaces.notice),
      ))
      .children(this.handoffBanners(t, narrow))
      .when(Boolean(this.spaces.blockedQueue?.length), el => el.child(this.blockedBanner(t, narrow)))
      .child(v_flex().id("sheet-spaces").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.spaces.activeAt < 0) return;
          this.revealSpace();
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx, true))
        .children(spaceRows));
  }

  agentList(t, narrow) {
    const grouped = groupedBySpace();
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "clock",
      `Sort agents: ${grouped ? "Grouped by space" : "Priority"}`,
      () => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }));
    return v_flex().size_full().min_h(0).text_size(13.5)
      .when(!narrow, el => el.child(this.heading(t, this.agentsTitle(t)).mx(8).mt(6).child(sort)))
      .when(!narrow && agents().length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))
      .when(narrow, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("sheet-agents-expand").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .on_click(toggleSidebar).child("»"))));
  }

  render() {
    const t = theme();
    if (this.newSpace) return this.newSpace.render(t);
    if (this.menu) return this.menu.render(t);
    const root = layout();
    const node = findNode(root, SIDEBAR.id);
    const width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    if (this.part === "top") rememberWidth(root, node);
    switch (this.part) {
      case "top": return this.top(t, narrow, window()?.platform === "macos", width);
      case "foot": return this.footer(t, narrow);
      case "agents": return this.agents ? this.agentList(t, narrow) : div().size_full();
      default: return this.spaces ? this.spaceList(t, narrow, window()?.platform === "macos", width) : div().size_full();
    }
  }
}

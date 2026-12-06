// The welcome and "What's new" window of the herdsidian mod. Notes (main.js) starts it when props().release is set:
// { page: "welcome" } or { page: "notes", versions }. It reads one file (the mod's CHANGELOG.md), writes no store,
// and closes itself on the X, the main button and Esc (a "window" overlay has no Esc of its own).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, keys, shared, closeOverlay, props, readTextFile, appHome } from "herdr";
import { tokens, RADIUS } from "./tokens.js";
import { keycap } from "./ui.js";
import { iconButton } from "./icon-button.js";
import { parseChangelog, notesFor } from "./changelog.js";
import { welcomeCards } from "./welcome.js";

const REFOCUS_MS = 600; // Herdr may take the keyboard back right after the window opens

export class ReleaseWindow {
  constructor(cx) {
    const release = props()?.release ?? {};
    this.page = release.page === "notes" ? "notes" : "welcome";
    this.versions = Array.isArray(release.versions) ? release.versions : [];
    // The overlay id is kept at open: props may no longer name it later.
    this.overlay = props()?.overlay;
    this.entries = null; // null until the notes are read
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(REFOCUS_MS, () => { if (!this.dead) this.handle.focus(); });
    if (this.page === "notes") this.load(cx);
  }

  closed() { this.dead = true; }

  close() {
    closeOverlay(this.overlay);
  }

  load(cx) {
    cx.spawn(async (cx) => {
      let entries = [];
      try {
        const text = await readTextFile(`${appHome()}/mods/herdsidian/CHANGELOG.md`);
        entries = notesFor(parseChangelog(text), this.versions);
      } catch {}
      this.entries = entries;
      cx.notify();
    });
  }

  key(e, cx) {
    if (e.key !== "escape") return;
    this.close();
    cx.stop_propagation();
  }

  card(id, k, ...children) {
    return v_flex().id(id).gap(6).p(12).rounded(RADIUS.card).border_1().border_color(k.line).bg(k.pill).children(children.filter(Boolean));
  }

  title(text, t) {
    return div().text_size(13).font_weight(600).text_color(t.foreground).child(text);
  }

  welcome(t, k) {
    const cards = welcomeCards({ bindings: keys(), layoutName: shared("layout") });
    return cards.map((c) => this.card(`welcome-card-${c.id}`, k, this.title(c.title, t),
      c.text ? div().text_size(12.5).text_color(t.muted).child(c.text) : null,
      ...(c.lines ?? []).map((l) => (c.id === "tabs" ? this.tabLine(l, t) : this.keyLine(l, t))).filter(Boolean)));
  }

  tabLine(l, t) {
    return h_flex().id(`welcome-tab-${l.id}`).gap(10).items_start()
      .child(svg(`mods/workspace-chrome/${l.icon}.svg`).size(14).flex_none().text_color(t.muted))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(8).items_center().child(div().text_size(12.5).font_weight(600).text_color(t.foreground).child(l.label)).when(l.key, (el) => el.child(keycap(t, l.key))))
        .child(div().text_size(12).text_color(t.muted).child(l.text)));
  }

  keyLine(l, t) {
    return h_flex().id(`welcome-key-${l.id}`).gap(10).items_center()
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(l.label))
      .when(l.key, (el) => el.child(keycap(t, l.key)));
  }

  notes(t, k) {
    if (this.entries === null) return [];
    if (!this.entries.length) return [div().id("notes-empty").text_size(12.5).text_color(t.muted).child(`No notes for ${this.versions[0]}.`)];
    return this.entries.map((entry) => v_flex().gap(8)
      .child(div().id(`notes-version-${entry.version}`).text_size(15).font_weight(600).text_color(t.foreground).child(entry.version))
      .children(entry.news.map((n, i) => this.card(`notes-new-${entry.version}-${i}`, k,
        div().text_size(12.5).font_weight(600).text_color(t.foreground).child(n.headline),
        n.detail ? div().text_size(12).text_color(t.muted).child(n.detail) : null).gap(4)))
      .when(entry.fixed.length > 0, (el) => el.child(v_flex().id(`notes-fixed-${entry.version}`).gap(4)
        .child(div().text_size(12.5).font_weight(600).text_color(t.foreground).child("Fixed"))
        .children(entry.fixed.map((f) => div().text_size(12).text_color(t.muted).child(f)))))
      .children(entry.items.map((item, i) => div().id(`notes-item-${entry.version}-${i}`).text_size(12).text_color(t.muted).child(item))));
  }

  render() {
    const t = theme();
    const k = tokens(t);
    const welcome = this.page === "welcome";
    // A control stops its mouse-down so the window does not start a drag or lose focus.
    const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const done = stop(h_flex().id("release-done").h(32).px(14).flex_none().items_center().rounded(RADIUS.control)
      .bg(t.solid).text_color(t.solid_foreground).text_size(12.5).cursor_pointer().hover((s) => s.opacity(0.88))
      .on_click(() => this.close()).child(welcome ? "Got it" : "Close"));
    return v_flex().id("release-window").size_full().min_h(0).track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .p(18).gap(12).rounded(RADIUS.overlay).bg(t.popover).text_size(13)
      .child(h_flex().items_center().gap(8)
        .child(div().id("release-title").flex_1().text_size(16).font_weight(600).text_color(t.foreground).child(welcome ? "Welcome to Herdsidian" : "What's new in Herdsidian"))
        .child(stop(iconButton("release-close", t, "x", "Close", () => this.close()))))
      .child(v_flex().id("release-body").flex_1().min_h(0).overflow_y_scrollbar().gap(10)
        .children(welcome ? this.welcome(t, k) : this.notes(t, k)))
      .child(h_flex().justify_end().child(done));
  }
}

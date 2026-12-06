// files-plus: the shipped `files` panel + a right-click menu on every row.
// Rows: file / folder. Empty area or header: the current root folder.
// The menu is this same mod opened as a popup/dialog with props { menu: target, mode }.
// mode: "menu" (default) | "agents" (pick an agent) | "input" (rename / new) | "confirm" (trash)
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, exec, knownAgents, notify, openOverlay, props, run, setShared, shared, theme, window } from "herdr";
import Files from "./files.js";

const CMD = "files-plus.cmd";
const AUTO_APPROVE_KEY = "spacesTree.autoApprove";
const AUTO_FLAGS = {
  antigravity: "--dangerously-skip-permissions",
  claude: "--dangerously-skip-permissions",
  codex: "--dangerously-bypass-approvals-and-sandbox",
  gemini: "--yolo",
};
const withAutoApprove = (argv, key) => {
  const s = shared(AUTO_APPROVE_KEY);
  const enabled = typeof s === "boolean" ? s : localStorage.getItem(AUTO_APPROVE_KEY) !== "false";
  if (!Array.isArray(argv) || !argv.length) return argv;
  const k = (key || "").toLowerCase();
  const cmd = String(argv[0]).toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "");
  const tool = k === "agy" || cmd === "agy" ? "antigravity"
    : k === "claude-code" || cmd === "claude" ? "claude"
    : cmd === "codex" ? "codex" : cmd === "gemini" ? "gemini" : k;
  const flag = AUTO_FLAGS[tool];
  if (!flag) return [...argv];
  if (!enabled) return argv.filter(x => x !== flag);
  return argv.includes(flag) ? [...argv] : [...argv, flag];
};
const TOTAL = 5000;
const WEB = new Set(["html", "htm", "xhtml", "svg"]);
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const parent = (p) => p.replace(/[\\/][^\\/]*$/, "") || "/";
const ICON = {
  open: "file-text", browser: "monitor", reveal: "folder", code: "square-pen", terminal: "terminal",
  "new-file": "plus", "new-folder": "folder-plus", rename: "square-pen",
  "copy-path": "layers", "copy-rel": "layers", "copy-name": "layers",
  agent: "panel-right", refresh: "spinner", collapse: "minus", trash: "archive",
};

// target: { kind: "file" | "dir" | "root", path (relative, "" for root), name, root, on }
const absOf = (t) => (t.path ? under(t.root, t.path) : t.root);
const dirOf = (t) => (t.kind === "file" ? parent(absOf(t)) : absOf(t));

function build(t, platform) {
  const local = !t.on, root = t.kind === "root";
  const fm = platform === "macos" ? "Finder" : platform === "windows" ? "Explorer" : "file manager";
  const web = t.kind === "file" && WEB.has(t.name.split(".").pop().toLowerCase());
  const g = [];
  if (local && t.kind === "file") g.push(web ? [["browser", "Open in browser"], ["open", "Open with default app"]] : [["open", "Open with default app"]]);
  const where = [];
  if (local) where.push(["reveal", `Reveal in ${fm}`], ["code", "Open in VS Code"]);
  where.push(["terminal", "Open terminal here"], ["agent", "Send to agent…"]);
  g.push(where);
  g.push(root ? [["new-file", "New file…"], ["new-folder", "New folder…"]]
    : [["new-file", "New file…"], ["new-folder", "New folder…"], ["rename", "Rename…"]]);
  g.push(root ? [["copy-path", "Copy folder path"]]
    : [["copy-path", "Copy path"], ["copy-rel", "Copy relative path"], ["copy-name", "Copy name"]]);
  if (root) g.push([["refresh", "Refresh"], ["collapse", "Collapse all"]]);
  if (local && !root) g.push([["trash", platform === "windows" ? "Move to Recycle Bin" : "Move to Trash"]]);
  return g;
}
const flat = (g) => g.flat().map(([id, label]) => ({ id, label }));
const heightOf = (g) => 10 + g.flat().length * 31 + (g.length - 1) * 9;

function command(id, abs, platform) {
  const mac = platform === "macos", win = platform === "windows";
  const page = ["python3", ["-c", "import webbrowser,pathlib,sys;sys.exit(0 if webbrowser.open(pathlib.Path(sys.argv[1]).as_uri()) else 1)", abs]];
  switch (id) {
    case "open": return mac ? ["open", [abs]] : win ? ["cmd", ["/c", "start", "", abs]] : ["xdg-open", [abs]];
    case "browser": return win ? ["cmd", ["/c", "start", "", abs]] : mac ? page : ["xdg-open", [abs]];
    case "reveal": return mac ? ["open", ["-R", abs]] : win ? ["explorer", [`/select,${abs.replace(/\//g, "\\")}`]] : ["xdg-open", [parent(abs)]];
    case "code": return mac ? ["open", ["-a", "Visual Studio Code", abs]] : win ? ["cmd", ["/c", "code", abs]] : ["code", [abs]];
    case "trash": {
      if (mac) return ["osascript", ["-e", "on run argv", "-e", "tell application \"Finder\" to delete (POSIX file (item 1 of argv) as alias)", "-e", "end run", abs]];
      if (!win) return ["gio", ["trash", abs]];
      const p = abs.replace(/'/g, "''");
      const vb = "[Microsoft.VisualBasic.FileIO.FileSystem]";
      return ["powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName Microsoft.VisualBasic; $p='${p}'; if (Test-Path -LiteralPath $p -PathType Container) { ${vb}::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } else { ${vb}::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') }`]];
    }
  }
}

// Shell ops for rename / new; exit 17 means the name is taken.
const EXISTS = 17;
const SH = {
  rename: '[ -e "$2" ] && exit 17; mv -- "$1" "$2"',
  "new-file": '[ -e "$1" ] && exit 17; : > "$1"',
  "new-folder": '[ -e "$1" ] && exit 17; mkdir -- "$1"',
};
const refresh = () => setShared(CMD, { n: Date.now(), type: "refresh" });

export default class FilesPlus extends Files {
  init(p, cx) {
    this.target = props()?.menu;
    if (this.target) {
      const t = this.target;
      this.mode = props().mode ?? "menu";
      this.at = 0;
      this.focus = cx.focus_handle();
      if (this.mode === "input") {
        const op = props().op, start = op === "rename" ? t.name : "";
        this.text = start;
        this.input = InputState.new({ value: start });
        const dot = start.lastIndexOf(".");
        if (start) this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : start.length });
        this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.err = null; cx.notify(); });
        this.input.on("submit", (_e, cx) => this.submit(cx));
        this.inputFocused = true;
        this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
        this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
        this.input.focus();
        cx.timer.after(300, () => this.input.focus());
      } else {
        this.focus.focus();
      }
      if (this.mode === "agents") {
        this.agentList = null;
        cx.spawn(async (cx) => {
          try { this.agentList = (await knownAgents({ on: t.on })).filter((a) => a.agent && a.installed); }
          catch { this.agentList = []; }
          cx.notify();
        });
      }
      return;
    }
    this.cmdSeen = shared(CMD)?.n;
    super.init(p, cx);
  }

  // ---- panel side -------------------------------------------------------
  menuFor(entry) {
    if (!this.root) return;
    const target = entry
      ? { kind: entry.dir ? "dir" : "file", path: entry.path, name: entry.name, root: this.root, on: this.on }
      : { kind: "root", path: "", name: this.root.split(/[\\/]/).pop(), root: this.root, on: this.on };
    openOverlay({ mod: "files-plus", kind: "popup", width: 224, height: heightOf(build(target, window()?.platform)), props: { menu: target } });
  }

  poll(cx) {
    const c = shared(CMD);
    if (!c || c.n === this.cmdSeen) return;
    this.cmdSeen = c.n;
    if (c.type === "collapse") {
      this.folders = new Set();
      this.entries = new Map(this.entries.has("") ? [["", this.entries.get("")]] : []);
      cx.notify();
    } else if (c.type === "refresh" && this.context) this.context.catchUp = true;
  }

  refreshIfDue(cx) {
    this.poll(cx);
    super.refreshIfDue(cx);
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menuFor({ path, name: entry.name, dir: entry.dir }); })
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (this.target) return this.renderOverlay(cx);
    const panel = super.render(cx);
    if (this.file) return panel; // the preview editor keeps its own right-click
    return v_flex().id("files-plus").size_full().min_h(0).on_mouse_down("right", () => this.menuFor(null)).child(panel);
  }

  // ---- overlay side -----------------------------------------------------
  close() { closeOverlay(props().overlay); }

  open(extra, spec) {
    this.close();
    openOverlay({ mod: "files-plus", props: { menu: this.target, ...extra }, ...spec });
  }

  choose(i, cx) {
    const t = this.target, item = flat(build(t, window()?.platform))[i];
    if (!item) return;
    const platform = window()?.platform, abs = absOf(t);
    const copy = (text, what) => { cx.write_to_clipboard(text); notify({ title: `Copied ${what}`, body: text, level: "success", timeout: 1500 }); };
    switch (item.id) {
      case "copy-path": copy(abs, "path"); return this.close();
      case "copy-rel": copy(t.path, "relative path"); return this.close();
      case "copy-name": copy(t.name, "name"); return this.close();
      case "refresh": case "collapse": setShared(CMD, { n: Date.now(), type: item.id }); return this.close();
      case "terminal":
        run("tab.new", { folder: dirOf(t), focus: true });
        return this.close();
      case "agent": return this.open({ mode: "agents" }, { kind: "popup", width: 232, height: 262 });
      case "new-file": case "new-folder": case "rename":
        return this.open({ mode: "input", op: item.id }, { kind: "dialog", width: 420, height: 196 });
      case "trash": return this.open({ mode: "confirm" }, { kind: "dialog", width: 420, height: 176 });
    }
    const [program, args] = command(item.id, abs, platform);
    cx.spawn(async () => {
      try {
        const r = await exec(program, args);
        if (r.code !== 0 && !(item.id === "reveal" && platform === "windows"))
          notify({ title: item.id === "code" ? "VS Code not found" : "Could not open", body: (r.stderr || abs).trim().slice(0, 160), level: "error" });
      } catch (e) {
        notify({ title: "Could not open", body: String(e).slice(0, 160), level: "error" });
      } finally { this.close(); }
    });
  }

  sendTo(agent) {
    const t = this.target, abs = absOf(t);
    run("tab.new", {
      name: `${agent.name}: ${t.name}`, folder: dirOf(t), argv: withAutoApprove(agent.run, agent.key), focus: true,
      task: `请查看${t.kind === "file" ? "这个文件" : "这个文件夹"}：${abs}`,
    });
    this.close();
  }

  submit(cx) {
    const t = this.target, op = props().op, name = (this.text ?? "").trim();
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) { this.err = "Enter a name without slashes"; return cx.notify(); }
    if (op === "rename" && name === t.name) return this.close();
    if (this.busy) return;
    this.busy = true;
    const target = `${op === "rename" ? parent(absOf(t)) : dirOf(t)}/${name}`;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", SH[op], "files-plus", ...(op === "rename" ? [absOf(t), target] : [target])], { on: t.on });
        if (r.code === EXISTS) this.err = `“${name}” already exists`;
        else if (r.code !== 0) this.err = (r.stderr || "Failed").trim().slice(0, 120);
        else { refresh(); this.close(); }
      } catch (e) { this.err = String(e).slice(0, 120); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  trash(cx) {
    const t = this.target, [program, args] = command("trash", absOf(t), window()?.platform);
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(program, args);
        if (r.code !== 0) this.err = (r.stderr || "Could not move to Trash").trim().slice(0, 140);
        else { notify({ title: "Moved to Trash", body: t.name, level: "success", timeout: 2000 }); refresh(); this.close(); }
      } catch (e) { this.err = String(e).slice(0, 140); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  renderOverlay(cx) {
    return this.mode === "input" ? this.renderInput(cx) : this.mode === "confirm" ? this.renderConfirm(cx)
      : this.mode === "agents" ? this.renderAgents(cx) : this.renderMenu(cx);
  }

  row(t, id, i, icon, label, onClick, danger) {
    return h_flex().id(id).h(31).px(8).gap(9).rounded(7).items_center().text_color(danger ? t.ansi1 : t.foreground)
      .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click(onClick)
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14).flex_none().text_color(danger ? t.ansi1 : t.muted))
      .child(div().flex_1().min_w(0).truncate().child(label));
  }

  nav(size, onEnter) {
    return (e, cx) => {
      if (e.key === "down") this.at = (this.at + 1) % size;
      else if (e.key === "up") this.at = (this.at + size - 1) % size;
      else if (e.key === "enter") onEnter(this.at, cx);
      else if (e.key === "escape") this.close();
      else return;
      cx.notify();
    };
  }

  renderMenu(cx) {
    const t = theme(), groups = build(this.target, window()?.platform), size = flat(groups).length;
    let n = 0;
    return v_flex().id("files-plus-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down(this.nav(size, (i, cx) => this.choose(i, cx)))
      .children(groups.map((g, gi) => v_flex()
        .when(gi > 0, el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .children(g.map(([id, label]) => {
          const i = n++;
          return this.row(t, `fp-${id}`, i, ICON[id], label, (_e, cx) => this.choose(i, cx), id === "trash");
        }))));
  }

  renderAgents(cx) {
    const t = theme(), list = this.agentList;
    const body = list === null ? [div().p(10).text_color(t.dim).child("Loading agents…")]
      : list.length === 0 ? [div().p(10).text_color(t.dim).child("No installed agents found")]
      : list.map((a, i) => this.row(t, `fa-${a.key}`, i, "terminal", a.name, () => this.sendTo(a)));
    return v_flex().id("files-plus-agents").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down(this.nav(Math.max(1, list?.length ?? 1), (i) => list?.[i] && this.sendTo(list[i])))
      .child(div().px(8).pt(4).pb(6).text_size(11.5).text_color(t.dim).truncate().child(`Send “${this.target.name}” to…`))
      .child(v_flex().id("fa-list").flex_1().min_h(0).overflow_y_scrollbar().children(body));
  }

  button(t, id, text, kind, action) {
    const bg = kind === "danger" ? t.ansi1 : kind === "primary" ? t.solid : t.raised;
    const fg = kind === "danger" ? t.background : kind === "primary" ? t.solid_foreground : t.foreground;
    return h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(kind === "plain" ? t.input : bg)
      .bg(bg).text_color(fg).text_size(12.5).font_medium().cursor_pointer().hover(s => s.opacity(0.88)).on_click(action).child(text);
  }

  renderInput(cx) {
    const t = theme(), op = props().op, t0 = this.target;
    const title = op === "rename" ? `Rename “${t0.name}”` : op === "new-file" ? "New file" : "New folder";
    const where = op === "rename" ? null : `in ${dirOf(t0)}`;
    return v_flex().id("files-plus-input").track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(title))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(14).pb(7).text_size(11.5).text_color(t.dim).truncate().child(where ?? "New name"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(this.err ? t.ansi1 : this.inputFocused ? t.accent : t.input)
        .bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(div().h(18).pt(5).text_size(11.5).text_color(t.ansi1).child(this.err ?? ""))
      .child(h_flex().pt(8).gap(8).justify_end()
        .child(this.button(t, "fp-cancel", "Cancel", "plain", () => this.close()))
        .child(this.button(t, "fp-ok", op === "rename" ? "Rename" : "Create", "primary", (_e, cx) => this.submit(cx))));
  }

  renderConfirm(cx) {
    const t = theme(), t0 = this.target;
    return v_flex().id("files-plus-confirm").track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.trash(cx);
        else if (e.key === "escape") this.close();
        else return;
        cx.stop_propagation();
      })
      .w_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(`Move “${t0.name}” to Trash?`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(12.5).text_color(t.muted).child(absOf(t0)))
      .child(div().text_size(12).text_color(this.err ? t.ansi1 : t.dim).child(this.err ?? (t0.kind === "dir" ? "The folder and everything in it will be moved. You can restore it from the Trash." : "You can restore it from the Trash.")))
      .child(h_flex().pt(6).gap(8).justify_end()
        .child(this.button(t, "fp-no", "Cancel", "plain", () => this.close()))
        .child(this.button(t, "fp-yes", "Move to Trash", "danger", (_e, cx) => this.trash(cx))));
  }
}

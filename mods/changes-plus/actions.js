// Overlay actions for changes-plus: file context menu, Send diff to agent dialog, and discard confirm.
import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, closeOverlay, exec, hc, knownAgents, notify, openOverlay, panes, props, readTextFile, run, setShared, shared, spaces, theme, window, writeTextFile } from "herdr";

const REFRESH_KEY = "changes-plus.refresh";
const NOTES_KEY = "changes-plus.notes";
const AUTO_APPROVE_KEY = "spacesTree.autoApprove";
const KNOWN_AGENTS = "new-menu.agents";
const AUTO_FLAGS = {
  antigravity: "--dangerously-skip-permissions",
  claude: "--dangerously-skip-permissions",
  codex: "--dangerously-bypass-approvals-and-sandbox",
  gemini: "--yolo",
};

function withAutoApprove(argv, key) {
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
}

const icon = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

async function loadFileDiff(file) {
  const { path, fresh, root, on, hasHead } = file;
  if (fresh || (!hasHead && file.status === "A")) {
    const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
    if (!text) return "";
    return text.length > 6000 ? `${text.slice(0, 6000)}\n… (truncated)` : text;
  }
  const r = await exec("git", ["--no-optional-locks", "diff", ...(hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-color", "--", path], { cwd: root, on });
  return r.code === 0 ? r.stdout : "";
}

function runningTargets(root) {
  const spMap = new Map(spaces().map(s => [s.id, s]));
  const paneMap = new Map(panes().map(p => [p.pane, p]));
  const rank = { idle: 0, done: 1, blocked: 2, working: 3 };
  return agents().map(a => {
    const p = paneMap.get(a.pane);
    const sameRepo = Boolean(root && p?.cwd && (p.cwd === root || p.cwd.startsWith(root + "/")));
    const label = a.pane_name || (a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : null) || a.program?.name || a.address;
    return {
      kind: "running",
      key: `run:${a.address}`,
      address: a.address,
      pane: a.pane,
      spaceName: spMap.get(a.space)?.name ?? a.space_name ?? "",
      sameRepo,
      label,
      icon: a.program?.icon || null,
      tint: Boolean(a.program?.tint),
      status: a.status || "idle",
    };
  }).sort((a, b) => Number(b.sameRepo) - Number(a.sameRepo) || (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
}

export class ChangesOverlay {
  constructor(options, cx) {
    this.options = options;
    this.mode = options.mode ?? "menu";
    this.at = 0;
    this.focus = cx.focus_handle();
    this.running = runningTargets(options.file?.root);
    this.installed = [];
    this.selectedKey = this.running[0]?.key ?? null;

    if (this.mode === "send") {
      this.comment = "";
      this.commentFocused = true;
      const rk = options.repoKey ?? (options.file?.root ? `${options.file.on || "local"}::${options.file.root}` : "");
      this.repoKey = rk;
      const storedNotes = rk ? shared(NOTES_KEY)?.[rk] : null;
      this.notes = Array.isArray(options.notes) && options.notes.length ? options.notes : (Array.isArray(storedNotes) ? storedNotes : []);
      this.includeNotes = this.notes.length > 0;
      this.clearNotesAfter = true;
      this.input = InputState.new({ value: "", placeholder: this.notes.length ? "可选：补充整体要求，按 Enter 连同批注发送…" : "可选：输入审查意见或修改要求，按 Enter 发送…" });
      this.input.on("change", (_e, cx) => { this.comment = this.input.value(); cx.notify(); });
      this.input.on("submit", (_e, cx) => this.sendDiff(cx));
      this.input.on("focus", (_e, cx) => { this.commentFocused = true; cx.notify(); });
      this.input.on("blur", (_e, cx) => { this.commentFocused = false; cx.notify(); });
      this.input.focus();
      cx.timer.after(100, () => this.input.focus());

      const where = options.file?.on ?? "";
      this.installed = (shared(KNOWN_AGENTS)?.[where] ?? []).filter(a => a.installed);
      if (!this.selectedKey && this.installed[0]) this.selectedKey = `new:${this.installed[0].key}`;
      cx.spawn(async cx => {
        try {
          const list = await knownAgents({ on: options.file?.on });
          setShared(KNOWN_AGENTS, { ...(shared(KNOWN_AGENTS) ?? {}), [where]: list });
          this.installed = list.filter(a => a.installed);
          if (!this.selectedKey && this.installed[0]) this.selectedKey = `new:${this.installed[0].key}`;
          cx.notify();
        } catch {}
      });
    } else {
      this.focus.focus();
    }
  }

  close() { closeOverlay(props().overlay); }

  menuItems() {
    const f = this.options.file;
    return [
      { id: "send", label: "Send diff to agent…", icon: "panel-right" },
      ...(f.staged ? [{ id: "unstage", label: "Unstage file", icon: "minus", sep: true }] : []),
      ...(f.unstaged || f.fresh ? [{ id: "stage", label: "Stage file", icon: "plus", sep: !f.staged }] : []),
      { id: "copy-path", label: "Copy path", icon: "layers", sep: true },
      { id: "copy-diff", label: "Copy diff", icon: "file-text" },
      { id: "discard", label: f.fresh ? "Move untracked to Trash…" : "Discard changes…", icon: "x", sep: true, danger: true },
    ];
  }

  chooseMenu(i, cx) {
    const item = this.menuItems()[i], f = this.options.file;
    if (!item || !f) return;
    if (item.id === "send") {
      this.close();
      openOverlay({ mod: "changes-plus", kind: "dialog", width: 460, height: 430, props: { menu: true, mode: "send", file: f } });
      return;
    }
    if (item.id === "discard") {
      this.close();
      openOverlay({ mod: "changes-plus", kind: "dialog", width: 420, height: 184, props: { menu: true, mode: "confirm", file: f } });
      return;
    }
    if (item.id === "copy-path") {
      cx.write_to_clipboard(`${f.root}/${f.path}`);
      notify({ title: "Copied path", body: f.path, level: "success", timeout: 1400 });
      return this.close();
    }
    cx.spawn(async () => {
      try {
        if (item.id === "copy-diff") {
          const diff = await loadFileDiff(f);
          cx.write_to_clipboard(diff || f.path);
          notify({ title: "Copied diff", body: f.path, level: "success", timeout: 1400 });
        } else if (item.id === "stage") {
          const r = await exec("git", ["add", "--", f.path], { cwd: f.root, on: f.on });
          if (r.code !== 0) throw new Error(r.stderr);
          setShared(REFRESH_KEY, Date.now());
        } else if (item.id === "unstage") {
          const args = f.hasHead ? ["restore", "--staged", "--", f.path] : ["reset", "HEAD", "--", f.path];
          const r = await exec("git", args, { cwd: f.root, on: f.on });
          if (r.code !== 0) throw new Error(r.stderr);
          setShared(REFRESH_KEY, Date.now());
        }
      } catch (e) {
        notify({ title: "Git action failed", body: String(e).slice(0, 140), level: "error" });
      } finally { this.close(); }
    });
  }

  discard(cx) {
    const f = this.options.file;
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        if (f.fresh) {
          const abs = `${f.root}/${f.path}`;
          const mac = window()?.platform === "macos";
          if (!f.on && mac) {
            const r = await exec("osascript", ["-e", "on run argv", "-e", "tell application \"Finder\" to delete (POSIX file (item 1 of argv) as alias)", "-e", "end run", abs]);
            if (r.code !== 0) throw new Error(r.stderr || "Trash failed");
          } else {
            const r = await exec("git", ["clean", "-f", "--", f.path], { cwd: f.root, on: f.on });
            if (r.code !== 0) throw new Error(r.stderr);
          }
        } else {
          const r = await exec("git", ["checkout", "--", f.path], { cwd: f.root, on: f.on });
          if (r.code !== 0) throw new Error(r.stderr);
        }
        setShared(REFRESH_KEY, Date.now());
        notify({ title: "Discarded changes", body: f.path, level: "success", timeout: 1600 });
        this.close();
      } catch (e) {
        this.err = String(e).slice(0, 140);
        this.busy = false;
        cx.notify();
      }
    });
  }

  allSendTargets() {
    return [
      ...this.running,
      ...this.installed.map(a => ({ kind: "new", key: `new:${a.key}`, agentKey: a.key, label: a.name, icon: a.icon, tint: Boolean(a.tint), run: a.run })),
    ];
  }

  sendDiff(cx) {
    const all = this.allSendTargets();
    const target = all.find(x => x.key === this.selectedKey) ?? all[0];
    const f = this.options.file;
    if (!target || !f || this.busy) return;
    this.busy = true;
    const note = (this.comment ?? "").trim();
    const activeNotes = this.includeNotes ? (this.notes ?? []) : [];
    const fmtLine = (n) => n.startLine ? (n.endLine && n.endLine !== n.startLine ? `L${n.startLine}–L${n.endLine}` : `L${n.startLine}`) : "Diff";
    cx.spawn(async () => {
      try {
        const diff = f.path ? (await loadFileDiff(f)).trim() : "";
        let prompt = activeNotes.length
          ? `[Code Review (${activeNotes.length} inline notes) in ${f.root}]\n`
          : `[Changes review on ${f.path} in ${f.root}]\n`;
        if (note) prompt += `整体要求：${note}\n`;
        if (activeNotes.length) {
          prompt += "\n请逐条处理以下行内批注：\n";
          activeNotes.forEach((n, idx) => {
            prompt += `\n${idx + 1}. \`${n.path}\` (${fmtLine(n)}): ${n.comment}\n`;
            if (n.snippet) prompt += `\`\`\`diff\n${n.snippet}\n\`\`\`\n`;
          });
        }
        if (diff && (!activeNotes.length || !activeNotes.every(n => n.path === f.path))) {
          prompt += `\n[Focused diff: ${f.path}]\n\`\`\`diff\n${diff.slice(0, 1800)}\n\`\`\``;
        } else if (diff && !activeNotes.length) {
          prompt += `\n\`\`\`diff\n${diff.slice(0, 2400)}\n\`\`\``;
        }
        if ((prompt.length > 2200 || diff.length > 2200) && !f.on) {
          const patchPath = `/tmp/herdr-handoffs/review-${Date.now()}.md`;
          await exec("sh", ["-c", 'mkdir -p /tmp/herdr-handoffs', "diff-dir"]).catch(() => {});
          const fullDoc = activeNotes.length
            ? `${prompt}\n\n---\nFull diff of ${f.path || "focused file"}:\n\`\`\`diff\n${diff}\n\`\`\``
            : `${prompt}\n\`\`\`diff\n${diff}\n\`\`\``;
          await writeTextFile(patchPath, fullDoc, null);
          prompt = activeNotes.length
            ? `[Code Review (${activeNotes.length} inline notes) in ${f.root}]${note ? ` 要求：${note}` : ""}\n请读取并按其中的逐行批注修改：${patchPath}`
            : `[Changes review on ${f.path} in ${f.root}]${note ? ` 要求：${note}` : ""}\n改动较多，已写入完整补丁：${patchPath}`;
        }
        if (target.kind === "running") {
          const r = await hc(["send", target.address, prompt]);
          if (r.code !== 0) throw new Error(r.stderr || "hc send failed");
          if (target.pane) run("pane.focus", { pane: target.pane });
        } else {
          const space = spaces().find(s => s.active);
          const tabLabel = activeNotes.length ? `Review (${activeNotes.length})` : `Review: ${f.path.split("/").pop()}`;
          run("tab.new", {
            ...(space ? { space: space.id } : {}),
            folder: f.root,
            name: tabLabel,
            argv: withAutoApprove(target.run, target.agentKey),
            task: prompt,
            focus: true,
          });
        }
        if (activeNotes.length && this.clearNotesAfter && this.repoKey) {
          const next = { ...(shared(NOTES_KEY) ?? {}) };
          delete next[this.repoKey];
          setShared(NOTES_KEY, next);
        }
        notify({ title: activeNotes.length ? `Sent ${activeNotes.length} review notes` : "Sent diff to agent", body: target.label, level: "success", timeout: 1800 });
        this.close();
      } catch (e) {
        this.err = String(e).slice(0, 140);
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme();
    if (this.mode === "send") return this.renderSend(t, cx);
    if (this.mode === "confirm") return this.renderConfirm(t, cx);
    const list = this.menuItems();
    return v_flex().id("changes-plus-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.chooseMenu(this.at, cx);
        else if (e.key === "escape") this.close();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(list.map((it, i) => v_flex()
        .when(it.sep, el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`cp-${it.id}`).h(31).px(8).gap(9).rounded(7).items_center().cursor_pointer()
          .text_color(it.danger ? t.ansi1 : t.foreground)
          .when(i === this.at, el => el.bg(t.selected))
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.chooseMenu(i, cx))
          .child(icon(it.icon, 14).text_color(it.danger ? t.ansi1 : t.muted))
          .child(div().flex_1().truncate().child(it.label)))));
  }

  renderSend(t, cx) {
    const all = this.allSendTargets(), f = this.options.file;
    const selected = all.find(x => x.key === this.selectedKey) ?? all[0];
    const btn = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    const row = (item) => {
      const picked = selected?.key === item.key;
      return h_flex().id(`cs-${item.key}`).h(30).px(8).gap(8).rounded(6).items_center().flex_none().cursor_pointer()
        .when(picked, el => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(!picked, el => el.text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { this.selectedKey = item.key; cx.notify(); })
        .child(item.icon ? (item.tint ? svg(item.icon).size(14).flex_none().text_color(t.muted) : image(item.icon).size(14).flex_none()) : icon("terminal", 14).text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(item.kind === "running", el => el.child(div().text_size(10.5).text_color(item.sameRepo ? t.ansi2 : t.dim).child(item.status)))
        .when(picked, el => el.child(icon("check", 13).text_color(t.accent)));
    };
    return v_flex().id("changes-send-dialog").track_focus(this.focus)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .size_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(this.notes?.length ? `Send ${this.notes.length} review notes` : `Send diff: ${f.path.split("/").pop()}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(11).text_color(t.dim).truncate().child(f.path || f.root))
      .when(Boolean(this.notes?.length), el => el.child(h_flex().gap(10).items_center().px(8).py(5).rounded(7).bg(t.background).border_1().border_color(t.border).text_size(11.5)
        .child(h_flex().id("cs-inc-notes").gap(5).items_center().cursor_pointer()
          .text_color(this.includeNotes ? t.foreground : t.dim)
          .on_click((_e, cx) => { this.includeNotes = !this.includeNotes; cx.notify(); })
          .child(div().size(13).rounded(3).border_1().border_color(this.includeNotes ? t.accent : t.border)
            .when(this.includeNotes, el2 => el2.bg(t.accent)).flex().items_center().justify_center()
            .when(this.includeNotes, b => b.child(icon("check", 9).text_color(t.solid_foreground))))
          .child(`附带 ${this.notes.length} 条行内批注`))
        .child(div().flex_1())
        .when(this.includeNotes, el2 => el2.child(h_flex().id("cs-clr-notes").gap(5).items_center().cursor_pointer()
          .text_color(this.clearNotesAfter ? t.foreground : t.dim)
          .on_click((_e, cx) => { this.clearNotesAfter = !this.clearNotesAfter; cx.notify(); })
          .child(div().size(13).rounded(3).border_1().border_color(this.clearNotesAfter ? t.accent : t.border)
            .when(this.clearNotesAfter, el3 => el3.bg(t.accent)).flex().items_center().justify_center()
            .when(this.clearNotesAfter, b => b.child(icon("check", 9).text_color(t.solid_foreground))))
          .child("发送后清空")))))
      .child(v_flex().flex_1().min_h(0).p(5).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background).overflow_y_scrollbar().mode("hover")
        .when(this.running.length > 0, el => el.child(div().px(6).pt(2).pb(2).text_size(10.5).text_color(t.dim).child("运行中（直接发送）")).children(this.running.map(row)))
        .child(div().px(6).pt(this.running.length ? 6 : 2).pb(2).text_size(10.5).text_color(t.dim).child("新开 Tab 启动"))
        .children(this.installed.map(a => row({ kind: "new", key: `new:${a.key}`, agentKey: a.key, label: a.name, icon: a.icon, tint: Boolean(a.tint), run: a.run }))))
      .child(Input.new(this.input).h(34).px(10).rounded(8).border_1()
        .border_color(this.commentFocused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .when(Boolean(this.err), el => el.child(div().text_size(11.5).text_color(t.ansi1).child(this.err)))
      .child(h_flex().gap(8).justify_end()
        .child(btn("cs-cancel", "Cancel", false, () => this.close()))
        .child(btn("cs-ok", this.busy ? "Sending…" : "Send to agent", true, () => this.sendDiff(cx))));
  }

  renderConfirm(t, cx) {
    const f = this.options.file;
    const btn = (id, text, danger, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
      .border_color(danger ? t.ansi1 : t.input).bg(danger ? t.ansi1 : t.raised)
      .text_color(danger ? t.background : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("changes-discard-confirm").track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.discard(cx);
        else if (e.key === "escape") this.close();
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().truncate().text_size(15).font_semibold().child(f.fresh ? "Move untracked file to Trash?" : "Discard changes?"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(12.5).text_color(t.muted).truncate().child(f.path))
      .child(div().text_size(12).text_color(this.err ? t.ansi1 : t.dim).child(this.err ?? (f.fresh ? "You can restore it from the Trash." : "This reverts unstaged edits back to HEAD.")))
      .child(h_flex().pt(6).gap(8).justify_end()
        .child(btn("cd-no", "Cancel", false, () => this.close()))
        .child(btn("cd-yes", f.fresh ? "Move to Trash" : "Discard", true, () => this.discard(cx))));
  }
}

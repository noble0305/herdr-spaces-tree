// ops-panel: integrated agent-ops / second-brain / repo Markdown preview, interactive checkboxes,
// quick inbox capture, and 1-click Agent brief dispatch.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { appHome, checking, exec, focused, home, notify, openOverlay, panes, props, readTextFile, settings, spaces, theme, watchFolder, window, writeTextFile } from "herdr";
import { OpsDispatchOverlay } from "./dispatch.js";

const MODE_KEY = "opsPanel.mode.v1";

function activeRepoRoot() {
  const sp = spaces().find(s => s.active);
  const f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  return pane?.cwd || f?.cwd || sp?.folder || "";
}

function defaultRoots() {
  const h = home();
  return {
    "agent-ops": `${h}/Documents/project/agent-ops`,
    "second-brain": `${h}/second-brain`,
  };
}

function stripInlineMd(text) {
  return String(text || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

function parseMarkdownBlocks(raw) {
  if (!raw) return [];
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let inCode = false;
  let codeLines = [];
  let codeLang = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^```(.*)$/.exec(line);
    if (fence) {
      if (inCode) {
        blocks.push({ kind: "code", lang: codeLang, text: codeLines.join("\n"), lineIndex: i });
        inCode = false;
        codeLines = [];
        codeLang = "";
      } else {
        inCode = true;
        codeLang = fence[1].trim();
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) continue;
    if (/^---+$/.test(line.trim())) {
      blocks.push({ kind: "hr", lineIndex: i });
      continue;
    }
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (hMatch) {
      blocks.push({ kind: "heading", level: hMatch[1].length, text: stripInlineMd(hMatch[2].trim()), lineIndex: i });
      continue;
    }
    const chkMatch = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(.+)$/.exec(line);
    if (chkMatch) {
      blocks.push({
        kind: "check",
        checked: chkMatch[2].toLowerCase() === "x",
        text: stripInlineMd(chkMatch[4]),
        lineIndex: i,
      });
      continue;
    }
    const ulMatch = /^(\s*)([-*+]|\d+\.)\s+(.+)$/.exec(line);
    if (ulMatch) {
      const indent = Math.min(24, ulMatch[1].length * 6);
      blocks.push({
        kind: "bullet",
        bullet: ulMatch[2] === "-" || ulMatch[2] === "*" || ulMatch[2] === "+" ? "•" : ulMatch[2],
        indent,
        text: stripInlineMd(ulMatch[3]),
        lineIndex: i,
      });
      continue;
    }
    const qMatch = /^>\s?(.*)$/.exec(line);
    if (qMatch) {
      blocks.push({ kind: "quote", text: stripInlineMd(qMatch[1]), lineIndex: i });
      continue;
    }
    blocks.push({ kind: "p", text: stripInlineMd(line), lineIndex: i });
  }
  if (inCode && codeLines.length) {
    blocks.push({ kind: "code", lang: codeLang, text: codeLines.join("\n"), lineIndex: lines.length - 1 });
  }
  return blocks;
}

export default class OpsPanel extends View {
  init(_props, cx) {
    if (props()?.mode === "dispatch") {
      this.overlay = new OpsDispatchOverlay(props(), cx);
      return;
    }
    this.handle = cx.focus_handle();
    this.mode = localStorage.getItem(MODE_KEY) || "agent-ops";
    if (!["agent-ops", "second-brain", "repo"].includes(this.mode)) this.mode = "agent-ops";
    this.docs = [];
    this.root = "";
    this.rootExists = true;
    this.selectedPath = null;
    this.rawContent = "";
    this.blocks = [];
    this.query = "";
    this.loading = false;
    this.error = null;
    this.inboxOpen = false;
    this.inboxText = "";
    this.lastRepo = activeRepoRoot();
    this.watch = null;

    this.searchInput = InputState.new({ placeholder: "筛选 Brief / 文档 / 待办…" });
    this.searchInput.on("change", (_e, cx) => { this.query = this.searchInput.value().trim().toLowerCase(); cx.notify(); });
    this.searchInput.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
    this.searchInput.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });

    this.inboxInput = InputState.new({ placeholder: "快速记一条想法/待办到 inbox，按 Enter 写入…" });
    this.inboxInput.on("change", (_e, cx) => { this.inboxText = this.inboxInput.value(); cx.notify(); });
    this.inboxInput.on("submit", (_e, cx) => this.submitInbox(cx));
    this.inboxInput.on("focus", (_e, cx) => { this.inboxFocused = true; cx.notify(); });
    this.inboxInput.on("blur", (_e, cx) => { this.inboxFocused = false; cx.notify(); });

    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(3000, cx => {
      if (window()?.active === false || this.loading) return;
      if (this.mode === "repo") {
        const curRepo = activeRepoRoot();
        if (curRepo !== this.lastRepo) {
          this.lastRepo = curRepo;
          this.refresh(cx);
        }
      }
    });
  }

  targetRoot() {
    if (this.mode === "repo") return activeRepoRoot();
    return defaultRoots()[this.mode];
  }

  switchMode(mode, cx) {
    if (this.mode === mode) return;
    this.mode = mode;
    try { localStorage.setItem(MODE_KEY, mode); } catch {}
    this.selectedPath = null;
    this.rawContent = "";
    this.blocks = [];
    this.error = null;
    this.refresh(cx);
  }

  watchDir(dir, cx) {
    if (!dir || this.watch?.dir === dir) return;
    this.watch?.pending?.cancel();
    const w = { dir };
    this.watch = w;
    cx.spawn(async cx => {
      try {
        while (this.watch === w) {
          w.pending = watchFolder(dir);
          const changed = await w.pending;
          if (changed.length && this.watch === w && !this.loading) {
            this.refresh(cx, true);
          }
        }
      } catch {
        if (this.watch === w) this.watch = null;
      }
    });
  }

  refresh(cx, silent = false) {
    if (checking() || this.loading) return;
    const mode = this.mode;
    const root = this.targetRoot();
    if (!silent) {
      this.loading = true;
      cx.notify();
    }
    cx.spawn(async cx => {
      try {
        if (!root) {
          this.root = "";
          this.rootExists = false;
          this.docs = [];
          this.blocks = [];
          return;
        }
        const script = `${appHome()}/mods/ops-panel/ops-scanner.py`;
        const r = await exec("python3", [script, mode, root], { timeout: 6000 });
        if (this.mode !== mode) return;
        if (r.code !== 0) throw new Error((r.stderr || `exit ${r.code}`).slice(0, 120));
        const parsed = JSON.parse(r.stdout || "{}");
        this.root = parsed.root || root;
        this.rootExists = parsed.exists !== false;
        this.docs = Array.isArray(parsed.docs) ? parsed.docs : [];
        this.error = null;
        if (this.rootExists) this.watchDir(this.root, cx);

        const stillValid = this.selectedPath && this.docs.some(d => d.path === this.selectedPath);
        if (!stillValid) this.selectedPath = this.docs[0]?.path ?? null;
        if (this.selectedPath) await this.loadDoc(this.selectedPath, cx);
        else { this.rawContent = ""; this.blocks = []; }
      } catch (e) {
        this.error = String(e?.message || e).slice(0, 140);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  async loadDoc(path, cx) {
    try {
      const text = await readTextFile(path);
      if (this.selectedPath !== path) return;
      this.rawContent = text ?? "";
      this.blocks = parseMarkdownBlocks(this.rawContent);
      cx.notify();
    } catch (e) {
      this.error = `读取失败: ${String(e).slice(0, 100)}`;
      cx.notify();
    }
  }

  pickDoc(doc, cx) {
    this.selectedPath = doc.path;
    this.rawContent = "";
    this.blocks = [];
    cx.notify();
    cx.spawn(async cx => {
      await this.loadDoc(doc.path, cx);
    });
  }

  toggleCheck(lineIndex, cx) {
    const path = this.selectedPath;
    if (!path || !this.rawContent) return;
    const raw = this.rawContent;
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    const target = lines[lineIndex];
    if (!target) return;
    const updatedLine = target.replace(/^(\s*[-*]\s+\[)([ xX])(\]\s+)/, (_m, a, ch, b) => `${a}${ch.toLowerCase() === "x" ? " " : "x"}${b}`);
    if (updatedLine === target) return;
    lines[lineIndex] = updatedLine;
    const nextRaw = lines.join("\n");
    cx.spawn(async cx => {
      try {
        await writeTextFile(path, nextRaw, raw);
        this.rawContent = nextRaw;
        this.blocks = parseMarkdownBlocks(nextRaw);
        const doc = this.docs.find(d => d.path === path);
        if (doc) {
          doc.openCount = (nextRaw.match(/^\s*[-*]\s+\[\s\]\s+/gm) ?? []).length;
          doc.doneCount = (nextRaw.match(/^\s*[-*]\s+\[[xX]\]\s+/gm) ?? []).length;
        }
        cx.notify();
      } catch (e) {
        notify({ title: "写入失败（文件已被外部修改）", body: String(e).slice(0, 100), level: "warning" });
        await this.loadDoc(path, cx);
      }
    });
  }

  submitInbox(cx) {
    const text = (this.inboxText ?? this.inboxInput.value() ?? "").trim();
    if (!text) return;
    const target = this.mode === "second-brain"
      ? `${defaultRoots()["second-brain"]}/00_Context/TODO.md`
      : this.mode === "repo" && this.root
        ? `${this.root}/TODO.md`
        : `${defaultRoots()["agent-ops"]}/brain/inbox.md`;
    const today = new Date().toISOString().slice(0, 10);
    const entry = `- [ ] \`[${today}]\` ${text}`;
    cx.spawn(async cx => {
      try {
        const old = await readTextFile(target).catch(() => null);
        const next = old === null ? `# Inbox\n\n${entry}\n` : `${old.replace(/\n*$/, "\n")}${entry}\n`;
        await writeTextFile(target, next, old);
        this.inboxText = "";
        this.inboxInput.set_value("");
        this.inboxOpen = false;
        notify({ title: "已写入待办箱", body: text, level: "success", timeout: 1600 });
        this.selectedPath = target;
        this.refresh(cx, true);
      } catch (e) {
        notify({ title: "写入待办失败", body: String(e).slice(0, 120), level: "error" });
      }
    });
  }

  openExternal(doc) {
    if (!doc?.path) return;
    const mac = window()?.platform === "macos";
    exec(mac ? "open" : "xdg-open", [doc.path]).catch(() => {});
  }

  openDispatch(doc) {
    if (!doc) return;
    openOverlay({
      mod: "ops-panel",
      kind: "dialog",
      width: 472,
      height: 448,
      props: { mode: "dispatch", doc, root: this.root, opsMode: this.mode },
    });
  }

  renderBlock(b, i, t, monoFont, cx) {
    if (b.kind === "hr") return div().id(`ops-b-${i}`).h(1).my(6).bg(t.border);
    if (b.kind === "heading") {
      const sz = b.level === 1 ? 14 : b.level === 2 ? 13 : 12;
      return div().id(`ops-b-${i}`).pt(b.level <= 2 ? 6 : 3).pb(2).text_size(sz).font_semibold()
        .text_color(b.level === 1 ? t.foreground : t.accent).child(b.text);
    }
    if (b.kind === "check") {
      return h_flex().id(`ops-chk-${i}`).py(3).px(4).gap(7).items_start().rounded(5).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.toggleCheck(b.lineIndex, cx))
        .child(div().mt(2).size(13).flex_none().rounded(3).border_1()
          .border_color(b.checked ? t.ansi2 : t.border)
          .when(b.checked, el => el.bg(t.ansi2 + "28"))
          .flex().items_center().justify_center()
          .when(b.checked, el => el.child(svg("mods/workspace-chrome/check.svg").size(9).text_color(t.ansi2))))
        .child(div().flex_1().min_w(0).text_size(12)
          .text_color(b.checked ? t.dim : t.foreground).child(b.text));
    }
    if (b.kind === "bullet") {
      return h_flex().id(`ops-b-${i}`).pl(b.indent + 2).py(1.5).gap(6).items_start().text_size(12).text_color(t.muted)
        .child(div().flex_none().text_color(t.dim).child(b.bullet))
        .child(div().flex_1().min_w(0).child(b.text));
    }
    if (b.kind === "quote") {
      return div().id(`ops-b-${i}`).my(2).pl(8).py(3).border_l(2).border_color(t.accent + "88")
        .bg(t.raised + "88").rounded_r(4).text_size(11.5).text_color(t.muted).child(b.text);
    }
    if (b.kind === "code") {
      return div().id(`ops-b-${i}`).my(4).p(8).rounded(6).border_1().border_color(t.border).bg(t.raised)
        .font_family(monoFont).text_size(11).text_color(t.foreground).child(b.text);
    }
    return div().id(`ops-b-${i}`).py(1.5).text_size(12).text_color(t.muted).child(b.text);
  }

  render(cx) {
    if (this.overlay) return this.overlay.render(cx);
    const t = theme();
    const bare = props()?.bare === true;
    const monoFont = settings().font_family ?? "JetBrains Mono";
    const filtered = this.query
      ? this.docs.filter(d => `${d.title} ${d.rel} ${d.badge}`.toLowerCase().includes(this.query))
      : this.docs;
    const activeDoc = this.docs.find(d => d.path === this.selectedPath) ?? null;

    return v_flex().id("ops-panel").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && (this.searchFocused || this.inboxFocused)) {
          this.inboxOpen = false;
          this.handle.focus();
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(12).gap(6).items_center()
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Ops"))
        .child(div().flex_1())
        .child(h_flex().id("ops-add-inbox").h(22).px(7).gap(4).items_center().rounded(5).cursor_pointer()
          .bg(this.inboxOpen ? t.accent + "24" : t.raised).border_1().border_color(this.inboxOpen ? t.accent : t.border)
          .text_size(10.5).text_color(this.inboxOpen ? t.accent : t.muted)
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("快速向 Inbox / TODO 追加一条任务")
          .on_click((_e, cx) => {
            this.inboxOpen = !this.inboxOpen;
            if (this.inboxOpen) this.inboxInput.focus();
            cx.notify();
          })
          .child("+ Inbox"))
        .child(div().id("ops-refresh").size(22).flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("刷新任务列表")
          .on_click((_e, cx) => this.refresh(cx))
          .child(svg("mods/workspace-chrome/spinner.svg").size(12).when(this.loading, el => el.spin(900)))))
      .child(h_flex().px(8).pb(6).gap(4).flex_none().items_center()
        .children([
          ["agent-ops", "agent-ops"],
          ["second-brain", "second-brain"],
          ["repo", "当前仓库"],
        ].map(([id, label]) => {
          const active = this.mode === id;
          return div().id(`ops-mode-${id}`).flex_1().h(24).flex().items_center().justify_center().rounded(6)
            .text_size(11).cursor_pointer()
            .bg(active ? t.selected : t.raised).border_1().border_color(active ? t.accent + "66" : t.border)
            .text_color(active ? t.foreground : t.dim).when(active, el => el.font_medium())
            .hover(s => active ? s : s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.switchMode(id, cx))
            .child(label);
        })))
      .when(this.inboxOpen, el => el.child(h_flex().mx(8).mb(6).gap(5).flex_none().items_center()
        .child(div().flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border_1()
          .border_color(this.inboxFocused ? t.accent : t.input).bg(t.raised)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.inboxInput).h_full().text_size(11.5).text_color(t.foreground)))
        .child(div().id("ops-inbox-go").h(28).px(9).flex().items_center().rounded(6).cursor_pointer()
          .bg(this.inboxText.trim() ? t.solid : t.raised).text_size(11).font_medium()
          .text_color(this.inboxText.trim() ? t.solid_foreground : t.dim)
          .on_click((_e, cx) => this.submitInbox(cx)).child("记录"))))
      .child(div().mx(8).mb(6).h(26).px(8).flex_none().flex().items_center().rounded(6).border_1()
        .border_color(this.searchFocused ? t.accent : t.border).bg(t.background)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg("mods/workspace-chrome/search.svg").size(12).mr(6).text_color(t.dim))
        .child(Input.new(this.searchInput).flex_1().h_full().text_size(11.5).text_color(t.foreground)))
      .child(div().h(156).flex_none().relative().border_t(1).border_b(1).border_color(t.border)
        .child(v_flex().id("ops-docs-list").absolute().inset_0().overflow_y_scroll().p(5).gap(2)
          .children(filtered.map((doc) => {
            const picked = doc.path === this.selectedPath;
            return h_flex().id(`ops-doc-${doc.path}`).h(27).flex_none().px(7).gap(6).items_center().rounded(6).cursor_pointer()
              .when(picked, el => el.bg(t.selected)).hover(s => picked ? s : s.bg(t.hover))
              .on_click((_e, cx) => this.pickDoc(doc, cx))
              .child(div().px(4).py(1).rounded(4).bg(t.raised).border_1().border_color(t.border).text_size(9.5).text_color(t.dim).child(doc.badge))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(picked ? t.foreground : t.muted).child(doc.title))
              .when(doc.openCount > 0, el => el.child(div().px(5).rounded_full().bg(t.blocked + "22").text_size(9.5).font_semibold().text_color(t.blocked).child(`${doc.openCount}`)))
              .when(doc.openCount === 0 && doc.doneCount > 0, el => el.child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.ansi2)));
          }))
          .when(!filtered.length, el => el.child(div().p(10).text_size(11.5).text_color(t.dim)
            .child(this.loading ? "扫描文档中…" : !this.rootExists ? `未找到目录: ${this.root || "(未选择仓库)"}` : this.error || "没有匹配的 Brief / Markdown 文档"))))
        .child(Scrollbar.vertical("ops-docs-list").absolute().inset_0()))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("ops-md-view").absolute().inset_0().overflow_y_scroll().p(10).gap(2)
          .children(this.blocks.map((b, i) => this.renderBlock(b, i, t, monoFont, cx)))
          .when(this.blocks.length === 0, el => el.child(div().p(8).text_size(11.5).text_color(t.dim)
            .child(activeDoc ? "该文档暂无内容" : "选择上方任务或 Brief 查看详情与可勾选待办"))))
        .child(Scrollbar.vertical("ops-md-view").absolute().inset_0()))
      .when(Boolean(activeDoc), el => el.child(h_flex().flex_none().p(8).gap(6).border_t(1).border_color(t.border).items_center()
        .child(div().id("ops-open-ext").h(28).px(9).flex().items_center().rounded(6).border_1().border_color(t.border)
          .bg(t.raised).text_size(11.5).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.openExternal(activeDoc)).child("外部打开"))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(activeDoc.rel))
        .child(h_flex().id("ops-dispatch").h(28).px(10).gap(5).items_center().rounded(6).bg(t.solid)
          .text_size(11.5).font_medium().text_color(t.solid_foreground).cursor_pointer().hover(s => s.opacity(0.9))
          .on_click(() => this.openDispatch(activeDoc))
          .child("派发 → Agent"))));
  }
}

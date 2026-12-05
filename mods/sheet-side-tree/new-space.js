// NewSpaceDialog: unified Raycast-style project finder + structured Space creator.
// Scans recent folders and common local project directories (with Git branch hints),
// supports native Finder pickFolder(), Space name + color swatch, starter Terminal/Agent,
// Auto-approve, and optional initial task prompt.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { checking, closeOverlay, exec, home, knownAgents, machines, pickFolder, props, run, setShared, shared, spaces } from "herdr";
import { DEFAULT_COLOR, PALETTE, markFill } from "./spaces.js";
import { isAutoApproveEnabled, matchesTokens, setAutoApproveEnabled, withAutoApprove } from "./utils.js";

const KNOWN_AGENTS = "new-menu.agents";
const RECENT_KEY = "spacesTree.recentFolders";
const STARTER_KEY = "spacesTree.newSpaceStarter";
const SCAN_CACHE = (globalThis[Symbol.for("herdr.projectScan.v1")] ??= { at: 0, items: [] });
const SCAN_TTL_MS = 60 * 1000;

function readRecent() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    if (Array.isArray(arr)) return arr.filter(x => typeof x === "string" && x.trim());
  } catch {}
  return [];
}

function recordRecent(folder) {
  if (!folder) return;
  const clean = folder.replace(/\/+$/, "") || "/";
  const next = [clean, ...readRecent().filter(p => p !== clean)].slice(0, 15);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch {}
}

function baseName(p) {
  const clean = (p || "").replace(/[\\/]+$/, "");
  if (!clean) return "";
  const h = home();
  if (clean === h) return "~";
  return clean.split(/[\\/]/).pop() || clean;
}

function shortPath(p) {
  if (!p) return "";
  const h = home();
  return p === h ? "~" : p.startsWith(h + "/") ? "~" + p.slice(h.length) : p;
}

function expandPath(raw) {
  const s = (raw || "").trim();
  if (!s) return "";
  const h = home();
  if (s === "~") return h;
  if (s.startsWith("~/")) return h + s.slice(1);
  return s;
}

async function scanLocalProjects() {
  if (checking()) return [];
  if (SCAN_CACHE.items.length && Date.now() - SCAN_CACHE.at < SCAN_TTL_MS) return SCAN_CACHE.items;
  const h = home();
  // Fast POSIX scan: check direct children of common roots (and 2nd level for git repos), reading .git/HEAD directly.
  const script = `
    h="$1"
    check() {
      d="$1"
      [ -d "$d" ] || return
      n=\${d##*/}
      case "$n" in .*|node_modules|Library|Applications|Movies|Music|Pictures|Public|Downloads) return ;; esac
      br=""
      if [ -f "$d/.git/HEAD" ]; then
        head=$(cat "$d/.git/HEAD" 2>/dev/null)
        case "$head" in
          ref:*) br=\${head#ref: refs/heads/} ;;
          *) br="detached" ;;
        esac
        printf "1\\t%s\\t%s\\n" "$d" "$br"
      elif [ -f "$d/.git" ]; then
        printf "1\\t%s\\tworktree\\n" "$d"
      else
        printf "0\\t%s\\t\\n" "$d"
      fi
    }
    for root in "$h/Documents" "$h/Projects" "$h/Code" "$h/Developer" "$h/Workspace" "$h/Work"; do
      [ -d "$root" ] || continue
      for d in "$root"/*; do
        [ -d "$d" ] || continue
        check "$d"
        if [ ! -e "$d/.git" ]; then
          dn=\${d##*/}
          case "$dn" in .*|node_modules|Library|Applications|Movies|Music|Pictures|Public|Downloads) continue ;; esac
          for sub in "$d"/*; do
            [ -d "$sub" ] || continue
            [ -e "$sub/.git" ] && check "$sub"
          done
        fi
      done
    done
    for d in "$h"/*; do
      [ -d "$d" ] || continue
      if [ -e "$d/.git" ]; then check "$d"; fi
    done
  `;
  try {
    const r = await exec("sh", ["-c", script, "scan-projects", h], { timeout: 4000 });
    if (r.code !== 0) return SCAN_CACHE.items;
    const seen = new Set();
    const out = [];
    for (const line of (r.stdout || "").split("\n")) {
      if (!line) continue;
      const [isGit, path, branch] = line.split("\t");
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push({ path, name: baseName(path), git: isGit === "1", branch: branch || "" });
    }
    out.sort((a, b) => Number(b.git) - Number(a.git) || a.name.localeCompare(b.name));
    SCAN_CACHE.at = Date.now();
    SCAN_CACHE.items = out;
    return out;
  } catch {
    return SCAN_CACHE.items;
  }
}

export class NewSpaceDialog {
  constructor(options, cx) {
    this.options = options ?? {};
    this.machine = options?.machine ?? null;
    this.focus = cx.focus_handle();
    this.query = "";
    this.selectedIdx = 0;
    this.selectedFolder = "";
    this.nameEdited = false;
    this.spaceName = "";
    this.taskText = "";
    this.color = this.pickNextColor();
    this.autoApprove = isAutoApproveEnabled();
    this.starter = localStorage.getItem(STARTER_KEY) || "terminal";
    this.scanned = SCAN_CACHE.items;
    this.scanning = !this.machine && !SCAN_CACHE.items.length;
    this.err = null;
    this.busy = false;

    this.searchFocused = true;
    this.nameFocused = false;
    this.taskFocused = false;

    this.searchInput = InputState.new({ value: "", placeholder: "搜索本机项目或粘贴路径（如 ~/Documents/app）…" });
    this.searchInput.on("change", (_e, cx) => {
      this.query = this.searchInput.value();
      this.selectedIdx = 0;
      this.err = null;
      this.syncSelectionFromList();
      cx.notify();
    });
    this.searchInput.on("submit", (_e, cx) => this.submit(cx));
    this.searchInput.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
    this.searchInput.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });

    this.nameInput = InputState.new({ value: "", placeholder: "自动取目录名（可自定义）" });
    this.nameInput.on("change", (_e, cx) => {
      this.spaceName = this.nameInput.value();
      this.nameEdited = Boolean(this.spaceName.trim());
      cx.notify();
    });
    this.nameInput.on("submit", (_e, cx) => this.submit(cx));
    this.nameInput.on("focus", (_e, cx) => { this.nameFocused = true; cx.notify(); });
    this.nameInput.on("blur", (_e, cx) => { this.nameFocused = false; cx.notify(); });

    this.taskInput = InputState.new({ value: "", placeholder: "可选：启动 Agent 后自动发送的首条任务指令…" });
    this.taskInput.on("change", (_e, cx) => { this.taskText = this.taskInput.value(); cx.notify(); });
    this.taskInput.on("submit", (_e, cx) => this.submit(cx));
    this.taskInput.on("focus", (_e, cx) => { this.taskFocused = true; cx.notify(); });
    this.taskInput.on("blur", (_e, cx) => { this.taskFocused = false; cx.notify(); });

    this.searchInput.focus();
    cx.timer.after(100, () => this.searchInput.focus());

    const where = this.machine ?? "";
    this.agents = shared(KNOWN_AGENTS)?.[where] ?? [];
    if (!checking()) {
      this.loadAgents(cx);
      if (!this.machine) {
        cx.spawn(async cx => {
          this.scanned = await scanLocalProjects();
          this.scanning = false;
          this.syncSelectionFromList();
          cx.notify();
        });
      }
    }
    this.syncSelectionFromList();
  }

  pickNextColor() {
    const used = shared("space.colors") ?? {};
    const counts = new Map(PALETTE.map(([tok]) => [tok, 0]));
    for (const c of Object.values(used)) if (counts.has(c)) counts.set(c, counts.get(c) + 1);
    let best = DEFAULT_COLOR;
    for (const [tok, n] of counts) if (n < counts.get(best)) best = tok;
    return best;
  }

  loadAgents(cx) {
    const where = this.machine ?? "";
    this.agents = shared(KNOWN_AGENTS)?.[where] ?? [];
    cx.spawn(async cx => {
      try {
        const list = await knownAgents({ on: this.machine });
        this.agents = list;
        setShared(KNOWN_AGENTS, { ...(shared(KNOWN_AGENTS) ?? {}), [where]: list });
        cx.notify();
      } catch {}
    });
  }

  candidates() {
    const openFolders = new Set(spaces().filter(s => (s.machine ?? null) === this.machine).map(s => (s.folder || "").replace(/\/+$/, "")));
    const seen = new Set();
    const list = [];
    const add = (item) => {
      const norm = (item.path || "").replace(/\/+$/, "") || "/";
      if (seen.has(norm)) return;
      seen.add(norm);
      list.push({ ...item, path: norm, opened: openFolders.has(norm) });
    };

    const raw = this.query.trim();
    const isDirectPath = raw.startsWith("/") || raw.startsWith("~") || raw.includes("/");
    if (isDirectPath) {
      const expanded = expandPath(raw);
      add({ path: expanded, name: baseName(expanded) || raw, branch: "", git: false, direct: true });
    }

    if (!this.machine) {
      const scanMap = new Map(this.scanned.map(x => [x.path, x]));
      for (const p of readRecent()) {
        const hit = scanMap.get(p);
        add({ path: p, name: baseName(p), branch: hit?.branch || "", git: Boolean(hit?.git), recent: true });
      }
      for (const s of spaces()) {
        if (s.machine || !s.folder) continue;
        const hit = scanMap.get(s.folder.replace(/\/+$/, ""));
        add({ path: s.folder, name: baseName(s.folder), branch: hit?.branch || "", git: Boolean(hit?.git), recent: true });
      }
      for (const item of this.scanned) add(item);
      add({ path: home(), name: "~", branch: "", git: false });
    } else {
      for (const s of spaces()) {
        if (s.machine === this.machine && s.folder) {
          add({ path: s.folder, name: baseName(s.folder), branch: "", git: false, recent: true });
        }
      }
    }

    if (!raw || isDirectPath) return list.slice(0, 30);
    const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter(it => matchesTokens(`${it.name} ${shortPath(it.path)} ${it.branch}`, tokens)).slice(0, 30);
  }

  syncSelectionFromList() {
    const items = this.candidates();
    if (!items.length) return;
    if (this.selectedIdx >= items.length) this.selectedIdx = 0;
    const picked = items[this.selectedIdx];
    this.applyFolder(picked.path, false);
  }

  applyFolder(folder, setSearch = false) {
    this.selectedFolder = folder;
    if (setSearch) {
      this.query = shortPath(folder);
      this.searchInput.set_value(this.query);
    }
    if (!this.nameEdited) {
      this.spaceName = baseName(folder);
      this.nameInput.set_value(this.spaceName);
    }
  }

  browseFolder(cx) {
    cx.spawn(async cx => {
      try {
        const picked = await pickFolder({ prompt: "Choose project folder for new Space" });
        if (picked) {
          this.selectedIdx = 0;
          this.applyFolder(picked, true);
          this.err = null;
          cx.notify();
        }
      } catch {}
    });
  }

  installedAgents() {
    return (this.agents ?? []).filter(a => a.installed);
  }

  resolvedStarter() {
    if (this.starter === "terminal") return { kind: "terminal", key: "terminal", name: "Terminal" };
    const hit = this.installedAgents().find(a => a.key === this.starter);
    return hit ? { kind: "agent", ...hit } : { kind: "terminal", key: "terminal", name: "Terminal" };
  }

  submit(cx) {
    if (this.busy) return;
    const items = this.candidates();
    const folder = expandPath(this.selectedFolder || items[this.selectedIdx]?.path || this.query);
    if (!folder && !this.machine) {
      this.err = "请选择或输入一个项目目录";
      cx.notify();
      return;
    }
    const name = (this.spaceName || baseName(folder)).trim();
    const starter = this.resolvedStarter();
    const task = starter.kind === "agent" ? this.taskText.trim() : "";

    this.busy = true;
    cx.spawn(async cx => {
      try {
        // Ensure custom typed directory exists locally before launching space.new.
        if (folder && !this.machine) {
          const chk = await exec("sh", ["-c", '[ -d "$1" ] || mkdir -p "$1"', "ns-mkdir", folder], { timeout: 3000 });
          if (chk.code !== 0) {
            this.err = (chk.stderr || "无法创建该目录").trim().slice(0, 100);
            this.busy = false;
            cx.notify();
            return;
          }
          recordRecent(folder);
        }
        setShared("spacesTree.pendingSpaceColor", {
          name,
          folder: folder.replace(/\/+$/, "") || "/",
          color: this.color,
          at: Date.now(),
        });
        const args = {
          ...(name ? { name } : {}),
          ...(folder ? { folder } : {}),
          machine: this.machine ?? "",
          focus: true,
        };
        if (starter.kind === "agent") {
          args.argv = withAutoApprove(starter.run, starter.key, this.autoApprove);
          if (task) args.task = task;
        }
        closeOverlay(props().overlay);
        run("space.new", args);
      } catch (e) {
        this.err = String(e?.message || e).slice(0, 100);
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(t) {
    const items = this.candidates();
    if (this.selectedIdx >= items.length) this.selectedIdx = Math.max(0, items.length - 1);
    const starter = this.resolvedStarter();
    const installed = this.installedAgents();
    const remoteMachines = machines().map(m => m.name).filter(Boolean);
    const machineChoices = [null, ...new Set(remoteMachines)];

    const starterChip = (key, label, pic) => {
      const active = starter.key === key;
      return h_flex().id(`ns-st-${key}`).h(27).px(8).gap(5).flex_none().items_center().rounded(7).border_1().cursor_pointer()
        .border_color(active ? t.accent : t.border)
        .bg(active ? t.selected : t.background)
        .text_size(11.5).text_color(active ? t.foreground : t.muted)
        .when(active, el => el.font_medium())
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          this.starter = key;
          localStorage.setItem(STARTER_KEY, key);
          cx.notify();
        })
        .when(Boolean(pic), el => el.child(pic))
        .child(label);
    };

    const btn = (id, label, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(label);

    return v_flex().id("new-space-dialog").track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
        } else if ((e.key === "down" || e.key === "up") && items.length > 0 && this.searchFocused) {
          this.selectedIdx = (this.selectedIdx + (e.key === "down" ? 1 : items.length - 1)) % items.length;
          this.syncSelectionFromList();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .size_full().min_h(0).p(16).gap(11).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().justify_between().gap(8)
        .child(h_flex().gap(7).items_center()
          .child(svg("mods/workspace-chrome/folder-plus.svg").size(15).flex_none().text_color(t.muted))
          .child(div().text_size(14.5).font_semibold().child("New Space")))
        .child(h_flex().gap(5).items_center()
          .when(machineChoices.length > 1, el => el.children(machineChoices.map(m => {
            const on = this.machine === m;
            return h_flex().id(`ns-m-${m ?? "local"}`).h(22).px(7).items_center().rounded(6).border_1().cursor_pointer()
              .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background)
              .text_size(11).text_color(on ? t.foreground : t.dim)
              .on_click((_e, cx) => {
                this.machine = m;
                this.selectedIdx = 0;
                this.loadAgents(cx);
                this.syncSelectionFromList();
                cx.notify();
              })
              .child(m ?? "本机");
          })))
          .child(div().text_size(11).text_color(t.dim).child("Esc"))))
      .child(h_flex().gap(6).items_center()
        .child(h_flex().flex_1().min_w(0).h(34).px(9).gap(7).items_center().rounded(8).border_1()
          .border_color(this.err ? t.ansi1 : this.searchFocused ? t.accent : t.input).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).child(Input.new(this.searchInput).h(28).w_full().text_size(12.5).text_color(t.foreground))))
        .when(!this.machine, el => el.child(h_flex().id("ns-browse").h(34).px(10).gap(6).flex_none().items_center().rounded(8)
          .border_1().border_color(t.input).bg(t.raised).text_size(12).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover)).tooltip("通过 Finder 选择目录")
          .on_click((_e, cx) => this.browseFolder(cx))
          .child(svg("mods/workspace-chrome/folder.svg").size(13).text_color(t.muted))
          .child("Finder…"))))
      .child(v_flex().id("ns-proj-list").flex_1().min_h(0).p(4).gap(1).rounded(8).border_1().border_color(t.border).bg(t.background)
        .overflow_y_scrollbar().mode("hover")
        .when(this.scanning && items.length === 0, el => el.child(div().p(10).text_size(12).text_color(t.dim).child("正在扫描项目目录…")))
        .when(!this.scanning && items.length === 0, el => el.child(div().p(10).text_size(12).text_color(t.dim)
          .child(this.machine ? "直接输入远程路径，或按 Enter 从主目录启动" : "未匹配到目录，可粘贴完整路径或点 Finder…")))
        .children(items.map((item, idx) => {
          const active = idx === this.selectedIdx;
          return h_flex().id(`ns-item-${idx}`).h(31).px(8).gap(8).flex_none().items_center().rounded(6).cursor_pointer()
            .when(active, el => el.bg(t.selected))
            .when(!active, el => el.hover(s => s.bg(t.hover)))
            .on_click((_e, cx) => {
              this.selectedIdx = idx;
              this.applyFolder(item.path, false);
              cx.notify();
            })
            .child(svg(`mods/workspace-chrome/${item.git ? "git-branch" : "folder"}.svg`).size(13).flex_none().text_color(active ? t.accent : t.dim))
            .child(div().flex_none().max_w(150).truncate().text_size(12.5).when(active, el => el.font_medium()).text_color(active ? t.foreground : t.muted)
              .child(item.direct ? `使用路径：${item.name}` : item.name))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(shortPath(item.path)))
            .when(Boolean(item.branch), el => el.child(div().px(5).py(1).flex_none().rounded(4).bg(t.hover).text_size(10.5).text_color(t.muted).child(item.branch)))
            .when(item.opened, el => el.child(div().flex_none().text_size(10.5).text_color(t.ansi2).child("已打开")))
            .when(item.recent && !item.opened, el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("最近")));
        })))
      .child(h_flex().gap(10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(div().text_size(11).text_color(t.dim).child("Space 名称"))
          .child(Input.new(this.nameInput).h(32).px(9).rounded(7).border_1()
            .border_color(this.nameFocused ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground)))
        .child(v_flex().flex_none().gap(4)
          .child(div().text_size(11).text_color(t.dim).child("侧边栏色标"))
          .child(h_flex().h(32).px(5).gap(4).items_center().rounded(7).border_1().border_color(t.border).bg(t.background)
            .children(PALETTE.map(([token, label]) => h_flex().id(`ns-col-${token}`).size(22).items_center().justify_center()
              .rounded(5).cursor_pointer().tooltip(label).hover(s => s.bg(t.hover))
              .when(this.color === token, el => el.bg(t.selected))
              .on_click((_e, cx) => { this.color = token; cx.notify(); })
              .child(h_flex().size(14).items_center().justify_center().rounded(4).bg(markFill(t, token))
                .when(this.color === token, el => el.child(svg("mods/workspace-chrome/check.svg").size(10).text_color(t.chrome)))))))))
      .child(v_flex().gap(5)
        .child(h_flex().items_center().justify_between()
          .child(div().text_size(11).text_color(t.dim).child("创建后立即启动"))
          .when(starter.kind === "agent", el => el.child(h_flex().id("ns-auto").px(6).py(1).gap(4).rounded(5).items_center().cursor_pointer()
            .hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { this.autoApprove = !this.autoApprove; setAutoApproveEnabled(this.autoApprove); cx.notify(); })
            .child(div().text_size(11).text_color(this.autoApprove ? t.ansi2 : t.dim).child(`Auto-approve: ${this.autoApprove ? "ON" : "OFF"}`)))))
        .child(h_flex().id("ns-starters").gap(5).overflow_x_scroll()
          .child(starterChip("terminal", "Terminal", svg("icons/shell.svg").size(13).flex_none().text_color(t.muted)))
          .children(installed.map(a => starterChip(
            a.key,
            a.name,
            a.icon ? (a.tint ? svg(a.icon).size(13).flex_none().text_color(t.muted) : image(a.icon).size(13).flex_none()) : null,
          )))))
      .when(starter.kind === "agent", el => el.child(Input.new(this.taskInput).h(32).px(9).rounded(7).border_1()
        .border_color(this.taskFocused ? t.accent : t.input).bg(t.background).text_size(12).text_color(t.foreground)))
      .when(Boolean(this.err), el => el.child(div().text_size(11.5).text_color(t.ansi1).child(this.err)))
      .child(h_flex().items_center().justify_between().pt(2)
        .child(div().text_size(11).text_color(t.dim).child("↑↓ 选项目 · Enter 创建"))
        .child(h_flex().gap(8)
          .child(btn("ns-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
          .child(btn("ns-create", starter.kind === "agent" ? `创建并启动 ${starter.name}` : "创建 Space", true, (_e, cx) => this.submit(cx)))));
  }
}

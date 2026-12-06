// Berth: every TCP port listening on this Mac, who is holding it, the space
// it belongs to, and what your repos declare should be running but isn't.
// The probing is probe.py (next to this file); this draws what it returns.
//
// Open with `mod.open berth` (or the key bound in keys.json -> cmd-shift-o).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { appHome, closeOverlay, exec, home, notify, props, readTextFile, run, spaces, theme } from "herdr";

const MONO = "Menlo";
// probe.py reports the platform, because opening a browser, killing a pid and
// starting a tab all speak a different dialect on each one.
let PLATFORM = "macos";
const ICON = (n) => `icons/${n}.svg`;
const CHROME = (n) => `mods/workspace-chrome/${n}.svg`;
const OWN = (n) => `mods/berth/${n}.svg`;

// Ports macOS itself holds, named so a conflict reads like a sentence.
const DAEMONS = {
  5000: "AirPlay Receiver",
  7000: "AirPlay Receiver",
  1900: "UPnP",
  5353: "mDNS / Bonjour",
  548: "File sharing (AFP)",
  445: "File sharing (SMB)",
  5900: "Screen Sharing",
  3283: "Remote Management",
  62078: "iPhone sync",
  56202: "Handoff & AirDrop",
  57621: "Spotify local",
  3400: "Sonos control",
};

// A row's icon, from what the process looks like from outside.
function iconFor(e) {
  const s = `${e.container ?? ""} ${e.proc ?? ""} ${e.cmd ?? ""} ${e.cwd ?? ""}`.toLowerCase();
  if (e.container) {
    if (s.includes("supabase")) return ICON("supabase");
    if (s.includes("mongo")) return ICON("mongosh");
    if (s.includes("postgres") || s.includes("_db_")) return ICON("psql");
    if (s.includes("redis")) return ICON("redis-cli");
    return ICON("docker");
  }
  if (s.includes("vite") || s.includes("craco") || s.includes("webpack") || s.includes("react-scripts")) return ICON("vite");
  if (/\bnext\b/.test(s)) return ICON("next");
  if (s.includes("astro")) return ICON("astro");
  if (s.includes("nuxt")) return ICON("nuxt");
  if (s.includes("expo")) return ICON("expo");
  if (s.includes("uvicorn") || s.includes("fastapi")) return ICON("fastapi");
  if (s.includes("runserver") || s.includes("django")) return ICON("django-admin");
  if (s.includes("flask")) return ICON("flask");
  if (s.includes("vitest") || s.includes("jest")) return ICON("vitest");
  if (/\/uv\b|\buv run\b/.test(s)) return ICON("uv");
  if (s.includes("cargo")) return ICON("cargo");
  if (/\bgo run\b|go-build/.test(s)) return ICON("go");
  if (s.includes("ollama")) return ICON("ollama");
  if (s.includes("hermes")) return ICON("hermes");
  if (/^python|python\d/.test(e.proc ?? "") || s.includes(".py")) return ICON("python");
  if (/^(node|npm|npx|yarn|pnpm)/.test(e.proc ?? "") || s.includes("node ")) return ICON("node");
  if (s.includes("bun")) return ICON("bun");
  if (s.includes("deno")) return ICON("deno");
  if (s.includes("psql") || s.includes("postgres")) return ICON("psql");
  if (s.includes("redis")) return ICON("redis-cli");
  if (s.includes("mysql")) return ICON("mysql");
  if (e.kind === "app") return ICON("program");
  return ICON("program");
}

const shortPath = (p, h) => (p && h && p.startsWith(h) ? `~${p.slice(h.length)}` : p ?? "");

// ps elapsed time: "MM:SS" · "HH:MM:SS" · "D-HH:MM:SS".
const fmtUp = (s) => {
  if (!s) return null;
  const [days, rest] = s.includes("-") ? s.split("-") : [null, s];
  const p = rest.split(":").map(Number);
  const [h, m] = p.length === 3 ? [p[0], p[1]] : [0, p[0]];
  if (days) return `${days}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
};

// How long ago a port went quiet, for the died rows.
const fmtAgo = (at) => {
  const s = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
};

// A shell-quoted one-liner is the only way to hand pbcopy a string: exec has
// no stdin.
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export default class Berth extends View {
  init(_props, cx) {
    this.data = null; // probe.py's document
    this.loading = false;
    this.filter = "mine"; // "mine" (dev + docker) | "all"
    this.armed = null; // port after one click on stop
    this.note = null; // transient line under the list
    this.starting = {}; // service name -> true while its tab starts
    this.isDemo = false; // rendering fixtures/demo.json instead of the machine
    this.query = ""; // search filter text
    this.searchFocused = false; // typing goes to the search box
    this.sel = null; // key of the j/k-selected row
    this.sortBusy = false; // `s`: order space groups by live-row count
    this.collapsed = new Set(); // group names folded shut by a click
    this.stopped = new Set(); // ports the panel itself stopped
    this.died = new Map(); // port -> {label, group, at}: up last poll, gone now
    this.lastUp = null; // port -> row snapshot for the died diff
    this.search = InputState.new({ placeholder: "search ports · names · containers" });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value();
      cx.notify();
    });
    this.search.on("focus", () => (this.searchFocused = true));
    this.search.on("blur", () => (this.searchFocused = false));
    this.handle = cx.focus_handle();
    // A window overlay does not take the keyboard when it opens, so without
    // these the first Esc goes to whatever had focus behind it.
    this.handle.focus();
    cx.timer.after(400, () => this.handle.focus());
    this.refresh(cx);
    cx.timer.every(5000, (cx) => this.refresh(cx));
  }

  // Folders worth asking about: local spaces that are a real repo, not $HOME.
  folders() {
    const h = home(), seen = new Set(), out = [];
    for (const s of spaces()) {
      if (!s.folder || s.machine) continue;
      const f = s.folder.replace(/\/+$/, "");
      if (f === h || f === "/" || f === "") continue;
      if (seen.has(f)) continue;
      seen.add(f);
      out.push(f);
    }
    return out.slice(0, 16);
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    const args = [];
    for (const f of this.folders()) args.push("--folder", f);
    cx.spawn(async (cx) => {
      try {
        // Preview harness: `fixtures/demo.json` copied next to the mod draws the
        // panel from demo data, so a screenshot never shows real projects.
        const demo = await readTextFile(`${appHome()}/mods/berth/demo.json`).catch(() => null);
        if (demo) {
          this.data = JSON.parse(demo);
          this.isDemo = true;
          this.error = null;
          return;
        }
        this.isDemo = false;
        const r = await exec("python3", [`${appHome()}/mods/berth/probe.py`, ...args]);
        if (r.code !== 0 && !r.stdout.trim()) throw new Error((r.stderr || "probe failed").trim());
        const doc = JSON.parse(r.stdout);
        if (doc.error) throw new Error(doc.error);
        PLATFORM = doc.os ?? "macos";
        this.data = doc;
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  // Herdr's spaces, or the ones a demo document brings with it.
  spaceList() {
    return this.isDemo ? this.data?.spaces ?? [] : spaces();
  }

  // The local spaces worth grouping by, folders normalised, in the user's
  // sidebar order — the list order is the group order.
  spaceFolders() {
    const h = home();
    const ci = (this.data?.os ?? "macos") !== "linux"; // mac/win paths compare case-insensitively
    const out = [];
    for (const s of this.spaceList()) {
      if (!s.folder || s.machine) continue;
      const f = s.folder.replace(/\/+$/, "");
      // A space rooted at home (or /) would claim every listener there.
      if (f === "" || f === "/" || f === h) continue;
      if (ci && f.toLowerCase() === h.toLowerCase()) continue;
      out.push({ ...s, folder: f });
    }
    return out;
  }

  // Which Herdr space a folder belongs to (deepest folder wins).
  spaceFor(path, spaces_) {
    if (!path) return null;
    const ci = (this.data?.os ?? "macos") !== "linux";
    const p = ci ? path.toLowerCase() : path;
    let best = null;
    for (const s of spaces_) {
      const f = ci ? s.folder.toLowerCase() : s.folder;
      if (p === f || p.startsWith(`${f}/`)) {
        if (!best || s.folder.length > best.folder.length) best = s;
      }
    }
    return best;
  }

  // Declared services joined to what is actually listening.
  plan() {
    const h = home();
    const ci = (this.data?.os ?? "macos") !== "linux";
    const spaces_ = this.spaceFolders();
    const orderOf = new Map(); // space folder -> its sidebar position
    spaces_.forEach((s, i) => {
      if (!orderOf.has(s.folder)) orderOf.set(s.folder, i);
    });
    const n = spaces_.length;

    // Docker groups: one per compose project, plain `Docker` for the rest.
    const dockerGroups = [
      ...new Set(
        (this.data?.listeners ?? [])
          .filter((e) => e.kind === "docker")
          .map((e) => (e.project ? `Docker · ${e.project}` : "Docker")),
      ),
    ].sort();
    const dockerOrder = new Map(dockerGroups.map((g, i) => [g, n + 1 + i]));
    const daemonOrder = n + 1 + dockerGroups.length;

    const listeners = (this.data?.listeners ?? []).map((e) => {
      const space = e.kind === "docker" ? null : this.spaceFor(e.cwd, spaces_);
      // A 404 page's <title> ("Error") is not the app's name.
      const title = e.http != null && e.http < 400 ? e.title || null : null;
      const dir = e.cwd && e.cwd !== "/" ? shortPath(e.cwd, h) : null;
      const daemon = e.kind === "app" ? DAEMONS[e.port] : null;
      const label =
        title || (e.container ? e.container : null) || (dir ? dir.split("/").pop() : null) || daemon || space?.name || e.proc;
      // Groups: the user's spaces in sidebar order, then `Other` for dev
      // servers outside every space, then Docker (per compose project), then
      // the Mac's daemons. A stray folder must not become a one-row group
      // named by its path.
      let group, order;
      if (space) {
        group = space.name;
        order = orderOf.get(space.folder) ?? n;
      } else if (e.kind === "docker") {
        group = e.project ? `Docker · ${e.project}` : "Docker";
        order = dockerOrder.get(group);
      } else if (e.kind === "app") {
        group = "macOS apps and daemons";
        order = daemonOrder;
      } else if (!dir) {
        group = e.proc || "Other"; // no cwd (Windows): group by process name
        order = n;
      } else {
        group = "Other";
        order = n;
      }
      return {
        ...e,
        key: `up:${e.port}`,
        space,
        title,
        label,
        group,
        order,
        repo: e.cwd,
        expect: null,
        conflict: false,
      };
    });

    const missing = [];
    for (const want of this.data?.expected ?? []) {
      const holder = listeners.find((e) => e.port === want.port);
      if (holder) {
        // Expected and held — but by whom? A port is not a service.
        const cwd = holder.cwd && (ci ? holder.cwd.toLowerCase() : holder.cwd);
        const folder = ci ? want.folder.toLowerCase() : want.folder;
        holder.expect = want;
        holder.conflict = Boolean(cwd && holder.kind !== "docker" && !cwd.startsWith(folder));
        continue;
      }
      const space = this.spaceFor(want.folder, spaces_);
      missing.push({
        kind: "missing",
        key: `down:${want.port}:${want.name}`,
        port: want.port,
        name: want.name,
        label: want.name,
        run: want.run,
        source: want.source,
        health: want.health,
        folder: want.folder,
        space,
        group: space?.name || "Other",
        order: space ? orderOf.get(space.folder) ?? n : n,
        repo: want.folder,
      });
    }

    // Died rows: a dev/docker port that was up on the last poll and is gone
    // now — unless the panel stopped it, or a declaration already tells that
    // story. Entries age out after ten minutes.
    if (!this.isDemo) {
      const now = Date.now();
      const declared = new Set((this.data?.expected ?? []).map((w) => w.port));
      const upNow = new Set(listeners.filter((e) => e.kind !== "app").map((e) => e.port));
      for (const [port, prev] of this.lastUp ?? new Map()) {
        if (upNow.has(port) || declared.has(port) || this.stopped.has(port)) continue;
        if (!this.died.has(port)) {
          this.died.set(port, {
            port,
            label: prev.label,
            group: prev.group,
            proc: prev.proc,
            container: prev.container,
            at: now,
          });
          this.collapsed.delete(prev.group); // a death must not stay folded away
        }
      }
      for (const [port, d] of [...this.died]) {
        if (upNow.has(port) || declared.has(port) || now - d.at > 10 * 60 * 1000) this.died.delete(port);
      }
      this.lastUp = new Map(
        listeners
          .filter((e) => e.kind !== "app")
          .map((e) => [e.port, { label: e.label, group: e.group, proc: e.proc, container: e.container }]),
      );
    }

    // A died row joins the group it was last seen in.
    const groupOrder = new Map();
    for (const e of [...listeners, ...missing]) groupOrder.set(e.group, e.order);

    let rows = [
      ...listeners,
      ...missing,
      ...[...this.died.values()].map((d) => ({
        ...d,
        kind: "died",
        key: `died:${d.port}`,
        order: groupOrder.get(d.group) ?? n,
        repo: null,
      })),
    ];
    if (this.filter === "mine") rows = rows.filter((e) => e.kind !== "app");

    // `s`: the space groups reorder by how many live rows each holds; Other,
    // Docker and the daemons stay pinned after them.
    if (this.sortBusy) {
      const seen = [];
      for (const e of rows) if (e.order < n && !seen.includes(e.group)) seen.push(e.group);
      const live = new Map();
      for (const e of rows) if (e.order < n && e.kind !== "missing" && e.kind !== "died") live.set(e.group, (live.get(e.group) ?? 0) + 1);
      seen.sort((a, b) => (live.get(b) ?? 0) - (live.get(a) ?? 0));
      const busyOrder = new Map(seen.map((g, i) => [g, i]));
      for (const e of rows) if (e.order < n) e.order = busyOrder.get(e.group) ?? n;
    }

    // Search narrows to rows that mention the query; groups without a match
    // disappear, and folded groups open while searching.
    if (this.query) {
      const q = this.query.toLowerCase();
      rows = rows.filter((e) =>
        [e.label, e.group, e.proc, e.container, e.cmd, e.title, e.name, `localhost:${e.port}`, String(e.port)]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
    }

    const liveness = (e) => (e.kind === "died" ? 1 : e.kind === "missing" ? 2 : 0);
    return {
      // Within a group: live rows first (a down row must not hide among up
      // rows by port), the recently dead next, projects clustered, then port.
      rows: rows.sort(
        (a, b) =>
          a.order - b.order ||
          liveness(a) - liveness(b) ||
          String(a.repo ?? "").localeCompare(String(b.repo ?? "")) ||
          a.port - b.port,
      ),
      missing,
      listeners,
    };
  }

  // j/k (or the arrows) move the selection among the displayed rows; enter
  // opens it, or starts it when it is a declared-but-missing service.
  moveSel(rows, dir, cx) {
    if (!rows.length) return;
    const i = rows.findIndex((e) => e.key === this.sel);
    const next = i < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, i + dir));
    this.sel = rows[next].key;
    cx.notify();
  }

  openSel(rows, cx) {
    const e = rows.find((r) => r.key === this.sel);
    if (!e) return;
    if (e.kind === "missing") {
      if (e.run) this.start(e, cx);
    } else if (e.kind !== "died" && e.http != null && e.http < 400) {
      this.act(e, "open", cx);
    }
  }

  start(e, cx) {
    if (this.isDemo || !e.run || this.starting[e.name]) return;
    this.starting[e.name] = true;
    const shell =
      PLATFORM === "windows" ? ["powershell", "-NoProfile", "-Command", e.run] : [PLATFORM === "linux" ? "/bin/sh" : "/bin/zsh", "-lc", e.run];
    const args = { name: e.name, folder: e.folder, argv: shell };
    if (e.space?.id) args.space = e.space.id;
    run("tab.new", args);
    this.note = `Started ${e.name} (:${e.port}) — ${e.run}`;
    cx.timer.after(3000, (cx) => {
      delete this.starting[e.name];
      this.refresh(cx);
    });
    cx.notify();
  }

  act(e, what, cx) {
    if (what === "open") {
      const url = `http://localhost:${e.port}/`;
      const opener = PLATFORM === "windows" ? ["cmd", ["/c", "start", "", url]] : PLATFORM === "linux" ? ["xdg-open", [url]] : ["open", [url]];
      exec(opener[0], opener[1]).catch(() => {});
      return;
    }
    if (what === "copy") {
      const url = `http://localhost:${e.port}`;
      const cmd =
        PLATFORM === "windows"
          ? ["cmd", ["/c", `echo ${url}| clip`]]
          : ["sh", ["-c", `printf %s ${shq(url)} | ${PLATFORM === "linux" ? "wl-copy 2>/dev/null || xclip -selection clipboard" : "pbcopy"}`]];
      exec(cmd[0], cmd[1])
        .then(() => notify({ title: "Copied", body: url, level: "info", timeout: 1500 }))
        .catch(() => {});
      return;
    }
    if (what === "stop") {
      if (this.armed !== e.port) {
        this.armed = e.port;
        cx.notify();
        return;
      }
      this.armed = null;
      this.stopped.add(e.port); // an intentional stop is not a death
      cx.notify();
      cx.spawn(async (cx) => {
        for (const pid of e.pids ?? [e.pid]) {
          const kill = PLATFORM === "windows" ? ["taskkill", ["/PID", String(pid), "/T", "/F"]] : ["kill", ["-TERM", String(pid)]];
          await exec(kill[0], kill[1]).catch(() => {});
        }
        this.note = `Sent stop to ${e.proc}${e.container ? ` (${e.container})` : ""} on :${e.port}`;
        notify({ title: `Stopped :${e.port}`, body: this.note, level: "info", timeout: 2000 });
        cx.timer.after(700, (cx) => this.refresh(cx));
        cx.notify();
      });
      return;
    }
  }

  pill(t, label, color, extra) {
    return div()
      .px(6)
      .h(18)
      .flex()
      .items_center()
      .rounded(5)
      .bg(extra ?? t.raised)
      .text_size(10.5)
      .font_family(MONO)
      .text_color(color)
      .child(label);
  }

  button(t, id, icon, on, tint, size = 12) {
    return div()
      .id(id)
      .w(22)
      .h(22)
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => on(cx))
      .child(svg(icon).size(size).text_color(tint));
  }

  row(t, e, cx) {
    const ok = e.http != null && e.http < 400;
    const statusColor = e.http == null ? t.dim : e.http >= 500 ? t.ansi1 : e.http >= 400 ? t.ansi3 : t.ansi2;
    const armed = this.armed === e.port;
    const script = (e.cmd ?? "")
      .split(/\s+/)
      .filter((a) => /\.(js|mjs|cjs|ts|py|rb|php|jar|go)$/.test(a))
      .pop();
    const up = fmtUp(e.uptime);
    const sub = [
      `localhost:${e.port}`,
      e.container ?? e.proc,
      script ? script.split("/").pop() : null,
      up ? `up ${up}` : null,
    ]
      .filter(Boolean)
      .join("  ·  ");
    return h_flex()
      .id(`port-${e.port}`)
      .h(44)
      .px(8)
      .gap(9)
      .items_center()
      .rounded(8)
      .when(ok, (el) => el.cursor_pointer())
      .hover((s) => s.bg(t.hover))
      .when(this.sel === e.key, (el) => el.bg(t.raised))
      .when(ok, (el) => el.on_click((_e, cx) => this.act(e, "open", cx)))
      .on_mouse_down("right", (_e, cx) => this.act(e, "copy", cx))
      .child(svg(iconFor(e)).size(16).text_color(e.kind === "app" ? t.dim : t.foreground))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            div()
              .truncate()
              .text_size(12.5)
              .font_medium()
              .text_color(e.kind === "app" ? t.muted : t.foreground)
              .child(e.label ?? e.proc),
          )
          .child(div().truncate().text_size(11).font_family(MONO).text_color(t.dim).child(sub)),
      )
      .when(Boolean(e.expect), (el) =>
        el.child(svg(CHROME("check")).size(11).text_color(e.conflict ? t.ansi3 : t.ansi2)),
      )
      .child(this.pill(t, e.http == null ? "tcp" : String(e.http), statusColor))
      .when(ok, (el) => el.child(this.button(t, `pt-open-${e.port}`, OWN("open"), (cx) => this.act(e, "open", cx), t.muted)))
      .child(this.button(t, `pt-stop-${e.port}`, CHROME("x"), (cx) => this.act(e, "stop", cx), armed ? t.ansi1 : t.dim));
  }

  // A declared service that nothing is listening on.
  missingRow(t, e, cx) {
    const busy = Boolean(this.starting[e.name]);
    return h_flex()
      .id(`missing-${e.name}-${e.port}`)
      .h(44)
      .px(8)
      .gap(9)
      .items_center()
      .rounded(8)
      .hover((s) => s.bg(t.hover))
      .when(this.sel === e.key, (el) => el.bg(t.raised))
      .child(svg(OWN("play")).size(13).text_color(t.ansi3))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().text_size(12.5).font_medium().text_color(t.muted).child(e.name))
          .child(
            div()
              .truncate()
              .text_size(11)
              .font_family(MONO)
              .text_color(t.dim)
              .child(
                [`expected :${e.port}`, e.folder.split("/").pop(), e.run ?? "no run command", e.source]
                  .filter(Boolean)
                  .join("  ·  "),
              ),
          ),
      )
      .child(this.pill(t, busy ? "starting" : "down", busy ? t.working : t.ansi3))
      .when(Boolean(e.run), (el) =>
        el.child(
          div()
            .id(`start-${e.name}-${e.port}`)
            .px(9)
            .h(22)
            .flex()
            .items_center()
            .rounded(6)
            .border(1)
            .border_color(t.input)
            .bg(t.raised)
            .text_size(11)
            .font_medium()
            .text_color(busy ? t.dim : t.foreground)
            .when(!busy, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover)))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.start(e, cx))
            .child(busy ? "Starting…" : "Start"),
        ),
      );
  }

  // A port that was up on the last poll and is gone now.
  diedRow(t, e) {
    return h_flex()
      .id(`died-${e.port}`)
      .h(44)
      .px(8)
      .gap(9)
      .items_center()
      .rounded(8)
      .hover((s) => s.bg(t.hover))
      .when(this.sel === e.key, (el) => el.bg(t.raised))
      .child(svg(ICON("program")).size(16).text_color(t.dim))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().text_size(12.5).font_medium().text_color(t.muted).child(e.label ?? e.proc))
          .child(
            div()
              .truncate()
              .text_size(11)
              .font_family(MONO)
              .text_color(t.dim)
              .child([`was localhost:${e.port}`, e.container ?? e.proc].filter(Boolean).join("  ·  ")),
          ),
      )
      .child(this.pill(t, `died ${fmtAgo(e.at)}`, t.dim));
  }

  chip(t, label, value, count) {
    const on = this.filter === value;
    return div()
      .id(`pt-chip-${value}`)
      .px(9)
      .h(22)
      .flex()
      .items_center()
      .gap(5)
      .rounded(6)
      .bg(on ? t.raised : t.popover)
      .border(1)
      .border_color(on ? t.border : t.popover)
      .text_size(11.5)
      .text_color(on ? t.foreground : t.muted)
      .cursor_pointer()
      .on_click((_e, cx) => {
        this.filter = value;
        cx.notify();
      })
      .child(label)
      .child(div().text_size(10.5).font_family(MONO).text_color(t.dim).child(String(count)));
  }

  render(cx) {
    const t = theme();
    const all = this.data?.listeners ?? [];
    const { rows, missing } = this.plan();
    const mine = all.filter((e) => e.kind !== "app").length;
    // Merge by name, not adjacency: two spaces can share a name and sit at
    // different sidebar positions.
    const groups = [];
    const byGroup = new Map();
    for (const e of rows) {
      const g = byGroup.get(e.group);
      if (g) g.rows.push(e);
      else {
        const ng = { name: e.group, rows: [e] };
        byGroup.set(e.group, ng);
        groups.push(ng);
      }
    }
    const hidden = all.filter((e) => e.kind === "app").length;
    const quiet = (this.data?.containers ?? []).filter((c) => !all.some((e) => e.container === c.name));
    return v_flex()
      .id("berth")
      .track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => {
        // Typing belongs to the search box; its wrapper handles Esc there.
        if (this.searchFocused) return;
        if (e.key === "escape") {
          if (this.query) {
            this.search.set_value("");
            this.query = "";
            cx.notify();
            return;
          }
          if (props()?.overlay) closeOverlay(props().overlay);
        } else if (e.key === "/") {
          this.search.focus();
        } else if (e.key === "r") {
          this.refresh(cx);
        } else if (e.key === "a") {
          this.filter = this.filter === "all" ? "mine" : "all";
          cx.notify();
        } else if (e.key === "s") {
          this.sortBusy = !this.sortBusy;
          cx.notify();
        } else if (e.key === "j" || e.key === "down") {
          this.moveSel(rows, 1, cx);
        } else if (e.key === "k" || e.key === "up") {
          this.moveSel(rows, -1, cx);
        } else if (e.key === "enter") {
          this.openSel(rows, cx);
        }
      })
      .size_full()
      .min_h(0)
      .p(14)
      .gap(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().text_size(14).font_semibold().child("Berth"))
          .child(div().text_size(11).font_family(MONO).text_color(t.dim).child(`${mine} listening`))
          .when(this.sortBusy, (el) =>
            el.child(div().text_size(11).font_family(MONO).text_color(t.dim).child("· by activity")),
          )
          .when(missing.length > 0, (el) =>
            el.child(div().text_size(11).font_family(MONO).text_color(t.ansi3).child(`· ${missing.length} missing`)),
          )
          .when(this.isDemo, (el) => el.child(this.pill(t, "demo", t.ansi3)))
          .child(div().flex_1())
          .child(this.chip(t, "Mine", "mine", mine))
          .child(this.chip(t, "All", "all", all.length))
          .child(
            div()
              .id("pt-refresh")
              .w(24)
              .h(22)
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.refresh(cx))
              .child(svg(this.loading ? CHROME("spinner") : OWN("refresh")).size(13).text_color(t.muted)),
          )
          .when(Boolean(props()?.overlay), (el) =>
            el.child(
              div()
                .id("pt-close")
                .w(24)
                .h(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click(() => closeOverlay(props().overlay))
                .child(svg(CHROME("x")).size(12).text_color(t.muted)),
            ),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().text_size(12).text_color(t.ansi1).child(`probe failed: ${this.error}`)),
      )
      .child(
        h_flex()
          .items_center()
          .gap(6)
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .h(26)
              .px(8)
              .gap(6)
              .items_center()
              .rounded(6)
              .border(1)
              .border_color(t.input)
              .bg(t.raised)
              .on_key_down((e, cx) => {
                // Esc while typing: clear the query and hand the keyboard back.
                if (e.key === "escape") {
                  this.search.set_value("");
                  this.query = "";
                  this.handle.focus();
                  cx.notify();
                }
              })
              .child(svg(CHROME("search")).size(13).text_color(t.dim))
              .child(Input.new(this.search).flex_1().min_w(0).text_size(12).font_family(MONO).text_color(t.foreground)),
          )
          .when(Boolean(this.query), (el) =>
            el.child(
              this.button(t, "pt-search-clear", CHROME("x"), () => {
                this.search.set_value("");
                this.query = "";
                this.handle.focus();
              }, t.muted),
            ),
          ),
      )
      .child(
        v_flex()
          .id("pt-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(1)
          .children(
            this.data === null
              ? [div().p(10).text_size(12).text_color(t.dim).child("Looking at what's listening…")]
              : rows.length === 0
                ? [
                    div()
                      .p(10)
                      .text_size(12)
                      .text_color(t.dim)
                      .child(
                        this.query
                          ? `No listener matches “${this.query}”.`
                          : this.filter === "mine"
                            ? "Nothing of yours is listening. `a` shows the Mac's own daemons."
                            : "Nothing is listening on TCP.",
                      ),
                  ]
                : groups.flatMap((g) => {
                    const folded = !this.query && this.collapsed.has(g.name);
                    return [
                      div()
                        .id(`pt-group-${g.name}`)
                        .pt(8)
                        .pb(3)
                        .px(8)
                        .flex()
                        .items_center()
                        .gap(5)
                        .text_size(10)
                        .font_family(MONO)
                        .font_semibold()
                        .text_color(t.dim)
                        .when(!this.query, (el) =>
                          el
                            .cursor_pointer()
                            .hover((s) => s.text_color(t.foreground))
                            .on_click((_e, cx) => {
                              if (this.collapsed.has(g.name)) this.collapsed.delete(g.name);
                              else this.collapsed.add(g.name);
                              cx.notify();
                            }),
                        )
                        .child(div().w(9).child(this.query ? "" : folded ? "▸" : "▾"))
                        .child(`${g.name}  ·  ${g.rows.length}`),
                      ...(folded
                        ? []
                        : g.rows.map((e) =>
                            e.kind === "missing" ? this.missingRow(t, e, cx) : e.kind === "died" ? this.diedRow(t, e) : this.row(t, e, cx),
                          )),
                    ];
                  }),
          ),
      )
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(10.5)
              .text_color(t.dim)
              .child(
                this.note ??
                  [
                    hidden && this.filter === "mine" ? `${hidden} app daemons hidden (a)` : null,
                    quiet.length
                      ? `${quiet.length} docker containers unpublished: ${quiet.slice(0, 3).map((c) => c.name).join(", ")}${quiet.length > 3 ? "…" : ""}`
                      : null,
                    "click to open · right-click to copy · / filter · j/k select · ⏎ open · s reorder",
                  ]
                    .filter(Boolean)
                    .join("  ·  "),
              ),
          ),
      );
  }
}

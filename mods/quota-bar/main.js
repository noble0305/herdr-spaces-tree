// quota-bar: aggregates Antigravity (`agy`), Codex, and Claude Code quotas & local usage in work-bottom,
// with a detail popup on click, 5-minute active-window polling, and localStorage cache.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, layoutOptions, openOverlay, panes, props, readTextFile, setShared, shared, theme, window } from "herdr";

const CACHE_KEY = "quotaBar.cache.v3";
const PREFS_KEY = "quotaBar.prefs.v1";
const SHARED_KEY = "quota-bar.state.v3";
const CTX_KEY = "quota-bar.ctx";
const CTX_DIR = "/tmp/herdr-agy-ctx";
const REQ_KEY = "quota-bar.refreshReq";
const POLL_MS = 5 * 60 * 1000;
const MANUAL_COOLDOWN_MS = 5 * 1000;
const TICK_MS = 300;
const CTX_POLL_MS = 2000;
const INFLIGHT_TTL_MS = 25 * 1000;
const RUNTIME = (globalThis[Symbol.for("herdr.quotaBar.v2")] ??= { inflight: false, startedAt: 0 });

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const p = raw ? JSON.parse(raw) : null;
    if (p && typeof p === "object") {
      return {
        agy: p.agy !== false,
        codex: p.codex !== false,
        claude: p.claude !== false,
      };
    }
  } catch {}
  return { agy: true, codex: true, claude: true };
}

function savePrefs(next) {
  setShared("quota-bar.prefs", next);
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch {}
}

function getPrefs() {
  const s = shared("quota-bar.prefs");
  if (s && typeof s === "object") return s;
  const loaded = loadPrefs();
  setShared("quota-bar.prefs", loaded);
  return loaded;
}

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.groups)) {
      return {
        groups: parsed.groups,
        codex: parsed.codex ?? null,
        claude: parsed.claude ?? null,
        fetchedAt: parsed.fetchedAt ?? 0,
        error: parsed.error ?? null,
      };
    }
  } catch {}
  return { groups: [], codex: null, claude: null, fetchedAt: 0, error: null };
}

function saveData(data) {
  const clean = {
    groups: data.groups ?? [],
    codex: data.codex ?? null,
    claude: data.claude ?? null,
    fetchedAt: data.fetchedAt ?? 0,
    error: data.error ?? null,
  };
  setShared(SHARED_KEY, clean);
  if (!clean.error && (clean.groups.length || clean.codex || clean.claude)) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(clean)); } catch {}
  }
  return clean;
}

function getData() {
  const s = shared(SHARED_KEY);
  if (s && Array.isArray(s.groups)) {
    if ("loading" in s || !("codex" in s)) return saveData(s);
    return s;
  }
  return saveData(loadCache());
}

function isLoading() {
  if (!RUNTIME.inflight) return false;
  if (Date.now() - RUNTIME.startedAt > INFLIGHT_TTL_MS) {
    RUNTIME.inflight = false;
    return false;
  }
  return true;
}

function shortGroup(name) {
  if (/gemini/i.test(name)) return "Gemini";
  if (/claude/i.test(name)) return "Claude·GPT";
  return name.replace(/\s*models$/i, "").trim();
}

function parseUsage(stdout) {
  const json = JSON.parse(stdout);
  const rawGroups = json?.command?.data?.groups;
  if (!Array.isArray(rawGroups)) throw new Error("Unexpected agy usage output");
  return rawGroups.map((g) => {
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
    const ordered = [...rawBuckets].sort((a, b) => (a.window === "5h" ? -1 : b.window === "5h" ? 1 : 0));
    return {
      name: g.name ?? "Models",
      shortName: shortGroup(g.name ?? "Models"),
      models: (g.description ?? "").replace(/^Models within this group:\s*/i, "").trim(),
      buckets: ordered.map((b) => ({
        id: b.id ?? b.window ?? b.name,
        window: b.window === "5h" ? "5h" : "weekly",
        label: b.window === "5h" ? "5-Hour Limit" : "Weekly Limit",
        shortLabel: b.window === "5h" ? "5h" : "W",
        pct: Math.max(0, Math.min(100, Math.round((b.remaining_fraction ?? 0) * 100))),
        fraction: Math.max(0, Math.min(1, Number(b.remaining_fraction ?? 0))),
        resetAt: b.reset_time ? Date.parse(b.reset_time) || 0 : 0,
      })),
    };
  });
}

function formatRemaining(resetAt, now) {
  if (!resetAt) return "";
  const diff = resetAt - now;
  if (diff <= 0) return "resetting";
  return formatSpan(diff);
}

function formatSpan(ms) {
  const mins = Math.max(1, Math.ceil(ms / 60000));
  if (mins >= 1440) return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  if (mins >= 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${mins}m`;
}

function bucketEstimate(b, now) {
  const winMs = b.winMs || (b.window === "5h" ? 5 * 3600000 : b.window === "monthly" ? 30 * 86400000 : 7 * 86400000);
  const remFrac = typeof b.fraction === "number" ? b.fraction : b.pct / 100;
  const remMs = b.resetAt ? Math.max(0, b.resetAt - now) : 0;
  if (b.pct <= 0) {
    return { fast: false, short: "", detail: remMs > 0 ? `已耗尽 · ${formatSpan(remMs)} 后重置` : "已耗尽 · 即将重置" };
  }
  const elapsedMs = Math.max(0, Math.min(winMs, winMs - remMs));
  const elapsedFrac = elapsedMs / winMs;
  const usedFrac = Math.max(0, 1 - remFrac);
  if (!b.resetAt || elapsedFrac < 0.02 || usedFrac < 0.01) {
    return { fast: false, short: "", detail: usedFrac < 0.01 ? "几乎未消耗 · 充裕" : "周期刚开启" };
  }
  const pace = usedFrac / elapsedFrac;
  const etaMs = (remFrac / usedFrac) * elapsedMs;
  const etaStr = etaMs > 30 * 86400000 ? ">30d" : `~${formatSpan(etaMs)}`;
  if (etaMs < remMs) {
    return {
      fast: true,
      urgent: etaMs <= remMs * 0.4,
      short: `耗尽${etaStr}`,
      detail: `${pace.toFixed(1)}× 速率 · 按当前节奏约 ${formatSpan(etaMs)} 后耗尽`,
    };
  }
  return {
    fast: false,
    short: `余${etaStr}`,
    detail: `${pace.toFixed(1)}× 速率 · 预计可撑 ${etaStr}（可持续至重置）`,
  };
}

function formatAgo(ts, now) {
  if (!ts) return "never";
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

function tone(t, pct) {
  if (pct <= 0) return t.ansi1;
  if (pct < 25) return t.blocked;
  return t.ansi2;
}

function ctxTone(t, usedPct) {
  if (usedPct >= 85) return t.ansi1;
  if (usedPct >= 70) return t.blocked;
  return t.ansi2;
}

function formatTokens(n) {
  if (!n || n <= 0) return "0";
  if (n >= 1000000) {
    const m = n / 1048576;
    return Math.abs(m - Math.round(m)) < 0.08 ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

function focusedAgyTerminal() {
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const term = f?.terminal || pane?.terminal || null;
  if (!term || term.includes("/")) return null;
  const sig = `${pane?.app ?? ""} ${pane?.program?.key ?? ""} ${pane?.program?.name ?? ""}`;
  return /antigravity|agy/i.test(sig) ? term : null;
}

function getCtx() {
  const c = shared(CTX_KEY);
  return c && typeof c === "object" ? c : null;
}

export default class QuotaBar extends View {
  init(_props, cx) {
    this.isPopup = Boolean(props()?.popup);
    this.reqSeen = shared(REQ_KEY)?.n ?? 0;
    this.seenAt = getData().fetchedAt;
    this.seenLoading = isLoading();
    this.seenCtxKey = "";
    this.ctxTerm = null;
    this.ctxLastRead = 0;
    this.ctxReading = false;
    this.lastLabelSec = 0;

    if (this.isPopup) {
      this.focus = cx.focus_handle();
      this.focus.focus();
      if (!checking() && !getData().groups.length) this.requestRefresh();
      cx.timer.every(300, (cx) => this.syncView(cx));
      return;
    }

    if (checking()) return;
    RUNTIME.inflight = false;
    getData();

    const cur = getData();
    const needsMulti = (!cur.codex?.buckets?.length && !cur.claude?.available) || Boolean(cur.codex?.error);
    if (layoutOptions().quota_bar !== false && (needsMulti || !cur.fetchedAt || Date.now() - cur.fetchedAt >= POLL_MS)) {
      this.runFetch(cx, needsMulti);
    }
    cx.timer.every(TICK_MS, (cx) => {
      if (layoutOptions().quota_bar === false) return;
      const req = shared(REQ_KEY);
      if (req?.n && req.n !== this.reqSeen) {
        this.reqSeen = req.n;
        setShared(REQ_KEY, null);
        this.runFetch(cx, true);
      } else {
        const st = getData();
        if (window()?.active !== false && (!st.fetchedAt || Date.now() - st.fetchedAt >= POLL_MS)) {
          this.runFetch(cx, false);
        }
      }
      this.pollContext(cx);
      this.syncView(cx);
    });
  }

  pollContext(cx) {
    if (checking() || this.ctxReading) return;
    const term = focusedAgyTerminal();
    const now = Date.now();
    if (!term) {
      if (this.ctxTerm !== null || getCtx() !== null) {
        this.ctxTerm = null;
        setShared(CTX_KEY, null);
        cx.notify();
      }
      return;
    }
    const switched = term !== this.ctxTerm;
    if (!switched && now - this.ctxLastRead < CTX_POLL_MS) return;
    this.ctxTerm = term;
    this.ctxLastRead = now;
    this.ctxReading = true;
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(`${CTX_DIR}/${term}.json`);
        if (this.ctxTerm !== term) return;
        const parsed = raw ? JSON.parse(raw) : null;
        const next = parsed && parsed.size > 0 ? parsed : { terminal: term, pending: true };
        setShared(CTX_KEY, next);
      } catch {
        if (this.ctxTerm === term) setShared(CTX_KEY, { terminal: term, pending: true });
      } finally {
        this.ctxReading = false;
        cx.notify();
      }
    });
  }

  requestRefresh() {
    setShared(REQ_KEY, { n: Date.now() });
  }

  runFetch(cx, force) {
    if (checking() || isLoading()) return;
    const cur = getData(), now = Date.now();
    if (!force && cur.fetchedAt && now - cur.fetchedAt < POLL_MS) return;
    if (force && cur.fetchedAt && now - cur.fetchedAt < MANUAL_COOLDOWN_MS && !cur.error) return;

    RUNTIME.inflight = true;
    RUNTIME.startedAt = now;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/quota-bar/multi-quota.py`;
        const py = await exec("python3", [script], { timeout: 20000 }).catch(() => null);
        if (py && py.code === 0 && py.stdout?.trim()) {
          const parsed = JSON.parse(py.stdout);
          const agyGroups = Array.isArray(parsed?.agy?.groups) ? parsed.agy.groups : [];
          saveData({
            groups: agyGroups,
            codex: parsed?.codex ?? null,
            claude: parsed?.claude ?? null,
            fetchedAt: parsed.fetchedAt || Date.now(),
            error: agyGroups.length || parsed?.codex?.available || parsed?.claude?.available ? null : (parsed?.agy?.error || "Quota unavailable"),
          });
        } else {
          const r = await exec("agy", ["usage", "--json"], { timeout: 15000 });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 140));
          const groups = parseUsage(r.stdout);
          saveData({ groups, codex: getData().codex, claude: getData().claude, fetchedAt: Date.now(), error: null });
        }
      } catch (e) {
        const prev = getData();
        saveData({
          groups: prev.groups,
          codex: prev.codex,
          claude: prev.claude,
          fetchedAt: cur.fetchedAt || Date.now(),
          error: String(e?.message || e).slice(0, 120),
        });
      } finally {
        RUNTIME.inflight = false;
        this.seenAt = getData().fetchedAt;
        this.seenLoading = false;
        cx.notify();
      }
    });
  }

  syncView(cx) {
    const st = getData(), loading = isLoading(), now = Date.now(), c = getCtx();
    const ctxKey = c ? `${c.terminal}:${c.updatedAt ?? 0}:${c.pending ? 1 : 0}` : "";
    const labelTick = Math.floor(now / 15000);
    if (st.fetchedAt !== this.seenAt || loading !== this.seenLoading || ctxKey !== this.seenCtxKey || labelTick !== this.lastLabelSec) {
      this.seenAt = st.fetchedAt;
      this.seenLoading = loading;
      this.seenCtxKey = ctxKey;
      this.lastLabelSec = labelTick;
      cx.notify();
    }
  }

  openPopup() {
    const hasCtx = Boolean(getCtx());
    openOverlay({ mod: "quota-bar", kind: "popup", width: 392, height: hasCtx ? 520 : 460, props: { popup: true } });
  }

  renderProviderBucketsCard(title, subtitle, buckets, extraLine, errorMsg, t, now) {
    return v_flex().p(10).gap(7).rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(h_flex().items_center().justify_between().gap(6)
        .child(div().text_size(12.5).font_semibold().child(title))
        .when(Boolean(subtitle), (el) => el.child(div().px(6).py(1).rounded(4).bg(t.raised).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(subtitle))))
      .when(Boolean(extraLine), (el) => el.child(div().text_size(11).text_color(t.muted).child(extraLine)))
      .when(Boolean(errorMsg) && (!buckets || !buckets.length), (el) => el.child(div().text_size(11).text_color(t.dim).child(errorMsg)))
      .children((buckets ?? []).map((b) => {
        const c = tone(t, b.pct);
        const reset = formatRemaining(b.resetAt, now);
        const est = bucketEstimate(b, now);
        return v_flex().gap(3)
          .child(h_flex().items_center().justify_between().text_size(11.5)
            .child(div().text_color(t.muted).child(b.label))
            .child(h_flex().gap(6).items_center()
              .when(Boolean(reset), (el) => el.child(div().text_size(11).text_color(t.dim).child(`resets in ${reset}`)))
              .child(div().font_semibold().text_color(c).child(`${b.pct}%`))))
          .child(h_flex().h(5).w_full().rounded_full().bg(t.hover).overflow_hidden()
            .child(div().h_full().rounded_full().w(`${b.pct}%`).bg(c)))
          .when(Boolean(est.detail), (el) => el.child(div().text_size(10.5)
            .text_color(est.fast ? (est.urgent ? t.ansi1 : t.blocked) : t.dim)
            .child(est.detail)));
      }));
  }

  renderProviderCompact(name, buckets, t, now, showReset = true) {
    if (!buckets || !buckets.length) return null;
    const minPct = buckets.reduce((m, b) => Math.min(m, b.pct), 100);
    const items = [];
    buckets.forEach((b, idx) => {
      if (idx > 0) items.push(div().text_color(t.dim).child("·"));
      const low = b.pct < 25;
      const reset = showReset ? formatRemaining(b.resetAt, now) : "";
      items.push(h_flex().gap(3).items_center()
        .child(div().text_color(low ? tone(t, b.pct) : t.foreground).when(b.pct === 0, (el) => el.font_medium()).child(`${b.shortLabel} ${b.pct}%`))
        .when(Boolean(reset) && low, (el) => el.child(div().text_color(tone(t, b.pct)).child(`(${reset})`))));
    });
    return h_flex().gap(5).items_center()
      .child(div().size(6).rounded_full().flex_none().bg(tone(t, minPct)))
      .child(div().text_color(t.muted).font_medium().child(name))
      .children(items);
  }

  renderGroupSummary(g, t, now) {
    const minPct = g.buckets.reduce((m, b) => Math.min(m, b.pct), 100);
    const items = [];
    g.buckets.forEach((b, idx) => {
      if (idx > 0) items.push(div().text_color(t.dim).child("·"));
      const low = b.pct < 25;
      const reset = formatRemaining(b.resetAt, now);
      const est = bucketEstimate(b, now);
      items.push(h_flex().gap(3).items_center()
        .child(div().text_color(low ? tone(t, b.pct) : t.foreground).when(b.pct === 0, (el) => el.font_medium()).child(`${b.shortLabel} ${b.pct}%`))
        .when(Boolean(reset), (el) => el.child(div().text_color(low ? tone(t, b.pct) : t.dim).child(`(${reset})`)))
        .when(Boolean(est.short), (el) => el.child(div()
          .text_color(est.fast ? (est.urgent ? t.ansi1 : t.blocked) : t.dim)
          .child(est.short))));
    });
    return h_flex().gap(5).items_center()
      .child(div().size(6).rounded_full().flex_none().bg(tone(t, minPct)))
      .child(div().text_color(t.muted).font_medium().child(g.shortName))
      .children(items);
  }

  renderContextCard(c, t) {
    if (!c) return null;
    if (c.pending) {
      return v_flex().p(10).gap(3).rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(div().text_size(12).font_semibold().child("Current Context Window"))
        .child(div().text_size(11).text_color(t.dim).child("Waiting for statusLine data (restart or start a new agy session to activate)."));
    }
    const col = ctxTone(t, c.usedPct);
    const barPct = Math.max(0, Math.min(100, Math.round(c.usedPct)));
    return v_flex().p(10).gap(6).rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(h_flex().items_center().justify_between().gap(6)
        .child(div().text_size(12.5).font_semibold().child("Current Context"))
        .when(Boolean(c.model), (el) => el.child(div().text_size(11).text_color(t.dim).truncate().child(c.model))))
      .child(h_flex().items_center().justify_between().text_size(11.5)
        .child(div().text_color(t.muted).child(`${formatTokens(c.usedTokens)} / ${formatTokens(c.size)}`))
        .child(div().font_semibold().text_color(col).child(`${c.usedPct}% used`)))
      .child(h_flex().h(5).w_full().rounded_full().bg(t.hover).overflow_hidden()
        .child(div().h_full().rounded_full().w(`${barPct}%`).bg(col)));
  }

  renderPopup(cx) {
    const t = theme(), st = getData(), loading = isLoading(), now = Date.now(), ctx = getCtx(), prefs = getPrefs();
    const onCooldown = Boolean(st.fetchedAt && now - st.fetchedAt < MANUAL_COOLDOWN_MS && !st.error);
    const togglePref = (key) => {
      const next = { ...getPrefs(), [key]: !getPrefs()[key] };
      savePrefs(next);
      cx.notify();
    };
    const codex = st.codex;
    const claude = st.claude;
    const claudeExtra = claude?.available
      ? `今日 ${formatTokens(claude.todayTokens || 0)} tok (${claude.todayCalls || 0} calls) · 7d ${formatTokens(claude.weekTokens || 0)}`
      : "";
    const codexExtra = codex?.available && codex.todayTokens > 0
      ? `今日 ${formatTokens(codex.todayTokens)} tok (${codex.sessionsToday || 0} sessions)`
      : "";

    return v_flex().id("quota-popup").track_focus(this.focus).size_full().p(14).gap(10).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); }
      })
      .child(h_flex().items_center().justify_between().gap(8)
        .child(h_flex().gap(7).items_center()
          .child(svg("mods/workspace-chrome/clock.svg").size(14).flex_none().text_color(t.muted))
          .child(div().text_size(13.5).font_semibold().child("Multi-Provider Quota")))
        .child(h_flex().id("qb-refresh").h(26).px(9).gap(5).items_center().rounded(7).border_1().border_color(t.border)
          .bg(t.raised).text_size(11.5).text_color(loading || onCooldown ? t.dim : t.foreground)
          .cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (loading || onCooldown) return;
            this.requestRefresh();
            cx.notify();
          })
          .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().when(loading, el => el.spin(900)))
          .child(loading ? "Refreshing…" : onCooldown ? "Updated" : "Refresh")))
      .child(v_flex().id("qb-cards").flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .when(Boolean(ctx), (el) => el.child(this.renderContextCard(ctx, t)))
        .when(st.groups.length === 0 && !codex?.available && !claude?.available, (el) => el.child(div().p(12).rounded(8).bg(t.background).text_color(t.dim)
          .child(loading ? "Fetching Antigravity / Codex / Claude usage…" : st.error ? `Error: ${st.error}` : "No quota data yet.")))
        .children(st.groups.map((g) => this.renderProviderBucketsCard(`Antigravity · ${g.shortName}`, null, g.buckets, g.models, null, t, now)))
        .when(Boolean(codex?.available), (el) => el.child(this.renderProviderBucketsCard(
          "Codex",
          codex.plan ? `${codex.plan}` : (codex.source || null),
          codex.buckets,
          codexExtra,
          codex.error,
          t,
          now,
        )))
        .when(Boolean(claude?.available), (el) => el.child(this.renderProviderBucketsCard(
          "Claude Code",
          claude.mode === "api" ? `API · ${claude.plan || "Custom"}` : (claude.plan || "Subscription"),
          claude.buckets,
          claudeExtra,
          claude.buckets?.length ? null : (claude.error || null),
          t,
          now,
        ))))
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(div().text_color(t.dim).child("底栏显示:"))
        .children([
          ["agy", "Antigravity"],
          ["codex", "Codex"],
          ["claude", "Claude"],
        ].map(([k, lbl]) => {
          const on = prefs[k] !== false;
          return h_flex().id(`qb-tog-${k}`).h(21).px(7).gap(4).items_center().rounded(5).cursor_pointer()
            .border_1().border_color(on ? t.accent + "66" : t.border)
            .bg(on ? t.accent + "1f" : t.background).text_color(on ? t.foreground : t.dim)
            .on_click(() => togglePref(k))
            .child(div().size(5).rounded_full().bg(on ? t.ansi2 : t.dim))
            .child(lbl);
        })))
      .child(h_flex().items_center().justify_between().text_size(11).text_color(st.error ? t.ansi1 : t.dim)
        .child(div().truncate().child(st.error ? `Last error: ${st.error}` : "Source: agy + codex + claude · auto 5m"))
        .child(div().flex_none().child(`Updated ${formatAgo(st.fetchedAt, now)}`)));
  }

  render(cx) {
    if (this.isPopup) return this.renderPopup(cx);
    if (layoutOptions().quota_bar === false) return div().id("quota-bar-hidden").size_full();

    const t = theme(), st = getData(), loading = isLoading(), now = Date.now(), ctx = getCtx(), prefs = getPrefs();
    const ctxReady = Boolean(ctx && !ctx.pending && ctx.size > 0);
    const clickable = (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => this.openPopup())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.runFetch(cx, true);
      });

    const segments = [];
    if (prefs.agy !== false) {
      for (const g of st.groups) {
        segments.push(this.renderGroupSummary(g, t, now));
      }
    }
    if (prefs.codex !== false && st.codex?.available && st.codex.buckets?.length) {
      segments.push(this.renderProviderCompact("Codex", st.codex.buckets, t, now));
    }
    if (prefs.claude !== false && st.claude?.available) {
      if (st.claude.buckets?.length) {
        segments.push(this.renderProviderCompact("Claude", st.claude.buckets, t, now));
      } else if ((st.claude.todayTokens ?? 0) > 0) {
        segments.push(h_flex().gap(4).items_center()
          .child(div().size(6).rounded_full().flex_none().bg(t.accent))
          .child(div().text_color(t.muted).font_medium().child("Claude"))
          .child(div().text_color(t.foreground).child(`${formatTokens(st.claude.todayTokens)}`)));
      }
    }

    return h_flex().id("quota-bar").size_full().px(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
      .child(clickable(h_flex().id("quota-bar-left").flex_1().min_w(0).overflow_hidden().h(20).px(6).gap(8).items_center().rounded(6)
        .tooltip("Antigravity · Codex · Claude 配额与本地消耗（左键详情与开关 · 右键立即刷新）")
        .child(h_flex().gap(5).items_center()
          .child(svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(t.dim)))
        .when(segments.length === 0, (el) => el.child(div().text_color(st.error ? t.ansi1 : t.dim)
          .child(loading ? "Loading quota…" : st.error ? "Quota unavailable (click to inspect)" : "Waiting for quota…")))
        .children(segments.flatMap((row, idx) => idx === 0 ? [row] : [div().w(1).h(10).bg(t.border), row]))
        .when(ctxReady, (el) => el
          .child(div().w(1).h(10).bg(t.border))
          .child(h_flex().gap(5).items_center()
            .child(div().size(6).rounded_full().flex_none().bg(ctxTone(t, ctx.usedPct)))
            .child(div().text_color(t.muted).font_medium().child("Ctx"))
            .child(div().text_color(ctx.usedPct >= 70 ? ctxTone(t, ctx.usedPct) : t.foreground).child(`${Math.round(ctx.usedPct)}%`))
            .child(div().text_color(t.dim).child(`(${formatTokens(ctx.usedTokens)}/${formatTokens(ctx.size)})`))))))
      .child(clickable(h_flex().id("quota-bar-right").h(20).px(6).gap(5).items_center().rounded(6)
        .tooltip("Click for details · Right-click to refresh")
        .child(div().text_color(st.error ? t.ansi1 : t.dim)
          .child(loading ? "Refreshing…" : st.error ? "Stale" : formatAgo(st.fetchedAt, now)))
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).flex_none().text_color(t.dim))));
  }
}

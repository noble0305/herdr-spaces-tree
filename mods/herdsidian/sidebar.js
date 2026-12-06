// Right sidebar state shared by the sidebar, the toolbar mod and the key router. Canonical copy:
// lib/sidebar.js. Pure (no Herdr or GPUI imports), so Node tests import it.
import { SIDEBAR_TABS } from "./keys.js";

// shared() key holding { tab }: shared (not localStorage) because several mods read it.
export const SIDEBAR_STORE = "herdsidian.sidebar";

export const readSidebar = (raw) => ({ tab: SIDEBAR_TABS.includes(raw?.tab) ? raw.tab : "notes" });

// A key or toolbar click that asks for tab `want`. `hidden` is the herdsidian block's hidden flag.
// Shown on that tab: hide. Hidden: show. Shown on another tab: only switch.
export function routeTab({ hidden, tab }, want) {
  const id = { id: "herdsidian" };
  if (!hidden && tab === want) return { tab, commands: [["layout.hide", id]] };
  return { tab: want, commands: hidden ? [["layout.show", id]] : [] };
}

// shared() key holding { order, split, splitTop }: the tab order, the split pair and the divider height.
export const SIDEBAR_LAYOUT_STORE = "herdsidian.sidebar-layout";

// max = the `herdsidian` block's max in layouts/herdsidian.json (a test ties the two).
export const SIDEBAR_WIDTH = { rail: 44, narrow: 160, start: 380, max: 10000, minPanel: 120 };

// A permutation of SIDEBAR_TABS: unknown and repeated ids dropped, missing ones appended in canonical order.
export function readOrder(value) {
  const kept = Array.isArray(value)
    ? value.filter((id, i) => SIDEBAR_TABS.includes(id) && value.indexOf(id) === i)
    : [];
  return [...kept, ...SIDEBAR_TABS.filter((id) => !kept.includes(id))];
}

const readSplit = (split) =>
  SIDEBAR_TABS.includes(split?.top) &&
  SIDEBAR_TABS.includes(split?.below) &&
  split.top !== split.below
    ? { top: split.top, below: split.below }
    : null;

export const readSidebarLayout = (raw) => ({
  order: readOrder(raw?.order),
  split: readSplit(raw?.split),
  splitTop:
    Number.isFinite(raw?.splitTop) && raw.splitTop >= SIDEBAR_WIDTH.minPanel ? raw.splitTop : null,
});

// `from` removed, then put at the index `to` had. Same or unknown ids give the same order.
export function moveTab(order, from, to) {
  const at = order.indexOf(to);
  if (from === to || !order.includes(from) || at < 0) return [...order];
  const next = order.filter((id) => id !== from);
  next.splice(at, 0, from);
  return next;
}

// The two drawn tabs from the stored top tab and the pair; `fix` is the pair to store when it differs.
export function resolveSplit(tab, split) {
  const pair = readSplit(split);
  if (!pair) return { top: tab, bottom: null, fix: undefined };
  if (tab === pair.top) return { top: tab, bottom: pair.below, fix: undefined };
  const bottom = tab === pair.below ? pair.top : pair.below;
  return { top: tab, bottom, fix: { top: tab, below: bottom } };
}

// shared() key holding the hidden tab ids (ADR-0011): a list of hidden, not shown, ids so a new tab starts enabled.
export const SIDEBAR_HIDDEN_STORE = "herdsidian.sidebar-hidden";

// The stored hidden list -> valid ids, unique, in `tabs` order. Not an array -> []. A list that names every tab -> [].
export function readHidden(raw, tabs = SIDEBAR_TABS) {
  if (!Array.isArray(raw)) return [];
  const ids = tabs.filter((id) => raw.includes(id));
  return ids.length === tabs.length ? [] : ids;
}

// `order` without the hidden ids. `hidden` is readHidden's output. Never empty.
export function enabledTabs(hidden, order = SIDEBAR_TABS) {
  const left = order.filter((id) => !(Array.isArray(hidden) && hidden.includes(id)));
  return left.length ? left : [...order];
}

// What is drawn, from the three raw stores: { tab, bottom, order, hidden, splitTop, repair }. A stored tab that is
// hidden reads as the first enabled tab of the stored order; a pair that names a hidden tab is no pair. `repair` is
// null, or the { tab?, split? } to store so the stores agree.
export function resolveSidebar(sidebarRaw, layoutRaw, hiddenRaw) {
  const hidden = readHidden(hiddenRaw);
  const layout = readSidebarLayout(layoutRaw);
  const order = enabledTabs(hidden, layout.order);
  const stored = readSidebar(sidebarRaw).tab;
  const tab = hidden.includes(stored) ? order[0] : stored;
  const pair = layout.split;
  const pairHidden = !!pair && (hidden.includes(pair.top) || hidden.includes(pair.below));
  const { bottom, fix } = pairHidden ? { bottom: null, fix: undefined } : resolveSplit(tab, pair);
  const repair = {};
  if (tab !== stored) repair.tab = tab;
  if (pairHidden) repair.split = null;
  else if (fix) repair.split = fix;
  return {
    tab,
    bottom,
    order,
    hidden,
    splitTop: layout.splitTop,
    repair: Object.keys(repair).length ? repair : null,
  };
}

// The plan of one press on a "Sidebar tabs" row: null when nothing may change (unknown id, or `id` is the last
// enabled tab), else { hidden, tab?, split? }. Keys that do not apply are left out, never set to undefined.
export function toggleHidden(sidebarRaw, layoutRaw, hiddenRaw, id, tabs = SIDEBAR_TABS) {
  if (!tabs.includes(id)) return null;
  const hidden = readHidden(hiddenRaw, tabs);
  if (hidden.includes(id)) return { hidden: hidden.filter((h) => h !== id) };
  const next = tabs.filter((t) => t === id || hidden.includes(t));
  if (next.length === tabs.length) return null;
  const plan = { hidden: next };
  const layout = readSidebarLayout(layoutRaw);
  if (readSidebar(sidebarRaw).tab === id) {
    // A tab of `tabs` missing from the stored order (a newer tab) still counts, after the stored ones.
    const order = [...layout.order.filter((t) => tabs.includes(t)), ...tabs.filter((t) => !layout.order.includes(t))];
    plan.tab = enabledTabs(next, order)[0];
  }
  if (layout.split && (layout.split.top === id || layout.split.below === id)) plan.split = null;
  return plan;
}

// The tabs whose body is shown: [top] or [top, bottom]. With `hiddenRaw` undefined the result is today's.
export function shownTabs(sidebarRaw, layoutRaw, hiddenRaw) {
  const { tab, bottom } = resolveSidebar(sidebarRaw, layoutRaw, hiddenRaw);
  return bottom ? [tab, bottom] : [tab];
}

// The right-click menu row of a tab, or null on the top tab.
export function splitMenu(tab, top, bottom) {
  if (tab === top) return null;
  return tab === bottom
    ? { op: "close-below", label: "Close below" }
    : { op: "open-below", label: "Open below" };
}

export function restoreWidth(stored) {
  const n = stored === null || stored === undefined || stored === "" ? NaN : Number(stored);
  return Number.isFinite(n) && n >= SIDEBAR_WIDTH.narrow && n <= SIDEBAR_WIDTH.max
    ? n
    : SIDEBAR_WIDTH.start;
}

// ---- Full width (ADR-0013): a state of the layout; the record holds only what to restore. ----

// shared() key holding { width, left, work } while full width is on: shared because three copies read it.
export const SIDEBAR_FULL_STORE = "herdsidian.sidebar-full";

const BLOCK = "herdsidian";
const NO_RECORD = Object.freeze({ width: SIDEBAR_WIDTH.start, left: true, work: true });
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const usable = (v) => finite(v) && v > 0;
const resize = (px) => ["layout.resize", { id: BLOCK, px }];

// Its own tree walk, so this file stays pure (layout.js imports herdr).
function findNode(node, id) {
  if (!isRecord(node)) return null;
  if (node.id === id) return node;
  if (!Array.isArray(node.children)) return null;
  for (const child of node.children) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

// The facts the rules read. "Hidden" is `hidden === true`: a node never hidden has no `hidden` key.
function readTree(tree) {
  const block = findNode(tree, BLOCK);
  const work = findNode(tree, "work");
  const left = findNode(tree, "sidebar");
  const max = block?.max;
  const can = !!block && !!work && (max === undefined || max === null || (typeof max === "number" && max >= SIDEBAR_WIDTH.max));
  const size = block?.size;
  // Sized in px: a weight beside a px still reads as a weight size.
  const px = isRecord(size) && typeof size.weight !== "number" && finite(size.px) ? size.px : null;
  const blockHidden = block?.hidden === true;
  const workHidden = work?.hidden === true;
  const divider = isRecord(tree) && isRecord(tree.divider) ? tree.divider.width : undefined;
  return {
    can,
    on: can && !blockHidden && workHidden && px === null,
    px,
    blockHidden,
    workHidden,
    left,
    leftShown: !!left && left.hidden !== true,
    divider,
  };
}

// The stored record -> { width, left, work } or null. width: "rail" or a finite number above 0.
export function readFull(raw) {
  if (!isRecord(raw)) return null;
  if (raw.width !== "rail" && !usable(raw.width)) return null;
  return { width: raw.width, left: raw.left !== false, work: raw.work !== false };
}

// The shows that bring back what the record says was shown; never one for a column already shown.
function showCommands(t, r) {
  const commands = [];
  if (r.work && t.workHidden) commands.push(["layout.show", { id: "work" }]);
  if (r.left && t.left && t.left.hidden === true) commands.push(["layout.show", { id: "sidebar" }]);
  return commands;
}

const recordPx = (r) => (r.width === "rail" ? SIDEBAR_WIDTH.rail : restoreWidth(r.width));

// The plan to turn full width on: null when it cannot, is on already, or the block is hidden. Else { record, commands };
// the caller stores `record` first. A usable `width` (the snap's released width) replaces the table's.
export function fullOn(tree, options) {
  const t = readTree(tree);
  if (!t.can || t.on || t.blockHidden) return null;
  let width = t.px === null ? SIDEBAR_WIDTH.start : t.px < SIDEBAR_WIDTH.narrow ? "rail" : t.px;
  if (usable(options?.width)) width = options.width;
  const commands = [];
  if (t.leftShown) commands.push(["layout.hide", { id: "sidebar" }]);
  if (!t.workHidden) commands.push(["layout.hide", { id: "work" }]);
  commands.push(["layout.resize", { id: BLOCK, weight: 1 }]);
  return { record: { width, left: t.leftShown, work: !t.workHidden }, commands };
}

// The plan to turn it off: null when it cannot, else { commands, width }. A missing or damaged record restores 380
// with both columns. rail: true ends as the rail; a usable px (the handle, the settle) replaces the record's px.
// width: the record's width to keep as the rail's "width before", or null for a rail record.
export function fullOff(tree, raw, options) {
  const t = readTree(tree);
  if (!t.can) return null;
  const r = readFull(raw) ?? NO_RECORD;
  let px = recordPx(r);
  if (usable(options?.px)) px = options.px;
  if (options?.rail === true) px = SIDEBAR_WIDTH.rail;
  return {
    commands: [resize(px), ...showCommands(t, r)],
    width: typeof r.width === "number" ? restoreWidth(r.width) : null,
  };
}

// The snap limit of `t` with the left sidebar counted when `leftBack`; null for an unknown viewport.
function limitOf(t, leftBack, env) {
  const e = isRecord(env) ? env : {};
  const leftPx = leftBack && finite(t.left?.size?.px) ? t.left.size.px : 0;
  return normalMax({ viewport: e.viewport, left: leftPx, divider: t.divider, fontSize: e.fontSize, cellWidth: e.cellWidth });
}

// work is hidden but the sidebar is not full: bring the window back (never empty, so work is always shown).
function settlePlan(t, record, env) {
  if (!t.can || !t.workHidden || t.on) return null;
  const r = { ...(record ?? NO_RECORD), work: true };
  if (t.px === null) return { commands: [resize(recordPx(r)), ...showCommands(t, r)] };
  // A px with no record: work was hidden by the person, not by full width.
  if (!record) return null;
  // The limit counts the left sidebar the settle brings back, so the settled layout is not over at once.
  const limit = limitOf(t, t.leftShown || r.left, env);
  const released = limit === null ? t.px : releaseWidth(t.px, limit);
  return { commands: [...(released !== t.px ? [resize(released)] : []), ...showCommands(t, r)] };
}

// What the layout tree and the record say: { can, on, record, settle }. `on` comes from the layout alone.
// env = { viewport, fontSize, cellWidth } (optional): a kept px is first resized to releaseWidth(px, limit).
export function fullState(tree, raw, env) {
  const t = readTree(tree);
  const record = readFull(raw);
  return { can: t.can, on: t.on, record, settle: settlePlan(t, record, env) };
}

// The header's left padding in px: clears the macOS window buttons in full width with no title bar.
export function headerInset(options) {
  const o = isRecord(options) ? options : {};
  const lights = o.lights;
  if (!o.on || o.platform !== "macos" || o.titlebar !== "none" || o.fullscreen) return 12;
  if (!Array.isArray(lights) || !finite(lights[0])) return 12;
  return Math.max(12, (lights[0] + 64) / (usable(o.zoom) ? o.zoom : 1));
}

// ---- The snap rule (Decisions 8 and 9). All sizes in layout px (screen px / zoom). ----

export const SNAP = { cols: 60, floor: 360, cell: 0.6, chrome: 22, back: 40, grab: 24, font: 14 };

// The narrowest work column that is still usable: SNAP.cols terminal columns plus the chrome, never under the floor.
export function workMin(options) {
  const o = isRecord(options) ? options : {};
  const font = usable(o.fontSize) ? o.fontSize : SNAP.font;
  const cell = usable(o.cellWidth) ? o.cellWidth : 1;
  // The epsilon keeps a float error such as 396.00000000000006 from adding 1 px.
  return Math.max(SNAP.floor, Math.ceil(SNAP.cols * font * SNAP.cell * cell - 1e-9) + SNAP.chrome);
}

// The widest normal sidebar; null when the viewport is not a number above 0. A left sidebar of 0 takes no divider.
export function normalMax(options) {
  const o = isRecord(options) ? options : {};
  if (!usable(o.viewport)) return null;
  const left = usable(o.left) ? o.left : 0;
  const divider = finite(o.divider) && o.divider >= 0 ? o.divider : 1;
  return o.viewport - (left > 0 ? left + divider : 0) - divider - workMin(o);
}

// env = { viewport, fontSize, cellWidth } -> { limit, over, width }. over: a px-sized sidebar beside a shown work
// column, past a limit of at least narrow, in a layout that can do full width.
export function snapState(tree, env) {
  const t = readTree(tree);
  const limit = limitOf(t, t.leftShown, env);
  const over =
    t.can && !t.blockHidden && !t.workHidden && t.px !== null &&
    limit !== null && limit >= SIDEBAR_WIDTH.narrow && t.px > limit;
  return { limit, over, width: over ? releaseWidth(t.px, limit) : null };
}

const isSample = (s) => isRecord(s) && finite(s.px) && finite(s.viewport);

// A drag step: the px changed in the same viewport (not a window resize) and is not the px the sidebar asked for.
export function dragSeen(prev, now, ownPx) {
  return isSample(prev) && isSample(now) && prev.viewport === now.viewport && prev.px !== now.px && now.px !== ownPx;
}

// px clamped to narrow .. limit - SNAP.back (never under narrow). No limit -> restoreWidth(px).
export function releaseWidth(px, limit) {
  if (!finite(limit)) return restoreWidth(px);
  const n = finite(px) ? px : SIDEBAR_WIDTH.start;
  return Math.max(SIDEBAR_WIDTH.narrow, Math.min(n, limit - SNAP.back));
}

// The handle's release: null for a click (x under SNAP.grab) or unknown sizes, else the released width.
export function edgeRelease(options) {
  const o = isRecord(options) ? options : {};
  if (!finite(o.x) || o.x < SNAP.grab || !usable(o.viewport)) return null;
  return releaseWidth(o.viewport - o.x, finite(o.limit) ? o.limit : null);
}

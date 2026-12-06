// The Notes side of note images (plan Decision 7): the state of each embed, the loads (four at a time, the first
// 50 local images by themselves), the cache cleanup, the image menu and the hsfile-<nonce>:/hsimg: links. Host work goes
// only through this.io. Render calls want(), stateOf() and handlers() (relink() calls linked()): they start no work at once, and
// a load runs in a spawn after the render. Every result is dropped when its token (vault, note, rev, pathEpoch)
// is no longer the current one, and a press reads the state by `n` when it runs.

import { dirOf } from "./notes.js";
import { FILE_SCHEME } from "./note-images.js";
import { LIMITS, MAX_PIXELS, cacheName, candidates, classify, isExecutableName, svgSafe } from "./image-resolve.js";
import { imageSize, svgSize } from "./image-size.js";
import { CACHE_REL, cachedText, cleanCache, ensure, locate, openChecked, openFile, revealFile, vaultIndex } from "./image-io.js";
import { imageMenu } from "./text-menu.js";

const realIo = { vaultIndex, locate, ensure, cleanCache, cachedText, openFile, revealFile, openChecked };
const AT_ONCE = 4;
// An SVG is read as text to be checked, so a large one is refused (plan Decision 6, D6).
const SVG_MAX = 1024 * 1024;
// Every scheme of ours, in any case: a link of this form that is not exactly ours opens nothing.
const OURS = /^hs(?:file|img)[-:]/i;
const COUNT = /^\d+$/;

// A random-looking text of [0-9a-z] to tell this mount's links from a link written in a note. The mod runtime has
// no crypto, so it joins the time and Math.random; it only has to be unguessable by text in a note, not secret.
function nonce() {
  let random = "";
  while (random.length < 12) random += Math.random().toString(36).slice(2);
  return Date.now().toString(36) + random.slice(0, 12);
}

const isSvg = (name) => /\.svg$/i.test(name);
const tokenKey = (token) => [token.vault, token.note, token.rev, token.epoch].join("\n");
// An image drawn as a box or a row; a table image is only a link in its cell.
const isDrawn = (embed) => embed.kind === "image" && !embed.inTable;

export class NoteImages {
  // Runs nothing: a Notes mount with no embed makes no host call (plan, P-zero). Tests replace `io`.
  constructor(view, io = realIo) {
    this.view = view;
    this.io = io;
    this.scheme = `${FILE_SCHEME}-${nonce()}`; // the scheme of this mount's file links; follow() accepts only it
    this.states = new Map(); // `<note folder>\n<embed key>` -> state
    this.embeds = []; // the embeds of the model last drawn, by `n`
    this.wanted = null; // the token key whose load was started
    this.active = new Map(); // token key -> loads running for it
    this.again = null; // the token key a watch batch came for while its load ran: one re-read after it
    this.index = null; // { vault, gen, promise } of the vault's file list
    this.indexGen = 0; // raised by every watch batch: the list is read again on the next need (AC10)
    this.copies = new Map(); // cache name -> its ensure in flight, so one file is copied once
    this.started = null; // the start cleanup, once per instance, before the first copy (plan D2)
    this.total = null; // the cache's bytes known since the last cleanup; null when unknown
    this.trimming = false;
  }

  token() {
    const view = this.view;
    return { vault: view.vault, note: view.note, rev: view.readRev, epoch: view.pathEpoch };
  }

  current(token) {
    return Boolean(token.note) && tokenKey(token) === tokenKey(this.token());
  }

  keyOf(embed, note) {
    return `${dirOf(note ?? "")}\n${embed.key}`;
  }

  stateOf(embed) {
    return this.states.get(this.keyOf(embed, this.view.note)) ?? null;
  }

  // The keys of the open note's file embeds that resolved, for noteModel (Q7).
  linked() {
    const prefix = `${dirOf(this.view.note ?? "")}\n`, out = new Set();
    for (const [key, state] of this.states) if (state.status === "file" && key.startsWith(prefix)) out.add(key.slice(prefix.length));
    return out;
  }

  // From render: at most one load per rev, started after the render.
  want(rev, model, cx) {
    const embeds = model?.embeds ?? [];
    this.embeds = embeds;
    const token = { ...this.token(), rev };
    if (!token.note || !embeds.length || this.wanted === tokenKey(token)) return;
    this.wanted = tokenKey(token);
    this.launch(token, cx, () => this.plan(token, embeds));
  }

  // The press handlers of embedBlock, bound to the note and rev this render draws.
  handlers() {
    const token = this.token();
    return {
      open: (n, _e, cx) => this.open(n, cx, token),
      menu: (n, e, cx) => this.menu(n, e, cx, token),
      show: (n, _e, cx) => this.show(n, cx, token),
      remote: (n, _e, cx) => this.remote(n, cx, token),
    };
  }

  // The embed `n` of the open note, or null when the press came from a node of another note or rev.
  live(n, token) {
    return this.current(token) ? this.embeds[n] ?? null : null;
  }

  show(n, cx, token = this.token()) {
    const embed = this.live(n, token);
    if (!embed || !isDrawn(embed) || this.stateOf(embed)?.status !== "idle") return;
    this.states.set(this.keyOf(embed, token.note), { status: "loading" });
    cx.notify();
    this.launch(token, cx, () => [embed]);
  }

  // A shown image opens the vault file (never the cache copy), or follows the link around it (AC13).
  open(n, cx, token = this.token()) {
    const embed = this.live(n, token);
    const state = embed && this.stateOf(embed);
    if (!state) return;
    if (embed.link && ["ready", "large", "bad"].includes(state.status)) return this.view.follow(embed.link, cx);
    if (state.real) this.openReal(embed, state.real);
  }

  // Opens a vault file through the click-time check (image-io openChecked resolves the path again on disk now). A
  // file whose embed name would run is shown in its folder instead; the fresh real path is checked in openFile.
  openReal(embed, real) {
    if (isExecutableName(embed.name)) this.io.revealFile(real);
    else this.io.openChecked(this.view.vault, real);
  }

  // The note's own text for the internal links in a slice of the drawn text: `<scheme>:<n>` and `hsimg:<n>` give
  // the embed as it was written (Copy as Markdown).
  sourceOf(markdown) {
    const back = (whole, n) => this.embeds[Number(n)]?.source ?? whole;
    const file = new RegExp(`\\[\`[^\`\\n]*\`\\]\\(${this.scheme}:(\\d+)\\)`, "g");
    return markdown.replace(file, back).replace(/\[(?:\\.|[^\]\\\n])*\]\(hsimg:(\d+)\)/g, back);
  }

  // The image menu (Q6).
  menu(n, event, cx, token = this.token()) {
    const embed = this.live(n, token);
    const real = embed && isDrawn(embed) ? this.stateOf(embed)?.real : null;
    // textMenus.open stops the press when it opens the menu; a press that opens nothing stops here, so the reader's
    // own menu does not open under the image.
    if (!real) return cx.stop_propagation();
    const model = { ...imageMenu({ path: real }), target: { surface: "image", note: token.note, n } };
    this.view.textMenus.open(event, cx, model);
  }

  // A remote image is never fetched: its row opens the URL in the browser (AC4).
  remote(n, cx, token = this.token()) {
    const embed = this.live(n, token);
    if (embed?.kind === "remote" && embed.url) this.view.follow(embed.url, cx);
  }

  // A link of a text part: <this mount's scheme>:<n> opens a resolved file embed, hsimg:<n> a table image. true when
  // it is ours, also when it opens nothing: a link written in a note with our scheme, or with another nonce, does
  // nothing.
  openLink(url) {
    if (typeof url !== "string" || !OURS.test(url)) return false;
    const kind = url.startsWith("hsimg:") ? "image" : url.startsWith(`${this.scheme}:`) ? "file" : null;
    const n = kind ? url.slice(url.indexOf(":") + 1) : "";
    const embed = kind && COUNT.test(n) && this.view.note ? this.embeds[Number(n)] : null;
    const real = embed?.kind === kind ? this.stateOf(embed)?.real : null;
    if (real) this.openReal(embed, real);
    return true;
  }

  // The text menu's "reveal-image" op; the request names only the note and `n`.
  reveal(target) {
    if (target?.surface !== "image" || !target.note || target.note !== this.view.note || !Number.isInteger(target.n)) return;
    const embed = this.embeds[target.n];
    const real = embed && isDrawn(embed) ? this.stateOf(embed)?.real : null;
    if (real) this.io.revealFile(real);
  }

  // A watch batch: the file list is stale. Missing images are tried again now, or once after a running load.
  changed(_paths, cx) {
    this.indexGen++;
    const token = this.token();
    if (!token.note) return;
    if (this.active.has(tokenKey(token))) {
      this.again = tokenKey(token);
      return;
    }
    const missing = this.missing(token);
    if (missing.length) this.launch(token, cx, () => missing);
  }

  // Another vault, or the note closed. The start cleanup and the known total stay: they are per app run.
  reset() {
    this.states.clear();
    this.embeds = [];
    this.wanted = null;
    this.again = null;
  }

  // A load in a spawn; it counts as running from now, so a watch batch before the spawn waits for it.
  launch(token, cx, pick) {
    const key = tokenKey(token);
    this.active.set(key, (this.active.get(key) ?? 0) + 1);
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      try {
        if (this.current(token)) await this.load(token, pick(), cx);
      } finally {
        const left = this.active.get(key) - 1;
        if (left > 0) this.active.set(key, left);
        else this.active.delete(key);
      }
      if (this.active.has(key) || this.again !== key) return;
      this.again = null;
      if (!this.current(token)) return;
      const missing = this.missing(token);
      if (missing.length) this.launch(token, cx, () => missing);
    });
  }

  // What a note's load works on: each file embed, table image and the first 50 local images in note order (D9),
  // one per state key. The images past the limit wait behind "Show image" (AC15).
  plan(token, embeds) {
    const picks = [], seen = new Set(), idle = [];
    let local = 0;
    const drawnKeys = new Set(embeds.filter(isDrawn).map((e) => this.keyOf(e, token.note)));
    for (const embed of embeds) {
      if (embed.kind === "remote") continue;
      const key = this.keyOf(embed, token.note);
      // An image past the limit that was shown on purpose (ready) is checked again like the first 50.
      if (isDrawn(embed) && local++ >= LIMITS.perNote && this.states.get(key)?.status !== "ready") {
        idle.push(key);
        continue;
      }
      // A table image of a file that is also drawn reads its path from the drawn one's state.
      if (seen.has(key) || (!isDrawn(embed) && embed.kind === "image" && drawnKeys.has(key))) continue;
      seen.add(key);
      picks.push(embed);
    }
    // A "Show image" load of an earlier rev was dropped: that image waits again.
    for (const key of idle) {
      if (!seen.has(key) && [undefined, "loading"].includes(this.states.get(key)?.status)) this.states.set(key, { status: "idle" });
    }
    return picks;
  }

  missing(token) {
    const seen = new Set();
    return this.embeds.filter((embed) => {
      const key = this.keyOf(embed, token.note);
      if (!isDrawn(embed) || !embed.target || seen.has(key) || this.states.get(key)?.status !== "missing") return false;
      seen.add(key);
      return true;
    });
  }

  async load(token, embeds, cx) {
    let next = 0;
    const worker = async () => {
      while (next < embeds.length && this.current(token)) {
        const embed = embeds[next++];
        try {
          await this.resolve(token, embed, cx);
        } catch {
          // An io that broke its no-throw contract: the image says it cannot be shown.
          if (isDrawn(embed) && this.current(token)) this.states.set(this.keyOf(embed, token.note), { status: "bad", real: null });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, embeds.length) }, worker));
    cx.notify();
  }

  // One embed: the candidates, the disk's answer, then for an image the checked copy and its size (plan Decisions 3, 4, 6).
  async resolve(token, embed, cx) {
    const key = this.keyOf(embed, token.note);
    const set = (state) => {
      if (!this.current(token)) return;
      this.states.set(key, state);
      cx.notify();
    };
    const drawn = isDrawn(embed);
    if (!embed.target) return drawn ? set({ status: "missing" }) : undefined;
    const { index, folder } = await this.indexFor(token.vault);
    if (!this.current(token)) return;
    const rels = candidates(index, folder, dirOf(token.note), embed.target);
    const found = rels.length ? await this.io.locate(token.vault, rels) : null;
    if (!this.current(token)) return;
    const checked = classify(found?.rootReal, found);
    if (!drawn) return this.resolved(token, embed, checked, cx);
    const { status, real, size, mtime } = checked;
    if (status === "large") return set({ status, real, size });
    if (status !== "ok") return set({ status });
    const name = cacheName(real, size, mtime);
    if (!name || (isSvg(name) && size > SVG_MAX)) return set({ status: "bad", real });
    await this.startClean(name);
    const copy = await this.copy({ rootReal: found.rootReal, real, size, mtime, name });
    if (!this.current(token)) return;
    if (!copy?.ok) return set({ status: "bad", real });
    const natural = await this.natural(copy.hex, name);
    if (!this.current(token)) return;
    if (natural === false) return set({ status: "bad", real });
    set({ status: "ready", rel: `${CACHE_REL}/${name}`, real, natural, name });
  }

  // A file embed or a table image is found with no copy. A file embed that resolves becomes a link (Q7).
  resolved(token, embed, checked, cx) {
    if (!this.current(token)) return;
    const key = this.keyOf(embed, token.note);
    const real = checked.status === "ok" || checked.status === "large" ? checked.real : null;
    if (embed.kind === "image") {
      if (real && !this.states.get(key)?.real) this.states.set(key, { status: "found", real });
      return;
    }
    const was = this.states.get(key)?.status === "file";
    if (real) this.states.set(key, { status: "file", real });
    else this.states.delete(key);
    if (was === Boolean(real)) return;
    this.view.relink?.();
    cx.notify();
  }

  // The natural size from the header; an SVG from its checked text. false: not an image that may be shown.
  async natural(hex, name) {
    const size = imageSize(hex);
    if (size) {
      if (size.w * size.h > MAX_PIXELS) return false;
      return size.w && size.h ? { w: size.w, h: size.h } : null;
    }
    if (!isSvg(name)) return false;
    const text = await this.io.cachedText(name);
    if (typeof text !== "string" || text.length > SVG_MAX || !svgSafe(text)) return false;
    return svgSize(text);
  }

  indexFor(vault) {
    const cached = this.index;
    if (cached?.vault === vault && cached.gen === this.indexGen) return cached.promise;
    const promise = this.readIndex(vault);
    this.index = { vault, gen: this.indexGen, promise };
    return promise;
  }

  async readIndex(vault) {
    try {
      const read = await this.io.vaultIndex(vault);
      return { index: read?.index ?? null, folder: read?.folder ?? null };
    } catch {
      return { index: null, folder: null };
    }
  }

  // One ensure per cache name at a time: a load for a newer rev waits for the copy an older one started.
  copy(args) {
    const running = this.copies.get(args.name);
    if (running) return running;
    const promise = this.ensureOnce(args).finally(() => {
      if (this.copies.get(args.name) === promise) this.copies.delete(args.name);
    });
    this.copies.set(args.name, promise);
    return promise;
  }

  async ensureOnce(args) {
    try {
      const result = await this.io.ensure(args);
      if (result?.ok && result.copied) this.grew(args.size);
      return result;
    } catch {
      return null;
    }
  }

  // The names the open note shows or is copying: a cleanup never removes them (AC19).
  keep(extra = null) {
    const names = new Set(this.copies.keys());
    for (const state of this.states.values()) if (state.name) names.add(state.name);
    if (extra) names.add(extra);
    return names;
  }

  // Before the first copy of this run (plan D2: "at start" is the first image load, not init).
  startClean(name) {
    this.started ??= this.clean(this.keep(name));
    return this.started;
  }

  async clean(keep) {
    try {
      const result = await this.io.cleanCache(keep);
      this.total = Number.isFinite(result?.bytes) ? result.bytes : null;
    } catch {
      this.total = null;
    }
  }

  // A copy took the known total over the limit: clean again, keeping the open note's images.
  async grew(bytes) {
    if (this.total === null) return;
    this.total += bytes;
    if (this.total <= LIMITS.cacheBytes || this.trimming) return;
    this.trimming = true;
    try {
      await this.clean(this.keep());
    } finally {
      this.trimming = false;
    }
  }
}

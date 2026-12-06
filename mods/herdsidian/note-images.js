// The embed model of note images: which embeds a note has, how the reader is cut into text and embed parts,
// image sizes and row texts. Pure, with no Herdr or GPUI imports (plan Decision 1, ADR-0015).
import { FRONTMATTER, WIKILINK, isFileEmbed, leafOf, mapProse, render } from "./notes.js";
import { DEST_PARTS } from "./refs.js";
import { IMAGE_EXT, LIMITS, cleanTarget } from "./image-resolve.js";

export { IMAGE_EXT, LIMITS };

// The scheme of a file embed's link before a mount gives it a nonce (images-main.js): `<scheme>:<n>`.
export const FILE_SCHEME = "hsfile";

// The reader's side padding, and the column before anything is measured (the 380 px layout).
const PAD = 32;
const MIN_COLUMN = 64;
const DEFAULT_COLUMN = 380 - PAD;
const NAME_MAX = 80;

// Private-use marks for an embed's place while the note is cut; a note that holds them is not cut.
const OPEN = "", CLOSE = "";
const PLACE = /(\d+)/g;
const HAS_MARK = /[]/;

// A Markdown image, the same destination rules as refs.js: `![alt](dest "title")`, dest plain or <in angles>.
const { angled, plain, title } = DEST_PARTS;
const DEST = `[ \\t]*(?:<${angled}>|${plain})${title}[ \\t]*`;
const IMAGE = `!\\[[^\\]\\n]*\\]\\(${DEST}\\)`;
const START = `\\([ \\t]*(?:<(${angled})>|(${plain}))`;
const ONE_IMAGE = new RegExp(`^!\\[([^\\]\\n]*)\\]${START}`);
const ONE_LINKED = new RegExp(`^\\[(${IMAGE})\\]${START}`);
// Wikilinks first, as render() reads them, so an embed inside one stays as written.
const EMBED = new RegExp(`${WIKILINK.source}|\\[${IMAGE}\\]\\(${DEST}\\)|${IMAGE}`, "g");
const ONE_WIKILINK = new RegExp(`^${WIKILINK.source}$`);
const REMOTE = /^https?:\/\//i;
const SIZE = /^\s*(\d{1,5})(?:x(\d{1,5}))?\s*$/;
// A GFM table's delimiter row; it needs a pipe so a rule or a setext underline is not one.
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const MARKERS_ONLY = /^\s*(?:(?:[-*+]|\d{1,9}[.)]|>+|#{1,6})\s*)*$/;

export const isImageName = (name) => typeof name === "string" && IMAGE_EXT.includes(name.match(/\.([^./]+)$/)?.[1].toLowerCase());

const cut80 = (text) => Array.from(text).slice(0, NAME_MAX).join("");
const dropEscapes = (text) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
const isEscaped = (text, at) => {
  let slashes = 0;
  while (at - slashes > 0 && text[at - slashes - 1] === "\\") slashes++;
  return slashes % 2 === 1;
};

// "300" or "300x200" is a size; anything else is alt text.
export function parseSize(text) {
  const m = typeof text === "string" ? text.match(SIZE) : null;
  const width = m ? Number(m[1]) : 0;
  const height = m?.[2] === undefined ? null : Number(m[2]);
  if (!m || width < 1 || height === 0) return { width: null, height: null, alt: text ?? null };
  return { width, height, alt: null };
}

// The host of a URL, read by hand because URL is not documented in the mod runtime; "" when it cannot be read.
export function hostOf(url) {
  const authority = typeof url === "string" ? url.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]*)/i)?.[1] : null;
  if (!authority) return "";
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  const bare = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d*$/, "");
  return bare.toLowerCase();
}

function makeEmbed(fields) {
  const { kind, target, url } = fields;
  return {
    n: fields.n, kind, source: fields.source, syntax: fields.syntax, target, key: `${kind}\n${target ?? url ?? ""}`, name: cut80(fields.name),
    alt: fields.alt || null, width: fields.width ?? null, height: fields.height ?? null,
    link: fields.link ?? null, url: url ?? null, inTable: false,
  };
}

// ![[a.png|300]]: an image or another file; a note embed is not ours (render() links it).
function wikiEmbed(text, n) {
  const [, bang, raw, , alias] = text.match(ONE_WIKILINK);
  const written = raw.trim();
  if (!bang || !isFileEmbed(bang, written)) return null;
  const kind = isImageName(written) ? "image" : "file";
  const size = kind === "image" ? parseSize(alias ?? "") : { width: null, height: null, alt: alias };
  return {
    embed: makeEmbed({ n, source: text, kind, syntax: "wiki", target: cleanTarget(written, "wiki"), name: leafOf(written), ...size }),
    shown: written,
  };
}

// ![alt|300](a.png) or [![alt](a.png)](link): an image or a remote image; any other destination is not ours.
function markdownEmbed(text, n) {
  const linked = text.match(ONE_LINKED);
  const image = (linked ? linked[1] : text).match(ONE_IMAGE);
  const dest = image[2] ?? image[3];
  let { width, height, alt } = { width: null, height: null, alt: image[1] };
  const bar = alt.lastIndexOf("|");
  if (bar >= 0) {
    const size = parseSize(alt.slice(bar + 1));
    if (size.width) ({ width, height, alt } = { ...size, alt: alt.slice(0, bar) });
  }
  const link = linked ? (linked[2] ?? linked[3]) : null;
  const common = { n, source: text, syntax: "md", alt, width, height, link };
  if (REMOTE.test(dest)) {
    const path = dest.replace(/[?#].*$/, "").replace(/\/+$/, "");
    return { embed: makeEmbed({ ...common, kind: "remote", target: null, url: dest, name: leafOf(path) }) };
  }
  const hash = dest.indexOf("#");
  const path = dropEscapes(hash >= 0 ? dest.slice(0, hash) : dest);
  if (!isImageName(path)) return null;
  return { embed: makeEmbed({ ...common, kind: "image", target: cleanTarget(path, "md"), name: leafOf(path) }) };
}

// The indexes of lines in a table: a run of non-blank lines that holds a delimiter row.
function tableLines(lines) {
  const inTable = lines.map(() => false);
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && lines[i].trim()) continue;
    if (lines.slice(start, i).some((line) => line.includes("|") && DELIMITER.test(line))) inTable.fill(true, start, i);
    start = i + 1;
  }
  return inTable;
}

// Each embed in the prose of `text` replaced by its place mark; numbers start at `first`.
function scan(text, first) {
  const found = [];
  const marked = mapProse(text, (prose) => prose.replace(EMBED, (...args) => {
    const [match] = args;
    const offset = args[args.length - 2];
    if (match.includes("\n") || isEscaped(prose, offset)) return match;
    const n = first + found.length;
    const hit = ONE_WIKILINK.test(match) ? wikiEmbed(match, n) : markdownEmbed(match, n);
    if (!hit) return match;
    found.push(hit);
    return `${OPEN}${hit.embed.n}${CLOSE}`;
  }));
  const table = tableLines(text.split("\n"));
  marked.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(PLACE)) found[Number(m[1]) - first].embed.inTable = table[i];
  });
  return { marked, found };
}

const escapeLabel = (text) => text.replace(/[\\[\]|]/g, "\\$&");
const linkDest = (url) => (/[\s()<>]/.test(url) ? `<${url}>` : url);

// What an embed that does not cut the note becomes inside its text: a file name (a link once it resolved, Q7),
// or, in a table, a link to the image or to the remote URL.
function inline({ embed, shown }, linked, scheme) {
  const { n, kind } = embed;
  if (kind === "file") return linked.has(embed.key) ? `[\`${shown}\`](${scheme}:${n})` : `\`${shown}\``;
  const label = escapeLabel(embed.alt || embed.name);
  return kind === "remote" ? `[${label}](${linkDest(embed.url)})` : `[${label}](hsimg:${n})`;
}

const cuts = (embed) => (embed.kind === "image" || embed.kind === "remote") && !embed.inTable;

// The parts of a scanned text. `front` is the frontmatter, kept in the first part; a later part that looks like
// frontmatter gets the blank first line that renderBlock() uses.
function cutParts(marked, found, first, front, linked, scheme) {
  const byN = (n) => found[n - first];
  const parts = [];
  let pending = front;
  let buf = [];
  const markdown = (src) => {
    const md = pending !== null ? render(pending + src) : FRONTMATTER.test(src) ? render(`\n${src}`) : render(src);
    return md.replace(PLACE, (_m, n) => inline(byN(Number(n)), linked, scheme));
  };
  const pushText = (src) => {
    if (pending === null && !src.trim()) return;
    parts.push({ kind: "text", markdown: markdown(src) });
    pending = null;
  };
  const flush = () => {
    if (buf.length) pushText(buf.join("\n"));
    else if (pending !== null) pushText("");
    buf = [];
  };
  for (const line of marked.split("\n")) {
    const cutting = [...line.matchAll(PLACE)].filter((m) => cuts(byN(Number(m[1])).embed));
    if (!cutting.length) {
      buf.push(line);
      continue;
    }
    let at = 0;
    for (const m of cutting) {
      const before = line.slice(at, m.index);
      if (!MARKERS_ONLY.test(before)) buf.push(at === 0 ? before.trimEnd() : before.trim());
      flush();
      parts.push({ kind: "embed", n: Number(m[1]) });
      at = m.index + m[0].length;
    }
    const after = line.slice(at);
    if (!MARKERS_ONLY.test(after)) buf.push(after.trimStart());
  }
  if (buf.length || pending !== null) flush();
  return parts;
}

// The text of a note as embeds and parts, numbered from `first`; front is the frontmatter text or null.
function build(body, front, first, linked, scheme) {
  const { marked, found } = scan(body, first);
  if (!found.length) return { embeds: [], parts: null };
  return { embeds: found.map((f) => f.embed), parts: cutParts(marked, found, first, front, linked, scheme) };
}

const zeroModel = (text) => ({ embeds: [], groups: [{ block: null, parts: [{ kind: "text", markdown: render(text) }] }] });

// The reader's model of a whole note. With no embed it is exactly render() of the note, so the reader keeps
// today's code path for it (the zero-embed rule).
export function noteModel(text, linked = new Set(), scheme = FILE_SCHEME) {
  if (HAS_MARK.test(text)) return zeroModel(text);
  const front = text.match(FRONTMATTER)?.[0] ?? null;
  const { embeds, parts } = build(front === null ? text : text.slice(front.length), front, 0, linked, scheme);
  return embeds.length ? { embeds, groups: [{ block: null, parts }] } : zeroModel(text);
}

// The same model per change-marks block: the same embeds and numbers as noteModel, and parts null for a block
// with no embed (it keeps its rendered block).
export function blocksModel(lines, blocks, linked = new Set(), scheme = FILE_SCHEME) {
  if (HAS_MARK.test(lines.join("\n"))) return { embeds: [], groups: blocks.map((_b, i) => ({ block: i, parts: null })) };
  const embeds = [];
  const groups = blocks.map((block, i) => {
    if (block.kind === "frontmatter") return { block: i, parts: null };
    const built = build(lines.slice(block.start, block.end).join("\n"), null, embeds.length, linked, scheme);
    embeds.push(...built.embeds);
    return { block: i, parts: built.parts };
  });
  return { embeds, groups };
}

const isPositive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const px = (v) => Math.max(1, Math.round(v));

// The drawn box of an image (AC3): an asked width (or box) as written, never wider than the column; no size
// is the natural size scaled down to the column, never up. No natural size is a 4:3 box.
export function fitSize({ natural, asked, column }) {
  const col = isPositive(column) ? Math.max(1, Math.floor(column)) : DEFAULT_COLUMN;
  const known = natural && isPositive(natural.w) && isPositive(natural.h);
  const ratio = known ? natural.h / natural.w : 3 / 4;
  const aw = isPositive(asked?.width) ? asked.width : null;
  const ah = isPositive(asked?.height) ? asked.height : null;
  if (aw && ah) {
    const scale = Math.min(1, col / aw);
    return { w: px(aw * scale), h: px(ah * scale) };
  }
  const w = aw ? Math.min(aw, col) : known ? Math.min(natural.w, col) : col;
  return { w: px(w), h: px(w * ratio) };
}

// The column width for images: the measured reader, else the layout px, else the window, less the padding.
export function columnOf({ measured, layoutPx, viewport } = {}) {
  const width = [measured, layoutPx, viewport].find(isPositive);
  return Math.max(MIN_COLUMN, Math.floor((width ?? DEFAULT_COLUMN + PAD) - PAD));
}

const megabytes = (state) => {
  const mb = isPositive(state.size) ? state.size / 1048576 : Number(state.mb);
  return String(Math.ceil(mb * 10) / 10);
};

// What images-view.js draws for an embed in its state (AC11, AC15, AC4): the image box, a status row, or the
// remote row. null for a file embed, which stays in its text view.
export function embedItem(embed, state, column) {
  const { n, name } = embed;
  if (embed.kind === "remote") {
    const host = hostOf(embed.url);
    const text = [host ? `Remote image · ${host}` : "Remote image", embed.alt].filter(Boolean).join(" · ");
    return { kind: "remote", id: `note-image-remote-${n}`, n, text, url: embed.url };
  }
  if (embed.kind !== "image") return null;
  const status = state?.status;
  if (status === "ready") {
    const { w, h } = fitSize({ natural: state.natural, asked: { width: embed.width, height: embed.height }, column });
    return { kind: "image", id: `note-image-${n}`, n, rel: state.rel, w, h, tip: embed.alt || null };
  }
  const row = (text, action = null) => ({ kind: "row", id: `note-image-row-${n}`, n, text, action });
  const open = { id: `note-image-open-${n}`, label: "Open", op: "open" };
  if (status === "idle") return row("Show image", { id: `note-image-show-${n}`, label: "Show image", op: "show" });
  if (status === "missing") return row(`Image not found: ${name}`);
  if (status === "outside") return row(`Image outside the vault: ${name}`);
  if (status === "large") return row(`Image too large (${megabytes(state)} MB)`, open);
  if (status === "bad") return row(`Cannot show ${name}`, state.real ? open : null);
  return row(`Loading ${name}…`);
}

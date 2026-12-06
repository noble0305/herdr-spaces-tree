// The path rules of note images (critical): which vault files an embed may name, the cache name, the cleanup
// plan and the SVG check. Pure, with no Herdr or GPUI imports: it never touches the disk (plan Decision 3).
import { HIDDEN, leafOf, normKey } from "./notes.js";
import { joinPath } from "./refs.js";

// The image types and the limits live here, the lowest of the image modules, so each of them imports them from
// here and none imports another for them; note-images.js re-exports them for its callers.
export const IMAGE_EXT = Object.freeze(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
export const LIMITS = Object.freeze({ imageBytes: 10 * 1024 * 1024, perNote: 50, cacheBytes: 200 * 1024 * 1024 });
// An image whose header declares more pixels than this is not drawn (w * h).
export const MAX_PIXELS = 50_000_000;

// Cache entries: a copy, and a temp file of a copy that did not finish. Neither can match a name with "/".
export const CACHE_FILE = new RegExp(`^hs-[0-9a-f]{16}\\.(?:${IMAGE_EXT.join("|")})$`);
export const CACHE_PART = /^hs-[A-Za-z0-9]{8}\.part$/;

// A part file older than this is from a copy that died.
const PART_AGE_MS = 600 * 1000;
const SCHEME_OR_DRIVE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// The endings (any case) of a name the system would run or act on when opened: such a file is shown in its folder,
// never opened. A name with no "." in its last part (no extension) is the same.
const REVEAL_ONLY_EXT = Object.freeze(["command", "sh", "terminal", "tool", "app", "webloc", "inetloc", "fileloc", "scpt", "workflow", "pkg", "jar", "py", "pyw", "pyc", "pyo", "mpkg", "afploc", "ftploc", "smbloc", "vncloc", "prefpane", "mobileconfig"]);
const EXECUTABLE = new RegExp(`\\.(?:${REVEAL_ONLY_EXT.join("|")})$`, "i");
export const isExecutableName = (name) => {
  if (typeof name !== "string") return false;
  if (EXECUTABLE.test(name)) return true;
  // No extension: no dot in the last part, only a leading dot (.bashrc) or a trailing one (run.).
  const part = name.slice(name.lastIndexOf("/") + 1), dot = part.lastIndexOf(".");
  return dot <= 0 || dot === part.length - 1;
};

const isHiddenPath = (path) => path.split("/").some((part) => HIDDEN.has(normKey(part)));

// The written target as a vault-relative path, or null when it can only point outside the vault (AC6).
// A Markdown destination is decoded once; a wikilink target never is.
export function cleanTarget(written, syntax) {
  if (typeof written !== "string") return null;
  let target = written;
  if (syntax === "md") {
    try { target = decodeURIComponent(written); } catch {}
  }
  if (!target.trim() || target.includes("\0") || target.includes("\\")) return null;
  if (target.startsWith("/") || target.startsWith("~") || SCHEME_OR_DRIVE.test(target)) return null;
  return target;
}

// Obsidian's attachment folder from .obsidian/app.json (AC9), or null when it is missing or unsafe.
export function attachmentFolder(appJsonText) {
  if (typeof appJsonText !== "string") return null;
  let app;
  try { app = JSON.parse(appJsonText); } catch { return null; }
  if (!app || typeof app !== "object" || Array.isArray(app)) return null;
  const path = app.attachmentFolderPath;
  if (typeof path !== "string" || !path || path.includes("\0") || path.includes("\\")) return null;
  if (path === "/") return { kind: "root", path: "" };
  if (path.startsWith("/")) return null;
  const below = path === "." || path.startsWith("./");
  const parts = (below ? path.slice(1) : path).split("/").filter((part) => part && part !== ".");
  if (parts.includes("..")) return null;
  if (!parts.length) return below ? { kind: "note", path: "" } : null;
  return { kind: below ? "below" : "fixed", path: parts.join("/") };
}

// The folder the attachment setting names for a note in `noteDir`, or null.
function folderDir(folder, noteDir) {
  if (!folder) return null;
  if (folder.kind === "root") return "";
  if (folder.kind === "note") return noteDir;
  if (folder.kind === "below") return joinPath(noteDir, folder.path);
  if (folder.kind === "fixed") return joinPath("", folder.path);
  return null;
}

// Code point order, so a character outside the BMP sorts by its value and not by its UTF-16 halves.
function byCodePoint(a, b) {
  const x = Array.from(a), y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
}

// The listed form of a step path: its own entry, else the path under a listed entry that may be a folder link
// (find -H lists the link, not what is under it), else null so no arbitrary path is asked of the disk.
function listedForm(index, path) {
  const hits = index.paths.get(normKey(path));
  if (hits) return hits.includes(path) ? path : [...hits].sort(byCodePoint)[0];
  const parts = path.split("/");
  for (let k = parts.length - 1; k >= 1; k--) {
    const above = index.paths.get(normKey(parts.slice(0, k).join("/")));
    if (above) return [[...above].sort(byCodePoint)[0], ...parts.slice(k)].join("/");
  }
  return null;
}

// Step 4: the path-ending search of findAttachment, with one winner (AC5).
function endingWinner(index, target, underDir) {
  const ending = normKey(target.replace(/^(?:\.\.?\/)+/, ""));
  if (!ending) return null;
  const hits = (index.leaves.get(leafOf(ending)) ?? []).filter((file) => {
    const key = normKey(file);
    return (key === ending || key.endsWith(`/${ending}`)) && !isHiddenPath(file);
  });
  const under = (file) => underDir === null || underDir === "" || normKey(file).startsWith(`${normKey(underDir)}/`);
  const rank = (file) => [under(file) ? 0 : 1, file.split("/").length, Array.from(file).length];
  hits.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || byCodePoint(a, b);
  });
  return hits[0] ?? null;
}

// The files an embed may mean, in the order of AC5: from the note's folder, from the root, from the attachment
// folder, then by a path ending. A target that climbs above the root from the note's folder gives nothing (AC6),
// and no path with a hidden segment is ever returned (AC8). index: indexFiles() of refs.js, or null.
export function candidates(index, folder, noteDir, target) {
  if (typeof target !== "string" || !target) return [];
  const from = typeof noteDir === "string" ? noteDir : "";
  const fromNote = joinPath(from, target);
  if (fromNote === null) return [];
  const dir = folderDir(folder, from);
  const steps = [fromNote, joinPath("", target), dir === null ? null : joinPath(dir, target)];
  const out = [];
  const seen = new Set();
  const add = (path) => {
    if (!path || isHiddenPath(path) || seen.has(normKey(path))) return;
    seen.add(normKey(path));
    out.push(path);
  };
  for (const step of steps) {
    if (step !== null) add(index ? listedForm(index, step) : step);
  }
  if (index) add(endingWinner(index, target, dir));
  return out;
}

// What the disk step found, judged against the vault's real path. Outside stops there, so the same inputs
// always give the same answer (AC6, AC8).
export function classify(rootReal, found, limits = LIMITS) {
  const root = typeof rootReal === "string" ? rootReal.replace(/\/+$/, "") : "";
  if (!root || !found || typeof found.real !== "string") return { status: "missing" };
  const { real } = found;
  if (!real.startsWith(`${root}/`)) return { status: "outside" };
  const parts = real.slice(root.length + 1).split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return { status: "outside" };
  if (isHiddenPath(parts.join("/"))) return { status: "missing" };
  if (!found.regular) return { status: "bad" };
  const { size, mtime } = found;
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return { status: "bad" };
  const max = Number.isFinite(limits?.imageBytes) ? limits.imageBytes : LIMITS.imageBytes;
  if (size > max) return { status: "large", real, size };
  return { status: "ok", real, size, mtime };
}

// A 64-bit hash as 16 hex digits, written here because the mod runtime has no crypto.
function hash64(text) {
  let h1 = 0x9e3779b9, h2 = 0x85ebca6b;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n) => (n >>> 0).toString(16).padStart(8, "0");
  return hex(h2) + hex(h1);
}

// The cache name of one version of one real file (AC18): a changed file gets a new name, so image() never
// shows a stale copy it cached by path. null for a file that is not an image type.
export function cacheName(real, size, mtime) {
  if (typeof real !== "string") return null;
  const ext = leafOf(real).match(/\.([^.]+)$/)?.[1].toLowerCase();
  if (!ext || !IMAGE_EXT.includes(ext)) return null;
  return `hs-${hash64(`${real}\0${size}\0${mtime}`)}.${ext}`;
}

export const isCacheName = (name) => typeof name === "string" && (CACHE_FILE.test(name) || CACHE_PART.test(name));
const isSize = (size) => typeof size === "number" && Number.isFinite(size) && size >= 0;
const isTime = (used) => typeof used === "number" && Number.isFinite(used);

// The cache names to remove (AC19): dead part files, then the copies used longest ago until the total fits.
// entries: [{ name, size, used }] with `used` in ms. A name in `keep` (only keep.has is called) never goes.
export function cleanupPlan(entries, { limit, now, keep }) {
  const kept = (name) => Boolean(keep && typeof keep.has === "function" && keep.has(name));
  const valid = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && isCacheName(e.name) && isSize(e.size) && isTime(e.used));
  let total = valid.reduce((sum, e) => sum + e.size, 0);
  const out = new Set();
  const remove = (e) => {
    if (out.has(e.name) || kept(e.name)) return;
    out.add(e.name);
    total -= e.size;
  };
  if (isTime(now)) {
    for (const e of valid) if (CACHE_PART.test(e.name) && now - e.used > PART_AGE_MS) remove(e);
  }
  const files = valid.filter((e) => CACHE_FILE.test(e.name))
    .sort((a, b) => a.used - b.used || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of files) {
    if (!(total > limit)) break;
    remove(e);
  }
  return [...out];
}

// True when a reference reads nothing outside the file: a #fragment or a data: URL.
const isLocalRef = (value) => {
  const v = value.trim();
  return v.startsWith("#") || v.startsWith("data:");
};
const isRefAttr = (name) => name === "href" || name === "src" || name.endsWith(":href") || name.endsWith(":src");
const unquote = (value) => value.replace(/^["']/, "").replace(/["']$/, "");

// Every url( in the text names a #fragment or a data: URL.
function cssLocal(s) {
  for (const m of s.matchAll(/url\(\s*["']?([^"')]*)/g)) if (!isLocalRef(m[1])) return false;
  return true;
}

// Every href or src of an element other than <a> is local. One linear pass: an open tag, then its attributes,
// with quoted values read whole so a ">" inside a value does not end the tag.
function refsLocal(s) {
  const open = /<\s*\/?([^\s/>]*)/g;
  const attr = /\s*(?:(\/?>)|([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?|[\s\S])/y;
  let at = 0;
  for (;;) {
    open.lastIndex = at;
    const tag = open.exec(s);
    if (!tag) return true;
    attr.lastIndex = open.lastIndex;
    for (;;) {
      const m = attr.exec(s);
      if (!m) return true;
      if (m[1]) break;
      if (m[2] && m[3] !== undefined && tag[1] !== "a" && isRefAttr(m[2]) && !isLocalRef(unquote(m[3]))) return false;
    }
    at = attr.lastIndex;
  }
}

// An SVG is shown only when it can make nothing read another file or the network (plan Decision 6). Text that is
// not SVG passes: the header check decides the type.
export function svgSafe(text) {
  if (typeof text !== "string") return false;
  const s = text.toLowerCase();
  if (/<!entity|<\?xml-stylesheet|@import|<\s*script\b/.test(s)) return false;
  return cssLocal(s) && refsLocal(s);
}

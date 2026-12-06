// The host side of note images (plan Decisions 3 to 5): find the real file, copy it into the cache, clean the
// cache. Every path is an exec argument, never script text. The one delete is the fixed /bin/rm call in removeIn,
// on a cache name directly in the real cache folder: rm removes a link as a link and refuses a folder (ADR-0016).
// deps is for tests; no function throws.

import { exec, readTextFile, appHome, window } from "herdr";
import { snapshotFiles } from "./vault-io.js";
import { indexFiles } from "./refs.js";
import { attachmentFolder, cleanupPlan, isCacheName, isExecutableName, CACHE_FILE, CACHE_PART, LIMITS } from "./image-resolve.js";

export const CACHE_REL = "herdsidian-cache/images";

const real = { exec, readTextFile, appHome, get platform() { return window()?.platform; } };

// The real path of an existing entry, every link followed (at most 40 hops). A path ending in a newline is cut
// by $(...), so it never equals itself and fails the checks that use it.
const REAL_FN = [
  "real() {",
  "  p=$1; n=0",
  '  while [ -L "$p" ]; do',
  "    n=$((n + 1)); [ \"$n\" -gt 40 ] && return 1",
  '    d=$(cd -P -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || return 1',
  '    t=$(readlink -- "$p") || return 1',
  '    case $t in /*) p=$t ;; *) p=$d/$t ;; esac',
  "  done",
  '  d=$(cd -P -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || return 1',
  "  printf '%s/%s' \"${d%/}\" \"$(basename -- \"$p\")\"",
  "}",
  // Size and mtime in seconds: BSD stat first, then GNU (as noteTime does).
  "info() { stat -f '%z %m' -- \"$1\" 2>/dev/null || stat -c '%s %Y' -- \"$1\" 2>/dev/null; }",
];

// $1 = vault; $2... = candidates. For the first that exists (a broken link does not): rootReal, real, size,
// mtime, file|other, each ended by NUL. Exit 1: none exists; 2: no vault; 3: no stat.
const LOCATE_SCRIPT = [
  ...REAL_FN,
  'root=$(cd -P -- "$1" 2>/dev/null && pwd -P) || exit 2',
  "root=${root%/}",
  "shift",
  'for c in "$@"; do',
  '  p=$root/$c',
  '  [ -e "$p" ] || continue',
  '  r=$(real "$p") || continue',
  '  if [ -f "$r" ]; then kind=file; else kind=other; fi',
  '  s=$(info "$r") || exit 3',
  "  case $s in *[!0-9\\ ]*|'') exit 3 ;; esac",
  "  printf '%s\\0%s\\0%s\\0%s\\0%s\\0' \"$root\" \"$r\" \"${s% *}\" \"${s#* }\" \"$kind\"",
  "  exit 0",
  "done",
  "exit 1",
].join("\n");

// The cache folder from the real app home in $1. Its parent and itself must not be links, checked before any
// mkdir -p, and pwd -P inside it must give the same path back.
const CACHE_DIR = [
  'h=$(cd -P -- "$1" 2>/dev/null && pwd -P) || exit 2',
  "c=${h%/}/herdsidian-cache",
  "d=$c/images",
  '{ [ -L "$c" ] || [ -L "$d" ]; } && exit 2',
];
const CACHE_SAME = [
  '{ [ -L "$c" ] || [ -L "$d" ] || [ ! -d "$d" ]; } && exit 2',
  '[ "$(cd -P -- "$d" 2>/dev/null && pwd -P)" = "$d" ] || exit 2',
  "printf '%s\\0' \"$d\"",
];

// $1 = app home, $2 = list | dir. Prints the real cache folder, then (list) name, size, mtime in seconds of each
// regular, non-link hs-* entry directly in it, each ended by NUL. Exit 5: no cache folder (nothing is made).
const LIST_SCRIPT = [
  ...CACHE_DIR,
  '{ [ -e "$c" ] && [ -e "$d" ]; } || exit 5',
  ...CACHE_SAME,
  '[ "$2" = list ] || exit 0',
  'for f in "$d"/hs-*; do',
  '  [ -L "$f" ] && continue',
  '  [ -f "$f" ] || continue',
  "  s=$(stat -f '%z %m' -- \"$f\" 2>/dev/null || stat -c '%s %Y' -- \"$f\" 2>/dev/null) || continue",
  "  printf '%s\\0%s\\0%s\\0' \"${f##*/}\" \"${s% *}\" \"${s#* }\"",
  "done",
].join("\n");

// $1 = app home, $2 = rootReal, $3 = real, $4 = size, $5 = mtime, $6 = cache name, $7 = header bytes.
// Prints the real cache folder, then hit|copied and the header as hex, each ended by NUL. Exit 2: the cache
// folder or the destination is not safe; 3: the source is not the checked file any more; 4: the copy failed.
// After the temp file is made its name is printed, so the caller can remove it on a failure.
const ENSURE_SCRIPT = [
  ...REAL_FN,
  'nb=$7',
  "hex() { head -c \"$nb\" -- \"$dst\" 2>/dev/null | od -An -v -tx1 | tr -d ' \\n'; }",
  ...CACHE_DIR,
  'mkdir -p -- "$d" 2>/dev/null || exit 2',
  ...CACHE_SAME,
  'dst=$d/$6',
  '[ -L "$dst" ] && exit 2',
  'if [ -e "$dst" ]; then',
  '  [ -f "$dst" ] || exit 2',
  '  s=$(info "$dst")',
  '  if [ "${s% *}" = "$4" ]; then',
  '    touch -h -- "$dst" 2>/dev/null || exit 2',
  "    printf 'hit\\0%s\\0' \"$(hex)\"",
  "    exit 0",
  "  fi",
  "fi",
  '[ "$(cd -P -- "$2" 2>/dev/null && pwd -P)" = "$2" ] || exit 3',
  'r=$(real "$3") || exit 3',
  '[ "$r" = "$3" ] || exit 3',
  'case $r in "$2"/*) ;; *) exit 3 ;; esac',
  '{ [ -f "$r" ] && [ ! -L "$r" ]; } || exit 3',
  '[ "$(info "$r")" = "$4 $5" ] || exit 3',
  // mktemp fills only trailing X's on macOS: take a free name, then make it exclusively (noclobber).
  't=$(mktemp -u "$d/hs-XXXXXXXX") || exit 4',
  "t=$t.part",
  'case ${t##*/} in hs-????????.part) ;; *) exit 4 ;; esac',
  '( set -C && : > "$t" ) 2>/dev/null || exit 4',
  "printf '%s\\0' \"${t##*/}\"",
  // -P: a link swapped in at the last moment is copied as a link, then refused below.
  'cp -P -- "$r" "$t" 2>/dev/null || exit 4',
  '{ [ -f "$t" ] && [ ! -L "$t" ]; } || exit 4',
  's=$(info "$t")',
  '[ "${s% *}" = "$4" ] || exit 3',
  '[ "$(real "$3")" = "$3" ] || exit 3',
  '{ [ -L "$dst" ] || { [ -e "$dst" ] && [ ! -f "$dst" ]; }; } && exit 2',
  'mv -f -- "$t" "$dst" 2>/dev/null || exit 4',
  "printf 'copied\\0%s\\0' \"$(hex)\"",
].join("\n");

// $1 = vault, $2 = a path. Prints the real path of $2 and NUL when it is a regular file inside the real vault;
// exit 2: no vault; 3: not such a file. The values are arguments, never script text.
const CHECK_SCRIPT = [
  ...REAL_FN,
  'root=$(cd -P -- "$1" 2>/dev/null && pwd -P) || exit 2',
  'root=${root%/}',
  'r=$(real "$2") || exit 3',
  '{ [ -f "$r" ] && [ ! -L "$r" ]; } || exit 3',
  'case $r in "$root"/*) ;; *) exit 3 ;; esac',
  "printf '%s\\0' \"$r\"",
].join("\n");

const REASONS = { 2: "cache", 3: "changed", 4: "copy" };
// Enough of the file for image-size.js: a JPEG's SOF can sit after a large EXIF block.
const headBytes = (name) => (/\.jpe?g$/.test(name) ? 262144 : 4096);

const absolute = (p) => typeof p === "string" && p.startsWith("/") && !p.includes("\0");
const trim = (p) => p.replace(/\/+$/, "");
const digits = (s) => (/^\d+$/.test(s) ? Number(s) : NaN);

// An absolute, clean path whose last two segments are the cache folder. The caller's dir must also be what a
// shell step of this module printed; this is the lexical part only.
function isCacheDir(dir) {
  if (!absolute(dir) || dir.includes("\n") || !dir.endsWith(`/${CACHE_REL}`)) return false;
  return dir.slice(1).split("/").every((part) => part && part !== "." && part !== "..");
}

// A failed or throwing exec is a non-zero code, so every caller has one failure path.
async function run(deps, cmd, args) {
  try {
    const r = await deps.exec(cmd, args);
    return { code: r?.code, stdout: typeof r?.stdout === "string" ? r.stdout : "" };
  } catch {
    return { code: -1, stdout: "" };
  }
}

// The NUL-ended fields of an answer; a cut last field is dropped.
const fields = (stdout) => stdout.split("\0").slice(0, -1);

// The real cache folder and (list) its entries, from one fresh shell step. null: a failed check (a link in the
// way, a bad answer); { dir: null }: there is no cache folder.
async function listCache(deps, mode) {
  let home;
  try { home = deps.appHome(); } catch { return null; }
  if (!absolute(home)) return null;
  const r = await run(deps, "sh", ["-c", LIST_SCRIPT, "herdsidian", home, mode]);
  if (r.code === 5) return { dir: null, entries: [] };
  if (r.code !== 0 || !r.stdout.endsWith("\0")) return null;
  const [dir, ...rest] = fields(r.stdout);
  if (!isCacheDir(dir) || (mode === "list" && rest.length % 3 !== 0)) return null;
  const entries = [];
  if (mode === "list") {
    for (let i = 0; i < rest.length; i += 3) entries.push({ name: rest[i], size: digits(rest[i + 1]), used: digits(rest[i + 2]) * 1000 });
  }
  return { dir, entries };
}

// The one delete. dir is a real cache folder printed by a shell step; the name is tested again here.
async function removeIn(dir, name, deps) {
  if (!isCacheDir(dir) || !isCacheName(name)) return false;
  const path = `${dir}/${name}`;
  try {
    const r = await deps.exec("/bin/rm", ["-f", "--", path]);
    return r?.code === 0;
  } catch {
    return false;
  }
}

// The vault's file list and attachment folder: { index | null, folder | null } (AC9, AC10).
export async function vaultIndex(vault, deps = real) {
  const readFolder = async () => {
    try {
      return attachmentFolder(await deps.readTextFile(`${trim(vault)}/.obsidian/app.json`));
    } catch {
      return null;
    }
  };
  if (!absolute(vault) || !trim(vault)) return { index: null, folder: null };
  const [files, folder] = await Promise.all([snapshotFiles(vault, deps).catch(() => null), readFolder()]);
  return { index: files ? indexFiles(files) : null, folder };
}

// The first candidate that exists, with its real path: { rootReal, real, size, mtime, regular } | null.
export async function locate(vault, rels, deps = real) {
  if (!absolute(vault) || !Array.isArray(rels) || !rels.length || !rels.every((rel) => typeof rel === "string")) return null;
  const r = await run(deps, "sh", ["-c", LOCATE_SCRIPT, "herdsidian", vault, ...rels]);
  if (r.code !== 0 || !r.stdout.endsWith("\0")) return null;
  const f = fields(r.stdout);
  if (f.length !== 5) return null;
  const [rootReal, path, size, mtime, kind] = f;
  if (!absolute(rootReal) || !absolute(path) || !["file", "other"].includes(kind)) return null;
  if (Number.isNaN(digits(size)) || Number.isNaN(digits(mtime))) return null;
  return { rootReal, real: path, size: digits(size), mtime: digits(mtime), regular: kind === "file" };
}

// The checked copy of one real file in the cache (AC7, AC18, AC20):
// { ok: true, copied, hex } | { ok: false, reason: "cache" | "changed" | "copy" }.
export async function ensure({ rootReal, real: path, size, mtime, name }, deps = real) {
  if (!absolute(rootReal) || !absolute(path) || !CACHE_FILE.test(name ?? "")) return { ok: false, reason: "changed" };
  let home;
  try { home = deps.appHome(); } catch { return { ok: false, reason: "cache" }; }
  if (!absolute(home)) return { ok: false, reason: "cache" };
  const r = await run(deps, "sh", ["-c", ENSURE_SCRIPT, "herdsidian", home, rootReal, path, String(size), String(mtime), name, String(headBytes(name))]);
  const f = fields(r.stdout);
  const [dir, second] = f;
  if (r.code === 0) {
    // A copy prints the temp name before its result: dir, [part,] hit | copied, hex.
    const [status, hex] = f.slice(-2);
    const shape = f.length === 3 || (f.length === 4 && status === "copied" && CACHE_PART.test(second));
    if (shape && isCacheDir(dir) && (status === "copied" || status === "hit") && /^[0-9a-f]*$/.test(hex)) {
      return { ok: true, copied: status === "copied", hex };
    }
    return { ok: false, reason: "copy" };
  }
  // A temp file left by a failed copy; a link swapped in there is removed as a link.
  if (CACHE_PART.test(second ?? "")) await removeIn(dir, second, deps);
  return { ok: false, reason: REASONS[r.code] ?? "copy" };
}

// Trims the cache (AC19): dead part files, then the copies used longest ago down to the limit; a name in keep
// stays. -> { removed, bytes } (bytes left) | null when the cache folder check fails.
export async function cleanCache(keep, deps = real) {
  const limit = Number.isFinite(deps.limits?.cacheBytes) ? deps.limits.cacheBytes : LIMITS.cacheBytes;
  const list = await listCache(deps, "list");
  if (!list) return null;
  if (!list.dir) return { removed: 0, bytes: 0 };
  const sizes = new Map(list.entries.filter((e) => isCacheName(e.name) && Number.isFinite(e.size)).map((e) => [e.name, e.size]));
  let bytes = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  let removed = 0;
  for (const name of cleanupPlan(list.entries, { limit, now: Date.now(), keep })) {
    if (!(await removeIn(list.dir, name, deps))) continue;
    removed += 1;
    bytes -= sizes.get(name) ?? 0;
  }
  return { removed, bytes };
}

// The guarded public delete, kept for tests and future callers (the cleanup uses removeIn on the folder it just
// listed). Removes one cache entry. Stateless: dir must equal the real cache folder, resolved again now, so a folder that
// only ends like the cache is refused. -> true when rm removed it.
export async function removeCached(dir, name, deps = real) {
  if (!isCacheName(name) || !isCacheDir(dir)) return false;
  const list = await listCache(deps, "dir");
  if (!list?.dir || list.dir !== dir) return false;
  return removeIn(dir, name, deps);
}

// The text of a cached copy (an SVG to check), or null.
export async function cachedText(name, deps = real) {
  if (!CACHE_FILE.test(name ?? "")) return null;
  try {
    const home = deps.appHome();
    if (!absolute(home)) return null;
    const text = await deps.readTextFile(`${trim(home)}/${CACHE_REL}/${name}`);
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

// The vault file itself, never the cache copy (AC13). A path that ends like something the system would run is
// shown in its folder and never opened; every way to open a vault file comes here.
export async function openFile(path, deps = real) {
  if (!absolute(path)) return;
  if (isExecutableName(path)) return revealFile(path, deps);
  await run(deps, deps.platform === "macos" ? "open" : "xdg-open", [path]);
}

// The click-time check: the path is resolved again on disk now, and only a regular file inside the vault goes on to
// openFile, by its fresh real path (a link swapped in since the load is followed here, and a folder, a missing
// path or one outside the vault does nothing). One shell step with a fixed script.
export async function openChecked(vault, path, deps = real) {
  if (!absolute(vault) || !absolute(path)) return;
  const r = await run(deps, "sh", ["-c", CHECK_SCRIPT, "herdsidian", vault, path]);
  if (r.code !== 0 || !r.stdout.endsWith("\0")) return;
  const f = fields(r.stdout);
  if (f.length !== 1 || !absolute(f[0])) return;
  await openFile(f[0], deps);
}

// macOS shows the file in Finder; Linux has no such call, so it opens the file's folder.
export async function revealFile(path, deps = real) {
  if (!absolute(path)) return;
  if (deps.platform === "macos") await run(deps, "open", ["-R", path]);
  else await run(deps, "xdg-open", [path.slice(0, path.lastIndexOf("/")) || "/"]);
}

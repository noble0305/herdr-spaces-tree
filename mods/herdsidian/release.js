// The version list and the start gate: which window (welcome or release notes) opens once per install or
// update. Canonical copy: lib/release.js. Pure (no Herdr or GPUI imports), so Node tests import it.

// Newest first; lint checks it equals the `## x.y.z` headings of CHANGELOG.md, in order.
export const RELEASES = ["1.12.0", "1.11.0", "1.10.0", "1.9.0", "1.8.1", "1.8.0", "1.7.0", "1.6.0", "1.5.0", "1.4.0", "1.3.0", "1.2.0", "1.1.0", "1.0.0"];
export const HERDSIDIAN_VERSION = RELEASES[0];

// shared() key holding { welcomed, lastSeen }: written whole by the toolbar's gate.
export const RELEASE_STORE = "herdsidian.release";

// The last release that wrote no record: an older install with no record counts as an update from it.
export const LAST_UNRECORDED = "1.3.0";

// Stores an older Herdsidian leaves behind: any of them set means this is not a fresh install.
export const LEGACY_STORES = ["herdsidian.settings", "herdsidian.sidebar", "herdsidian.sidebar-layout", "herdsidian.vault"];

// "1.3.0" or "v1.3.0" -> [1, 3, 0]; anything else -> null. Only strings are read, so nothing calls toString.
export function parseVersion(value) {
  const match = typeof value === "string" ? /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value) : null;
  return match ? match.slice(1).map(Number) : null;
}

const compareParts = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
};

// -1, 0 or 1, numeric per part (1.10.0 > 1.9.0); null when either is not a version.
export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  return x && y ? compareParts(x, y) : null;
}

// read = (key) => value. A null value counts as not set.
export const hasLegacyStores = (read) =>
  typeof read === "function" && LEGACY_STORES.some((key) => read(key) !== undefined && read(key) !== null);

// { open, record }: the page to open (null, { page: "welcome" } or { page: "notes", versions }) and the value to
// store in RELEASE_STORE (null = write nothing). A present record never gives the welcome; lastSeen never goes down.
export function releaseGate({ record, existing, installed = HERDSIDIAN_VERSION, releases = RELEASES } = {}) {
  const now = parseVersion(installed);
  if (!now) return { open: null, record: null };
  const lastSeen = now.join(".");
  // Releases above `from` and up to the installed one, in list order (newest first).
  const notes = (from) => {
    const versions = (Array.isArray(releases) ? releases : []).filter(
      (v) => compareVersions(v, from) === 1 && compareVersions(v, lastSeen) !== 1,
    );
    return versions.length ? { page: "notes", versions } : null;
  };
  if (record === undefined || record === null) {
    return existing === true
      ? { open: notes(LAST_UNRECORDED), record: { welcomed: false, lastSeen } }
      : { open: { page: "welcome" }, record: { welcomed: true, lastSeen } };
  }
  const stored = typeof record === "object" && !Array.isArray(record) ? record : {};
  const welcomed = stored.welcomed === true;
  const seen = parseVersion(stored.lastSeen);
  if (!seen) return { open: null, record: { welcomed, lastSeen } };
  if (compareParts(seen, now) >= 0) return { open: null, record: null };
  return { open: notes(seen.join(".")), record: { welcomed, lastSeen } };
}

// The overlay spec of the window, for openOverlay: the key makes a second open replace the first.
export const releaseOverlay = (open) => ({
  mod: "herdsidian",
  kind: "window",
  key: "herdsidian-release",
  width: 560,
  height: 620,
  props: { release: open },
});

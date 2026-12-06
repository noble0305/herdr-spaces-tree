// The order of the Notes tree: the one Obsidian's file explorer uses, read from the vault's workspace.json. The Files tab
// uses its name order too.
// Pure (no herdr or gpui import), so Node tests import it. Herdr's engine has no Intl and its localeCompare compares
// character codes ("CLAUDE" before "Career", "10" before "2"), so the comparison is written here.

import { base } from "./notes.js";

// Where Obsidian keeps the explorer's state, under the vault.
export const WORKSPACE = ".obsidian/workspace.json";
export const DEFAULT_ORDER = "alphabetical";
// Obsidian's names. The time orders are newest first; "Reverse" is oldest first.
const TIMES = { byModifiedTime: ["modified", -1], byModifiedTimeReverse: ["modified", 1], byCreatedTime: ["created", -1], byCreatedTimeReverse: ["created", 1] };

export const needsTimes = (order) => Object.hasOwn(TIMES, order);

// The sort order in the text of workspace.json: null when it does not say one this file knows, undefined when the text is
// not JSON (read while it is being written).
export function parseOrder(text) {
  let root;
  try { root = JSON.parse(text); } catch { return undefined; }
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (node.type === "file-explorer") {
      const order = node.state?.sortOrder;
      if (order === DEFAULT_ORDER || order === "alphabeticalReverse" || needsTimes(order)) return order;
    }
    stack.push(...Object.values(node));
  }
  return null;
}

// Symbols first, the ASCII ones in the order of the Unicode collation; then digits, then letters.
const SYMBOLS = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
const rank = (ch) => {
  const i = SYMBOLS.indexOf(ch);
  return i >= 0 ? i : /\p{L}/u.test(ch) ? 1000 : 500;
};

// Runs of digits and single characters, with no case and no accents.
const partsOf = (name) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/\d+|\D/gu) ?? [];
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function compareParts(x, y) {
  for (let i = 0; i < x.length && i < y.length; i++) {
    if (x[i] === y[i]) continue; // names that start the same are common, and the ranks below cost a pattern each
    const a = x[i], b = y[i], da = /^\d/.test(a), db = /^\d/.test(b);
    let d;
    if (da && db) {
      const m = a.replace(/^0+(?=\d)/, ""), n = b.replace(/^0+(?=\d)/, "");
      d = m.length - n.length || byCode(m, n);
    } else d = (da ? 900 : rank(a)) - (db ? 900 : rank(b)) || byCode(a, b);
    if (d) return d;
  }
  return x.length - y.length;
}

// One folder's entries ({ name, dir }) in `order`: folders first and always by name A-Z, as in Obsidian, whose order is for
// the notes only. `times`: Map name -> { created, modified }, for the time orders; notes with the same time go by name.
// `label`: the name compared; a note's has no .md, as Obsidian shows it.
export function sortEntries(entries, order = DEFAULT_ORDER, times = null, label = (e) => (e.dir ? e.name : base(e.name))) {
  const back = order === "alphabeticalReverse" ? -1 : 1, [field, way] = TIMES[order] ?? [];
  const time = (e) => times?.get(e.name)?.[field] ?? 0;
  return entries.map((e) => ({ e, parts: partsOf(label(e)) }))
    .sort((a, b) => Number(b.e.dir) - Number(a.e.dir)
      || (field && !a.e.dir ? way * (time(a.e) - time(b.e)) : 0)
      || (a.e.dir ? 1 : back) * (compareParts(a.parts, b.parts) || byCode(a.e.name, b.e.name)))
    .map(({ e }) => e);
}

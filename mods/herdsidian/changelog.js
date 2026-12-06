// The changelog parser: Herdr's format in, plain entries out. Pure: no herdr or gpui imports.

const VERSION = /^v?(\d+\.\d+\.\d+)(?:\s+-\s+\d{4}-\d{2}-\d{2})?\s*$/;

// "- **Headline.** detail" gives { headline, detail }; no bold part gives the whole text as the headline.
function newsItem(text) {
  const m = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text);
  return m ? { headline: m[1].trim(), detail: m[2].trim() } : { headline: text, detail: "" };
}

// Entries of a CHANGELOG.md: [{ version, news, fixed, items }] in file order.
export function parseChangelog(text) {
  if (typeof text !== "string") return [];
  const entries = [];
  let entry = null;
  let section = "";
  let open = null; // the bullet an indented line continues: { list, index }
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) {
      const m = VERSION.exec(line.slice(3).trim());
      entry = m ? { version: m[1], news: [], fixed: [], items: [] } : null;
      if (entry) entries.push(entry);
      section = "";
      open = null;
      continue;
    }
    if (!entry) continue;
    if (/^### /.test(line)) {
      section = line.slice(4).trim().toLowerCase();
      open = null;
      continue;
    }
    if (line.startsWith("![")) {
      open = null;
      continue;
    }
    const bullet = /^- (.*)$/.exec(line);
    if (bullet) {
      const body = bullet[1].trim();
      open = null;
      if (section === "new") {
        entry.news.push(body);
        open = { list: entry.news };
      } else if (section === "fixed") {
        entry.fixed.push(body);
        open = { list: entry.fixed };
      } else if (section === "") {
        entry.items.push(body);
        open = { list: entry.items };
      }
      continue;
    }
    if (open && /^\s+\S/.test(line)) {
      const list = open.list;
      list[list.length - 1] = `${list[list.length - 1]} ${line.trim()}`;
      continue;
    }
    if (line.trim() === "") open = null;
  }
  for (const e of entries) e.news = e.news.map(newsItem);
  return entries;
}

// The entries of `versions`, newest first; versions with no entry are left out.
export function notesFor(entries, versions) {
  if (!Array.isArray(entries) || !Array.isArray(versions)) return [];
  return entries.filter((e) => versions.includes(e.version));
}

// The content of the welcome window (pure): what each sidebar tab is for, and the four cards with keys read from
// the live bindings. A missing binding gives a null key (or a fallback text), never a wrong key.
import { SIDEBAR_TABS, TAB_LABELS, TAB_ICONS, keyHint } from "./keys.js";

export const TAB_ABOUT = {
  notes: "Read and edit the notes of your vault.",
  files: "Browse the folder of the focused terminal.",
  changes: "See what the agent changed, file by file.",
  git: "History, branches, and fetch, pull and push after a confirm.",
};

// "⌃1-9" from the keys of `${prefix}1` and `${prefix}9`; the key of 1 alone when 9 differs; null with no binding.
export function rangeHint(bindings, prefix, layoutName) {
  const one = keyHint(bindings, `${prefix}1`, layoutName);
  if (!one) return null;
  const nine = keyHint(bindings, `${prefix}9`, layoutName);
  if (nine && nine.slice(0, -1) === one.slice(0, -1)) return `${one}-9`;
  return one;
}

// The four cards: [{ id, title, text?, lines? }]; a line is { id, icon?, label, key, text? }.
export function welcomeCards({ bindings, layoutName, tabs = SIDEBAR_TABS }) {
  const key = (action) => keyHint(bindings, action, layoutName);
  const open = key("herdsidian-tabs.notes");
  const palette = key("mod.open:herdsidian");
  return [
    { id: "start", title: "Start here",
      text: open ? `Press ${open} to open Notes, then choose your Obsidian vault.` : "Open Notes, then choose your Obsidian vault." },
    { id: "tabs", title: "The right sidebar",
      lines: tabs.map((id) => ({ id, icon: TAB_ICONS[id], label: TAB_LABELS[id], key: key(`herdsidian-tabs.${id}`), text: TAB_ABOUT[id] })) },
    { id: "hide", title: "Hide what you do not use",
      text: palette ? `Turn tabs off in ${palette} → Settings → Sidebar tabs. One tab always stays.`
        : "Turn tabs off in the palette, in Settings → Sidebar tabs. One tab always stays." },
    { id: "keys", title: "Keys",
      lines: [
        { id: "palette", label: "Command palette", key: palette },
        { id: "next", label: "Next agent that needs you", key: key("guide-agents.next-blocked") },
        { id: "link", label: "Link a note to the agent", key: key("herdsidian.link") },
        { id: "spaces", label: "Switch space", key: rangeHint(bindings, "space.select:", layoutName) },
        { id: "agents", label: "Focus an agent", key: rangeHint(bindings, "guide-agents.focus-", layoutName) },
      ] },
  ];
}

// The rules of the Changes tab in two columns (list + diff). Plan: .spec/herdsidian-changes-ide-plan.md (Decision 2).
// Pure: the tab hands in the full-width state and its own width; nothing here reads the layout.

// list: the list column's width · min: the tab width from which two columns are drawn · band: the card's cap in the band.
export const IDE = { list: 280, min: 760, band: 720 };

export const SELECT_TEXT = "Select a file to see its diff.";
export const NARROW_TEXT = "Split needs 520 px for the diff: shown unified.";

// Only a real true and a finite width of 760 or more: an unknown value is one column.
export const twoColumns = (fullOn, width) => fullOn === true && typeof width === "number" && Number.isFinite(width) && width >= IDE.min;

// The list column can be dragged: its least width, and what the diff keeps.
const LIST_MIN = 180;
const DIFF_MIN = 320;

// The list width drawn: the one the person chose, inside what the tab width leaves. The choice itself is never cut.
export const listWidth = (chosen, width) => Math.round(Math.max(LIST_MIN, Math.min(chosen, width - DIFF_MIN)));

export const diffWidth = (width, list = IDE.list) => width - list;

// "normal": no full width · "full": full width in one column · "ide": two columns.
export const modeKey = (fullOn, width) => (fullOn !== true ? "normal" : twoColumns(fullOn, width) ? "ide" : "full");

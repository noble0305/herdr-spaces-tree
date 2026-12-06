# Changelog

## 1.12.0

### New
- **Drag the file list in Changes.** In full width, drag the line between the file list and the diff to read long file names. A double click goes back to the first width. The width is remembered.
- **Notes in Obsidian's order.** The tree uses the sort order chosen in Obsidian (name, modified or created time) and follows it when you change it. Names sort as in Obsidian: `note 2` before `note 10`, with no difference for capitals. The Files tab sorts names the same way.

### Changed
- Notes reads only the folders that changed, and one time for changes that come together.
- Changes reads git again when you come back to Herdr, and every 30 seconds while you look at it.

### Fixed
- The note you read keeps its scroll position when an agent changes it, and when the change marks go away.

## 1.11.0

### New
- **Select code in a diff.** Drag over the code of a diff in Changes or Git to select any part of it, then press `⌘C` to copy it without the signs. A double click selects a word and a triple click a line. Shift and a click extend the selection, and `Esc` clears it.
- **Send the selection to an agent.** Right-click the selected code to copy it, send it to the focused agent or copy `path:12-18`.

## 1.10.0

### New
- **Switch branches in the Git tab.** Click the branch name to find a local or remote branch, then confirm. Your uncommitted changes come along, and git stops if the switch would overwrite one. The confirm names an agent that is working in that folder.
- A branch that is open in another worktree takes you to that worktree.

### Changed
- The Git button you need next (Fetch, Pull or Push) is highlighted and shows its count. The dots on the buttons are gone; the tooltip says which ones ask first.
- A commit's details take less room, so more of its files fit.
- In the left sidebar, Agents gets twice the height of Spaces.

## 1.9.0

### New
- **Choose the worktree.** When a repo has several git worktrees, a bar under the tabs lets Files, Changes and Git show any of them. Your terminal stays where it is, and one click goes back to following the focused pane.
- **See work in other worktrees.** A dot marks a worktree that changed since you last looked at it, also when the agent runs in a pane of another folder. The Changes tab shows the dot too.

### Fixed
- In a linked worktree, Changes and Git now notice a commit or a `git add` made in a terminal, and a merge or rebase in progress.

## 1.8.1

### Fixed
- The result of a Git action is no longer lost when you move to another repo just before it ends.
- Stage and Unstage do not run while the last read of the repo failed, so a file that got a conflict meanwhile is not marked as resolved.

## 1.8.0

### New
- **Changes side by side in full width.** In full width the Changes tab keeps the file list on the left and shows the diff on the right.

## 1.7.0

### New
- **Stage, unstage and discard from the Changes tab.** Hover a file, right-click it or open its diff to stage it, unstage it or discard its changes. Discard asks first, and a file git does not track goes to the Trash.
- **Staged marks.** A file in the Changes list shows when it is staged or partly staged.

## 1.6.0

### New
- **Images in Notes.** Read mode shows `![[image.png]]`, `![[image.png|300]]` and `![alt](path.png)` from your vault (PNG, JPEG, GIF and WebP animated, SVG). Click opens it in the system viewer; right-click copies its path or reveals it in Finder.
- **Safe by design.** Images are read only from inside the vault and copied to a small cache (up to 10 MB each); remote images show as a link and are never downloaded.

## 1.5.0

### New
- **Full-width sidebar.** Press ⇧⌘M, the new header button or Settings → Layout → Full width to give the right sidebar the whole window; press again to go back to the width you had.
- **Snap when you drag it wide.** Drag the sidebar so wide that the terminals would get too narrow and it snaps to full width when you let go; drag the left edge back to bring the columns back.

## 1.4.0

### New
- **Hide the tabs you do not use.** Open the palette (⌘K), go to Settings → Sidebar tabs, and turn a tab off, or right-click a tab and choose Hide tab. One tab always stays.
- **A welcome for new users.** A short tour of the right sidebar and the main keys, shown once on first start. Open it again from Settings → Help.
- **What's new.** Help shows the notes of the installed version. After an update, the notes of the versions in between open once.

## 1.3.0

### New
- **Glass opacity per theme.** Each theme now sets how see-through the window glass is, and the glass keeps a gutter around the panes.

## 1.2.0

### New
- **A Git tab.** See history and branches, and see a diff for each file. Git actions ask you to confirm first.
- **Animated tabs.** Switching tabs animates, and you can reorder the tabs and split the right sidebar.
- **A right-click menu on text.** Right-click text in a note, a file or a diff to use it.

### Fixed
- Long diff lines now wrap inside the pane instead of panning sideways.

## 1.1.0

### New
- **Quieter alerts.** The needs-you card is skipped for the pane you are looking at.

## 1.0.0

### New
- **Your Obsidian vault in Herdr.** Notes sits in a right sidebar and opens your vault.
- **A command palette.** Press ⌘K to search and run commands, and send a note to an agent.
- **A note graph and agent context.** The Notes panel shows the local graph of a note and the context of an agent.
- **Eight themes.** Themes follow Herdr, with light variants.
- **Window glass.** A glass window with desktop blur, with a switch in Settings.
- **Archive and Restore.** Hide spaces and agents in an Archived section, and archive or restore them from the ⌘K palette.
- **Agent toast cards.** Cards tell you when an agent needs you. Close a card with the X, or go to the agent from an error.
- **Usage.** See usage for Kiro and Grok, and a context ring for each agent.
- **A new sidebar.** Settings in the palette, and a key to jump to the next blocked agent.
- **Files and Changes together.** Open them side by side, next to Search.
- **Notes.** A right-click menu in the vault tree, and a mark on notes changed outside Herdsidian.

### Fixed
- Links inside code are ignored, and the vault watcher is more robust.
- The key hints always show on the space rows.
- Kiro credits are read from messages.jsonl.

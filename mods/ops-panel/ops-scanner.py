#!/usr/bin/env python3
"""Scan repo / agent-ops / second-brain Markdown tasks & briefs safely and fast."""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

TASK_OPEN_RE = re.compile(r"^\s*[-*]\s+\[\s\]\s+", re.M)
TASK_DONE_RE = re.compile(r"^\s*[-*]\s+\[[xX]\]\s+", re.M)
HEADING_RE = re.compile(r"^#\s+(.+)$", re.M)


def _inspect_md(path: Path, root: Path, badge: str) -> dict | None:
    try:
        st = path.stat()
        if st.st_size > 512 * 1024:
            return None
        text = path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return None
    m = HEADING_RE.search(text)
    title = (m.group(1).strip() if m else path.stem).lstrip("#").strip()
    title = re.sub(r"[`*]", "", title)[:64]
    open_cnt = len(TASK_OPEN_RE.findall(text))
    done_cnt = len(TASK_DONE_RE.findall(text))
    rel = str(path.relative_to(root)) if path.is_relative_to(root) else str(path)
    return {
        "path": str(path),
        "rel": rel,
        "badge": badge,
        "title": title or path.name,
        "openCount": open_cnt,
        "doneCount": done_cnt,
        "mtime": int(st.st_mtime),
    }


def _scan_agent_ops(root: Path) -> list[dict]:
    items = []
    if not root.is_dir():
        return items
    groups = [
        ("Today", sorted((root / "briefs" / "today").glob("*.md"), reverse=True)),
        ("Backlog", sorted((root / "briefs" / "backlog").glob("*.md"), reverse=True)),
        ("Inbox", [root / "brain" / "inbox.md"]),
        ("Brain", [root / "brain" / "me.md", root / "brain" / "voice.md", root / "brain" / "facts.md", root / "brain" / "taste.md", root / "brain" / "decisions.md"]),
        ("Project", sorted((root / "brain" / "projects").glob("*.md"))),
        ("Eval", [root / "evals" / "code-delivery" / "log.md", root / "AGENTS.md"]),
    ]
    seen = set()
    for badge, paths in groups:
        for p in paths:
            if not p.is_file() or p.name.startswith("_") or str(p) in seen:
                continue
            seen.add(str(p))
            meta = _inspect_md(p, root, badge)
            if meta:
                items.append(meta)
    return items


def _scan_second_brain(root: Path) -> list[dict]:
    items = []
    if not root.is_dir():
        return items
    # Strictly avoid scanning 30_Raw/ wholesale per user rules: pick L0 + Projects + Wiki indexes + Inbox notes only.
    groups = [
        ("Core", [root / "00_Context" / "NOW.md", root / "00_Context" / "TODO.md", root / "00_Context" / "INDEX.md", root / "00_Context" / "ME.md", root / "00_Context" / "STYLE.md"]),
        ("Project", sorted((root / "20_Projects").glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)[:12]),
        ("Wiki", sorted((root / "10_Wiki").glob("*/_index.md"))),
        ("Inbox", sorted((root / "30_Raw" / "Inbox").glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)[:8]),
    ]
    seen = set()
    for badge, paths in groups:
        for p in paths:
            if not p.is_file() or p.name.startswith("_") and p.name != "_index.md" or str(p) in seen:
                continue
            seen.add(str(p))
            meta = _inspect_md(p, root, badge)
            if meta:
                items.append(meta)
    return items


def _scan_repo(root: Path) -> list[dict]:
    items = []
    if not root.is_dir():
        return items
    priority_names = ("PLAN.md", "TODO.md", "AGENTS.md", "CLAUDE.md", "AGENT_HANDOFF.md", "README.md")
    seen = set()
    for name in priority_names:
        p = root / name
        if p.is_file():
            seen.add(str(p))
            meta = _inspect_md(p, root, "Root")
            if meta:
                items.append(meta)

    for sub, badge in (("briefs", "Brief"), (".herdr", "Herdr"), ("docs", "Doc")):
        d = root / sub
        if not d.is_dir():
            continue
        found = sorted(d.rglob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)
        for p in found[:20]:
            if any(part.startswith(".") and part != ".herdr" for part in p.parts) or "node_modules" in p.parts:
                continue
            if str(p) in seen:
                continue
            seen.add(str(p))
            meta = _inspect_md(p, root, badge)
            if meta:
                items.append(meta)
    return items


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "agent-ops"
    root_arg = sys.argv[2] if len(sys.argv) > 2 else ""
    root = Path(os.path.expanduser(root_arg)) if root_arg else Path.home()
    if mode == "agent-ops":
        docs = _scan_agent_ops(root)
    elif mode == "second-brain":
        docs = _scan_second_brain(root)
    else:
        docs = _scan_repo(root)
    print(json.dumps({"root": str(root), "exists": root.is_dir(), "docs": docs}, ensure_ascii=False))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Extract short session topic titles from local Claude Code & Codex session logs by cwd."""
from __future__ import annotations

import glob
import json
import os
import re
import sys
from pathlib import Path

NOISE_RE = re.compile(r"^(?:<|\[system|\[orca|this session is being continued)", re.I)


def _clean_topic(text: str, limit: int = 34) -> str:
    if not text:
        return ""
    text = re.sub(r"<[^>]+>.*?</[^>]+>", " ", text, flags=re.S)
    text = re.sub(r"\s+", " ", text).strip()
    if not text or NOISE_RE.match(text):
        return ""
    if len(text) > limit:
        return text[: limit - 1].rstrip() + "…"
    return text


def _claude_topic(cwd: str) -> str:
    enc = cwd.replace("/", "-").replace("_", "-")
    candidates = [Path.home() / ".claude" / "projects" / enc]
    alt = Path.home() / ".claude" / "projects" / cwd.replace("/", "-")
    if alt != candidates[0]:
        candidates.append(alt)
    files = []
    for d in candidates:
        if d.is_dir():
            files.extend(d.glob("*.jsonl"))
    if not files:
        return ""
    newest = max(files, key=lambda p: p.stat().st_mtime)
    try:
        with newest.open("r", encoding="utf-8", errors="ignore") as f:
            for idx, line in enumerate(f):
                if idx > 80:
                    break
                if '"user"' not in line:
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                if obj.get("type") != "user" or obj.get("isMeta"):
                    continue
                content = (obj.get("message") or {}).get("content")
                if isinstance(content, str):
                    topic = _clean_topic(content)
                elif isinstance(content, list):
                    parts = [c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text"]
                    topic = _clean_topic(" ".join(parts))
                else:
                    topic = ""
                if topic:
                    return topic
    except Exception:
        pass
    return ""


def _codex_topic(cwd: str) -> str:
    sessions_dir = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
    if not sessions_dir.is_dir():
        return ""
    files = sorted(glob.glob(str(sessions_dir / "**" / "*.jsonl"), recursive=True), key=lambda p: os.path.getmtime(p), reverse=True)
    for fp in files[:18]:
        try:
            matched_cwd = False
            with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                for idx, line in enumerate(f):
                    if idx > 60:
                        break
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    t = obj.get("type")
                    pl = obj.get("payload") or {}
                    if t in ("session_meta", "turn_context") and pl.get("cwd"):
                        if pl["cwd"] != cwd:
                            break
                        matched_cwd = True
                    if matched_cwd and t == "event_msg" and pl.get("type") == "user_message":
                        topic = _clean_topic(str(pl.get("message") or ""))
                        if topic:
                            return topic
                    if matched_cwd and t == "response_item" and pl.get("role") == "user":
                        content = pl.get("content")
                        if isinstance(content, list):
                            txt = " ".join(c.get("text", "") for c in content if isinstance(c, dict))
                            topic = _clean_topic(txt)
                            if topic:
                                return topic
        except Exception:
            continue
    return ""


def main():
    raw = sys.argv[1] if len(sys.argv) > 1 else "[]"
    try:
        items = json.loads(raw)
    except Exception:
        print("{}")
        return
    out = {}
    for item in items:
        key = item.get("id")
        tool = (item.get("tool") or "").lower()
        cwd = item.get("cwd") or ""
        if not key or not cwd:
            continue
        topic = ""
        if "claude" in tool:
            topic = _claude_topic(cwd)
        elif "codex" in tool:
            topic = _codex_topic(cwd)
        if topic:
            out[key] = topic
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()

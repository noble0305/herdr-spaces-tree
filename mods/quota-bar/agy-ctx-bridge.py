#!/usr/bin/env python3
"""Official Antigravity CLI statusLine bridge for Herdr quota-bar.

Reads the documented statusLine JSON payload from stdin, extracts context_window
and model metadata, and writes it atomically to /tmp/herdr-agy-ctx/<HC_TERMINAL_ID>.json.
Produces no stdout so Antigravity's built-in statusline stays untouched.
"""

import json
import os
import re
import sys
import time

OUT_DIR = "/tmp/herdr-agy-ctx"


def main() -> None:
    term_id = os.environ.get("HC_TERMINAL_ID", "").strip()
    if not term_id or not re.match(r"^[A-Za-z0-9._-]+$", term_id):
        return
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            return
        data = json.loads(raw)
    except Exception:
        return

    cw = data.get("context_window")
    if not isinstance(cw, dict):
        return

    size = int(cw.get("context_window_size") or 0)
    used_pct = cw.get("used_percentage")
    rem_pct = cw.get("remaining_percentage")
    if used_pct is None and rem_pct is not None:
        used_pct = 100.0 - float(rem_pct)
    if used_pct is None and size <= 0:
        return

    cur = cw.get("current_usage") if isinstance(cw.get("current_usage"), dict) else {}
    used_tokens = int(
        (cur.get("input_tokens") or 0)
        + (cur.get("cache_read_input_tokens") or 0)
        + (cur.get("cache_creation_input_tokens") or 0)
    )
    if used_tokens <= 0 and size > 0 and used_pct is not None:
        used_tokens = int(round(size * float(used_pct) / 100.0))
    if used_pct is None and size > 0:
        used_pct = round(used_tokens * 100.0 / size, 2)

    model_obj = data.get("model") if isinstance(data.get("model"), dict) else {}
    payload = {
        "terminal": term_id,
        "model": str(model_obj.get("display_name") or model_obj.get("id") or ""),
        "size": size,
        "usedTokens": used_tokens,
        "usedPct": round(max(0.0, min(100.0, float(used_pct or 0.0))), 1),
        "updatedAt": int(time.time() * 1000),
    }

    try:
        os.makedirs(OUT_DIR, exist_ok=True)
        target = os.path.join(OUT_DIR, f"{term_id}.json")
        tmp = f"{target}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp, target)
    except Exception:
        pass


if __name__ == "__main__":
    main()

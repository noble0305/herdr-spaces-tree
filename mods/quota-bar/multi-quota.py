#!/usr/bin/env python3
"""Fetch quota & local usage for Antigravity (`agy`), Codex, and Claude Code."""
from __future__ import annotations

import concurrent.futures
import glob
import json
import os
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path


def _parse_epoch_ms(val) -> int:
    if val is None:
        return 0
    if isinstance(val, (int, float)):
        num = float(val)
        if num <= 0:
            return 0
        return int(num * 1000) if num < 1e12 else int(num)
    if isinstance(val, str) and val:
        try:
            s = val.replace("Z", "+00:00")
            return int(datetime.fromisoformat(s).timestamp() * 1000)
        except Exception:
            return 0
    return 0


def _bucket(bid: str, window: str, label: str, short_label: str, rem_frac: float, reset_ms: int, win_ms: int) -> dict:
    rem_frac = max(0.0, min(1.0, float(rem_frac)))
    return {
        "id": bid,
        "window": window,
        "label": label,
        "shortLabel": short_label,
        "pct": max(0, min(100, round(rem_frac * 100))),
        "fraction": rem_frac,
        "resetAt": reset_ms,
        "winMs": win_ms,
    }


def _short_agy_group(name: str) -> str:
    low = name.lower()
    if "gemini" in low:
        return "Gemini"
    if "claude" in low:
        return "Claude·GPT"
    return name.replace("models", "").replace("Models", "").strip() or "Models"


def _find_bin(name: str) -> str | None:
    hit = shutil.which(name)
    if hit:
        return hit
    home = Path.home()
    candidates = [
        home / ".local" / "bin" / name,
        Path("/opt/homebrew/bin") / name,
        Path("/usr/local/bin") / name,
        home / ".volta" / "bin" / name,
        home / ".npm-global" / "bin" / name,
        home / ".bun" / "bin" / name,
        home / ".pnpm-global" / name,
    ]
    nvm_bins = sorted(glob.glob(str(home / ".nvm" / "versions" / "node" / "*" / "bin" / name)), reverse=True)
    for p in [*nvm_bins, *(str(c) for c in candidates)]:
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def fetch_agy() -> dict:
    bin_path = _find_bin("agy")
    if not bin_path:
        return {"id": "agy", "name": "Antigravity", "available": False, "error": "agy not installed", "groups": []}
    try:
        r = subprocess.run([bin_path, "usage", "--json"], capture_output=True, text=True, timeout=12)
        if r.returncode != 0:
            err = (r.stderr or r.stdout or f"exit {r.returncode}").strip()[:140]
            return {"id": "agy", "name": "Antigravity", "available": True, "error": err, "groups": []}
        data = json.loads(r.stdout)
        raw_groups = data.get("command", {}).get("data", {}).get("groups", [])
        groups = []
        for g in raw_groups:
            raw_b = g.get("buckets") or []
            ordered = sorted(raw_b, key=lambda b: 0 if b.get("window") == "5h" else 1)
            buckets = []
            for b in ordered:
                w = "5h" if b.get("window") == "5h" else "weekly"
                buckets.append(
                    _bucket(
                        str(b.get("id") or w),
                        w,
                        "5-Hour Limit" if w == "5h" else "Weekly Limit",
                        "5h" if w == "5h" else "W",
                        float(b.get("remaining_fraction") or 0),
                        _parse_epoch_ms(b.get("reset_time")),
                        5 * 3600000 if w == "5h" else 7 * 86400000,
                    )
                )
            desc = (g.get("description") or "").replace("Models within this group:", "").strip()
            groups.append({
                "name": g.get("name") or "Models",
                "shortName": _short_agy_group(g.get("name") or "Models"),
                "models": desc,
                "buckets": buckets,
            })
        return {"id": "agy", "name": "Antigravity", "available": True, "error": None, "groups": groups}
    except Exception as e:
        return {"id": "agy", "name": "Antigravity", "available": True, "error": str(e)[:120], "groups": []}


def _codex_slot_buckets(rate_obj: dict) -> list[dict]:
    buckets = []
    for slot in ("primary", "secondary"):
        w = rate_obj.get(slot)
        if not isinstance(w, dict) or w.get("usedPercent") is None and w.get("used_percent") is None:
            continue
        used = float(w.get("usedPercent") if w.get("usedPercent") is not None else w.get("used_percent"))
        mins = int(w.get("windowDurationMins") or w.get("window_minutes") or 0)
        resets_at = _parse_epoch_ms(w.get("resetsAt") if w.get("resetsAt") is not None else w.get("resets_at"))
        if mins == 300:
            win, short_l, long_l = "5h", "5h", "5-Hour Limit"
        elif mins == 10080:
            win, short_l, long_l = "weekly", "W", "Weekly Limit"
        elif mins == 43200:
            win, short_l, long_l = "monthly", "30d", "Monthly Limit"
        elif mins > 0:
            hrs = max(1, round(mins / 60))
            win, short_l, long_l = f"{hrs}h", f"{hrs}h", f"{hrs}-Hour Limit"
        else:
            win, short_l, long_l = slot, slot, slot.capitalize()
        buckets.append(_bucket(f"codex-{slot}", win, long_l, short_l, max(0.0, 1.0 - used / 100.0), resets_at, (mins or 300) * 60000))
    return buckets


def _codex_today_tokens() -> dict:
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    sessions_dir = home / "sessions"
    if not sessions_dir.is_dir():
        return {"todayTokens": 0, "sessionsToday": 0}
    today_prefix = datetime.now().strftime("%Y/%m/%d")
    today_dir = sessions_dir / today_prefix
    if not today_dir.is_dir():
        return {"todayTokens": 0, "sessionsToday": 0}
    files = list(today_dir.glob("*.jsonl"))
    total = 0
    for fp in files[:25]:
        try:
            last_total = 0
            with fp.open("r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if '"total_tokens"' in line or '"token_count"' in line:
                        try:
                            obj = json.loads(line)
                            info = obj.get("payload", {}).get("info", {})
                            tu = info.get("total_token_usage") or {}
                            if isinstance(tu.get("total_tokens"), int):
                                last_total = max(last_total, tu["total_tokens"])
                        except Exception:
                            pass
            total += last_total
        except Exception:
            pass
    return {"todayTokens": total, "sessionsToday": len(files)}


def fetch_codex() -> dict:
    bin_path = _find_bin("codex")
    usage = _codex_today_tokens()
    if not bin_path:
        return {"id": "codex", "name": "Codex", "available": False, "error": "codex not installed", "buckets": [], "plan": None, **usage}

    # Try live app-server RPC first
    proc = None
    try:
        sub_env = os.environ.copy()
        sub_env["PATH"] = f"{os.path.dirname(bin_path)}:/opt/homebrew/bin:/usr/local/bin:{sub_env.get('PATH', '')}"
        proc = subprocess.Popen(
            [bin_path, "app-server"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            env=sub_env,
        )
        assert proc.stdin and proc.stdout
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"clientInfo": {"name": "herdr-quota-bar", "version": "1.0"}}}) + "\n")
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "initialized"}) + "\n")
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": {}}) + "\n")
        proc.stdin.flush()

        deadline = time.time() + 6.0
        reply = None
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("id") == 2:
                reply = msg
                break
        if reply and "result" in reply:
            res = reply["result"]
            by_id = res.get("rateLimitsByLimitId") or {}
            rate = by_id.get("codex") or res.get("rateLimits") or (next(iter(by_id.values()), {}) if by_id else {})
            buckets = _codex_slot_buckets(rate)
            plan = rate.get("planType") or res.get("rateLimits", {}).get("planType")
            return {
                "id": "codex",
                "name": "Codex",
                "available": True,
                "source": "codex app-server",
                "plan": plan,
                "buckets": buckets,
                "error": None if buckets else "No active rate limits",
                **usage,
            }
    except Exception as e:
        err_rpc = str(e)[:100]
    else:
        err_rpc = "Codex app-server timed out"
    finally:
        if proc:
            try:
                proc.terminate()
                proc.wait(timeout=1)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    # Fallback: read newest rate_limits snapshot from ~/.codex/sessions
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    sessions_dir = home / "sessions"
    if sessions_dir.is_dir():
        jsonl_files = sorted(glob.glob(str(sessions_dir / "**" / "*.jsonl"), recursive=True), key=lambda p: os.path.getmtime(p), reverse=True)
        for fp in jsonl_files[:20]:
            try:
                with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                    for line in reversed(f.readlines()):
                        if '"rate_limits"' in line:
                            obj = json.loads(line)
                            rl = obj.get("payload", {}).get("rate_limits")
                            if isinstance(rl, dict):
                                buckets = _codex_slot_buckets(rl)
                                if buckets:
                                    return {
                                        "id": "codex",
                                        "name": "Codex",
                                        "available": True,
                                        "source": "session log",
                                        "plan": rl.get("plan_type"),
                                        "buckets": buckets,
                                        "error": None,
                                        **usage,
                                    }
            except Exception:
                continue

    return {"id": "codex", "name": "Codex", "available": True, "source": "codex", "plan": None, "buckets": [], "error": err_rpc, **usage}


def _claude_local_tokens() -> dict:
    projects_dir = Path.home() / ".claude" / "projects"
    settings_path = Path.home() / ".claude" / "settings.json"
    custom_endpoint = None
    try:
        if settings_path.is_file():
            cfg = json.loads(settings_path.read_text(encoding="utf-8"))
            env = cfg.get("env") if isinstance(cfg.get("env"), dict) else {}
            base = env.get("ANTHROPIC_BASE_URL")
            if base:
                custom_endpoint = base.replace("https://", "").replace("http://", "").split("/")[0]
    except Exception:
        pass

    today_start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    week_start = time.time() - 7 * 86400
    today_tok = 0
    week_tok = 0
    today_calls = 0

    if projects_dir.is_dir():
        for fp_str in glob.glob(str(projects_dir / "*" / "*.jsonl")):
            try:
                mtime = os.path.getmtime(fp_str)
                if mtime < week_start:
                    continue
                is_today_file = mtime >= today_start
                with open(fp_str, "r", encoding="utf-8", errors="ignore") as f:
                    for line in f:
                        if '"usage"' not in line or '"assistant"' not in line:
                            continue
                        try:
                            obj = json.loads(line)
                        except Exception:
                            continue
                        if obj.get("type") != "assistant":
                            continue
                        ts = _parse_epoch_ms(obj.get("timestamp")) / 1000.0
                        msg = obj.get("message") or {}
                        u = msg.get("usage")
                        if not isinstance(u, dict):
                            continue
                        tok = int(u.get("input_tokens") or 0) + int(u.get("output_tokens") or 0) + int(u.get("cache_read_input_tokens") or 0) + int(u.get("cache_creation_input_tokens") or 0)
                        if ts >= week_start or (ts == 0 and mtime >= week_start):
                            week_tok += tok
                        if ts >= today_start or (ts == 0 and is_today_file):
                            today_tok += tok
                            today_calls += 1
            except Exception:
                continue

    return {
        "customEndpoint": custom_endpoint,
        "todayTokens": today_tok,
        "weekTokens": week_tok,
        "todayCalls": today_calls,
    }


def _claude_scope_windows(rl: dict) -> list[dict]:
    out = []
    if isinstance(rl.get("limits"), list):
        for l in rl["limits"]:
            if not isinstance(l, dict) or l.get("percent") is None:
                continue
            kind = str(l.get("kind") or "limit")
            pct_used = float(l["percent"])
            resets = _parse_epoch_ms(l.get("resets_at"))
            if kind == "session":
                out.append(_bucket("claude-5h", "5h", "5-Hour Limit", "5h", 1.0 - pct_used / 100.0, resets, 5 * 3600000))
            elif kind == "weekly_all":
                out.append(_bucket("claude-wk", "weekly", "Weekly Limit", "W", 1.0 - pct_used / 100.0, resets, 7 * 86400000))
            else:
                scope = l.get("scope") or {}
                name = scope.get("model", {}).get("display_name") or scope.get("surface") or kind
                out.append(_bucket(f"claude-{name}", "weekly", f"Weekly · {name}", str(name)[:8], 1.0 - pct_used / 100.0, resets, 7 * 86400000))
        return out

    if isinstance(rl.get("five_hour"), dict) and rl["five_hour"].get("utilization") is not None:
        out.append(_bucket("claude-5h", "5h", "5-Hour Limit", "5h", 1.0 - float(rl["five_hour"]["utilization"]) / 100.0, _parse_epoch_ms(rl["five_hour"].get("resets_at")), 5 * 3600000))
    if isinstance(rl.get("seven_day"), dict) and rl["seven_day"].get("utilization") is not None:
        out.append(_bucket("claude-wk", "weekly", "Weekly Limit", "W", 1.0 - float(rl["seven_day"]["utilization"]) / 100.0, _parse_epoch_ms(rl["seven_day"].get("resets_at")), 7 * 86400000))
    return out


def fetch_claude() -> dict:
    local = _claude_local_tokens()
    bin_path = _find_bin("claude")
    if not bin_path:
        if local.get("todayTokens", 0) > 0 or local.get("weekTokens", 0) > 0 or local.get("customEndpoint"):
            return {"id": "claude", "name": "Claude", "available": True, "buckets": [], "plan": local.get("customEndpoint") or "Local", "mode": "api", "error": None, **local}
        return {"id": "claude", "name": "Claude", "available": False, "buckets": [], "plan": None, "mode": "missing", "error": "claude not installed", **local}

    # If custom ANTHROPIC_BASE_URL is configured, skip slow/non-subscription CLI control call unless auth endpoint is official
    if local.get("customEndpoint") and "anthropic.com" not in local["customEndpoint"]:
        return {
            "id": "claude",
            "name": "Claude",
            "available": True,
            "mode": "api",
            "plan": local["customEndpoint"],
            "buckets": [],
            "error": None,
            **local,
        }

    req = '{"type":"control_request","request_id":"herdr-quota","request":{"subtype":"get_usage","skip_behaviors":true}}\n'
    try:
        sub_env = os.environ.copy()
        sub_env["PATH"] = f"{os.path.dirname(bin_path)}:/opt/homebrew/bin:/usr/local/bin:{sub_env.get('PATH', '')}"
        r = subprocess.run(
            [bin_path, "-p", "--safe-mode", "--no-session-persistence", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
            input=req,
            capture_output=True,
            text=True,
            timeout=10,
            env=sub_env,
        )
        for line in r.stdout.splitlines():
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("type") == "control_response":
                res = msg.get("response") or {}
                if res.get("subtype") != "success":
                    return {"id": "claude", "name": "Claude", "available": True, "mode": "api", "plan": None, "buckets": [], "error": str(res.get("error") or "unavailable")[:100], **local}
                body = res.get("response") or {}
                rl = body.get("rate_limits") or {}
                windows = _claude_scope_windows(rl)
                sub = body.get("subscription_type")
                return {
                    "id": "claude",
                    "name": "Claude",
                    "available": True,
                    "mode": "subscription" if windows else "api",
                    "plan": sub or ("API" if not windows else "Pro/Max"),
                    "buckets": windows,
                    "error": None,
                    **local,
                }
    except Exception as e:
        return {"id": "claude", "name": "Claude", "available": True, "mode": "api", "plan": None, "buckets": [], "error": str(e)[:100], **local}

    return {"id": "claude", "name": "Claude", "available": True, "mode": "api", "plan": None, "buckets": [], "error": None, **local}


def main():
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        f_agy = pool.submit(fetch_agy)
        f_codex = pool.submit(fetch_codex)
        f_claude = pool.submit(fetch_claude)
        payload = {
            "fetchedAt": int(time.time() * 1000),
            "agy": f_agy.result(),
            "codex": f_codex.result(),
            "claude": f_claude.result(),
        }
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()

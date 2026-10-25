"""Sums assistant token usage per local day and model from Claude Code transcripts.

usage: scan.py <projects dir> <since YYYY-MM-DD>
prints {"days": {date: {model: tokens}}, "sessions": {date: n}} as JSON
counts every assistant record, as the CLI's own /stats does
"""
import json, os, sys
from datetime import datetime, timezone

root, since = sys.argv[1], sys.argv[2]
floor = datetime.strptime(since, "%Y-%m-%d").timestamp() - 86400
days, sessions, hours = {}, {}, {}

for folder, _, names in os.walk(root):
    for name in names:
        if not name.endswith(".jsonl"):
            continue
        path = os.path.join(folder, name)
        try:
            if os.path.getmtime(path) < floor:
                continue
            first = None
            with open(path, "r", errors="replace") as fh:
                for line in fh:
                    if '"usage"' not in line and first is not None:
                        continue
                    try:
                        d = json.loads(line)
                    except ValueError:
                        continue
                    ts = d.get("timestamp")
                    if not ts:
                        continue
                    when = datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone()
                    day = when.strftime("%Y-%m-%d")
                    if first is None:
                        first = day
                    if d.get("type") != "assistant":
                        continue
                    msg = d.get("message") or {}
                    use = msg.get("usage")
                    model = msg.get("model")
                    if not use or not model or model.startswith("<"):
                        continue
                    total = sum(use.get(k) or 0 for k in (
                        "input_tokens", "output_tokens",
                        "cache_read_input_tokens", "cache_creation_input_tokens"))
                    if day >= since:
                        bucket = days.setdefault(day, {})
                        bucket[model] = bucket.get(model, 0) + total
            if first and first >= since:
                sessions[first] = sessions.get(first, 0) + 1
        except OSError:
            continue

print(json.dumps({"days": days, "sessions": sessions}))

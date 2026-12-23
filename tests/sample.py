"""Writes made-up session logs, for screenshots and for trying the dashboard without your own history.

  python3 tests/sample.py FOLDER
  USAGE_STATS_LOGS=FOLDER/logs USAGE_STATS_HOME=FOLDER/db python3 engine/usage.py open
"""
import json
import os
import random
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "engine"))
import store

WORK = {
    "recipe-box": ["Import recipes from a photo", "Fix the shopping list sync", "Add metric and US units", "Rewrite the search index", "Plan the offline mode"],
    "trail-maps": ["Draw elevation profiles", "Cache map tiles on the phone", "Speed up route planning", "Fix GPS drift near cliffs"],
    "invoice-desk": ["Recurring invoices", "Move the PDF export to a queue", "Late payment reminders", "Audit the tax rounding"],
    "band-site": ["Tour dates page", "Shrink the photo gallery", "Newsletter signup form"],
    "home-lab": ["Back up the media server", "Rotate the certificates"],
}
WEIGHT = [8, 5, 4, 2, 1]
MODELS = [("claude-opus-5-6", 5), ("claude-sonnet-5-6", 3), ("claude-haiku-5-5", 1)]


def stamp(ts):
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(ts))


def main(folder):
    dice, now, count = random.Random(7), int(time.time()), 0
    os.makedirs(os.path.join(folder, "logs"), exist_ok=True)
    for back in range(130, -1, -1):
        midnight = time.mktime(time.localtime(now - back * 86400)[:3] + (0, 0, 0, 0, 0, -1))
        weekend = time.localtime(midnight).tm_wday > 4
        sessions = dice.choice([0, 0, 1, 2] if weekend else [1, 2, 3, 4, 5]) if back else 5
        for n in range(sessions):
            project = dice.choices(list(WORK), WEIGHT)[0]
            start = now - 3600 * (4.2 - n * 0.6) if back == 0 else midnight + 3600 * dice.triangular(8, 23, 15)
            count += 1
            session(folder, dice, f"00000000-0000-4000-8000-{count:012d}", project, start, now)
    db_limits(now)


def session(folder, dice, sid, project, ts, now):
    base = {"sessionId": sid, "cwd": "/Users/sam/code/" + project, "gitBranch": "main"}
    rows = [{"type": "ai-title", "aiTitle": dice.choice(WORK[project]), "sessionId": sid}]
    model, context = dice.choices(*zip(*MODELS))[0], 25000
    for n in range(dice.randint(6, 60)):
        if ts > now:
            break
        if n % 7 == 0:
            rows.append(dict(base, type="user", uuid=f"{sid}-{n}", timestamp=stamp(ts), promptSource="typed",
                             message={"role": "user", "content": "Made-up prompt"}))
        fresh, out = dice.randint(500, 9000), dice.randint(200, 4000)
        rows.append(dict(base, type="assistant", timestamp=stamp(ts), isSidechain=n % 9 == 8, message={
            "id": f"msg_{sid}_{n}", "model": model, "content": [], "usage": {
                "input_tokens": dice.randint(2, 60), "output_tokens": out, "cache_read_input_tokens": context,
                "cache_creation_input_tokens": fresh, "cache_creation": {"ephemeral_1h_input_tokens": fresh}}}))
        context = min(context + fresh, 400000)
        ts += dice.randint(20, 400)
    path = os.path.join(folder, "logs", project)
    os.makedirs(path, exist_ok=True)
    with open(os.path.join(path, sid + ".jsonl"), "w") as fh:
        fh.writelines(json.dumps(r, separators=(",", ":")) + "\n" for r in rows)


def db_limits(now):
    """Two readings per limit, as the side pane would have saved them."""
    soon, later = now + 3000, now + 3 * 86400
    for ago, short, week in ((5400, 31, 52), (0, 62, 58)):
        store.save_limits(store.connect(), [
            {"kind": "five_hour", "percentUsed": short, "resetsAt": stamp(soon)},
            {"kind": "seven_day", "percentUsed": week, "resetsAt": stamp(later)}], now - ago)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    os.environ["USAGE_STATS_HOME"] = os.path.join(sys.argv[1], "db")
    main(sys.argv[1])

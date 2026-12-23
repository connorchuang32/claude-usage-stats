"""Turns the usage database into the numbers the dashboard shows."""
import os
import re
import time
from collections import defaultdict
from datetime import datetime

import pricing
import store

WINDOW = {"five_hour": 5 * 3600}
# A project whose sessions are almost all single prompts, in bulk, is a script calling Claude.
SCRIPTED_MIN, SCRIPTED_SHARE = 100, 0.95
# Unlogged calls normally add about 2%. Past half, the ledger began as a copy of a parent session's
# total rather than this session's own spending, so it says nothing about unlogged calls.
MOST_BACKGROUND = 0.5


def label(project):
    return os.path.basename(project) if project.startswith("/") else project


def merge_moved(paths):
    """A folder that has moved keeps its history: missing paths join a live one of the same name."""
    def gone(p):
        return p.startswith("/Volumes/") or not os.path.isdir(p)
    named, out = defaultdict(list), {}
    for p in paths:
        named[re.sub(r"[-_ ]", "", label(p).lower())].append(p)
    for same in named.values():
        live = [p for p in same if p.startswith("/") and not gone(p)]
        for p in same:
            out[p] = live[0] if len(live) == 1 and p.startswith("/") and gone(p) else p
    return out


def pace(limit, now):
    """Where a limit lands at its reset if use continues at the window's average rate."""
    length = WINDOW.get(limit["kind"], 7 * 86400)
    start = limit["resets_at"] - length
    out = dict(limit, starts_at=start, expired=limit["resets_at"] <= now)
    gone = (limit["ts"] - start) / length
    if gone >= 0.1 and not out["expired"]:  # too early to say anything before a tenth has passed
        out["projected"] = round(limit["percent"] / gone)
        if out["projected"] > 100 > limit["percent"]:
            out["full_at"] = int(start + (limit["ts"] - start) * 100 / limit["percent"])
    return out


def background_shares(db):
    """Claude Code's ledger includes calls it never logs as replies (safety checks, titles, summaries).
    Returns what those add to each session, as a share of the cost of its logged replies."""
    logged = dict(db.execute("select session, sum(cost) from buckets group by 1"))
    copied = dict(db.execute("select c.session, sum(m.cost) from copies c join messages m on m.id = c.id group by 1"))
    out = {}
    for sid, spent in db.execute("select session, sum(cost) from ledger group by 1"):
        own = logged.get(sid) or 0
        missing = spent - own - (copied.get(sid) or 0)
        if own > 0 and 0 < missing <= own * MOST_BACKGROUND:
            out[sid] = missing / own
    return out


class Data:
    """Quarter-hour rows with moved folders joined, background calls added and scripts set apart."""

    def __init__(self, db):
        shares = background_shares(db)
        self.sessions = {r[0]: dict(zip(("id", "cwd", "project", "branch", "title", "first", "last"), r)) for r in
                         db.execute("select id, cwd, project, branch, title, first_ts, last_ts from sessions")}
        moved = merge_moved({s["project"] or "Unknown" for s in self.sessions.values()} | {"Unknown"})
        for s in self.sessions.values():
            s["project"] = moved[s["project"] or "Unknown"]
        self.prompts = db.execute("select session, ts from prompts").fetchall()
        self.bots = self.scripted()
        self.rows = []
        for ts, sid, model, agent, replies, inp, out, read, w5, w1, cost in \
                db.execute("select * from buckets order by bucket"):
            extra = (cost or 0) * shares.get(sid, 0)
            project = self.sessions[sid]["project"] if sid in self.sessions else "Unknown"
            self.rows.append((ts, sid, project, model, agent, replies, inp, out, read, w5, w1, (cost or 0) + extra, extra))

    def scripted(self):
        count, seen = defaultdict(int), defaultdict(lambda: [0, 0])
        for sid, _ in self.prompts:
            count[sid] += 1
        for sid, n in count.items():
            if sid in self.sessions:
                tally = seen[self.sessions[sid]["project"]]
                tally[0] += 1
                tally[1] += n == 1
        return {p for p, (n, single) in seen.items() if n >= SCRIPTED_MIN and single / n >= SCRIPTED_SHARE}


def readings(db, now):
    """The latest window of each limit, with every reading taken inside it."""
    out = []
    for kind, ts, percent, resets in db.execute("""select l.* from limits l join
            (select kind, max(ts) ts from limits group by 1) m on m.kind = l.kind and m.ts = l.ts"""):
        if now - resets > 7 * 86400:
            continue  # a limit that has not been reported for a week no longer applies
        taken = db.execute("select ts, percent from limits where kind=? and abs(resets_at - ?) < 600 order by ts",
                           (kind, resets)).fetchall()
        out.append(pace({"kind": kind, "ts": ts, "percent": percent, "resets_at": resets, "readings": taken}, now))
    order = {"five_hour": 0, "seven_day": 1}
    return sorted(out, key=lambda w: (order.get(w["kind"], 2), w["kind"]))


def explain(window, rows):
    """Spreads a limit's measured climb over the work done between readings, in proportion to its cost.

    Claude reports only the total, so a project's share is an estimate. A climb with no work here to
    explain it happened elsewhere: another computer, or Claude outside Claude Code.
    """
    size, start = store.BUCKET, window["starts_at"] // store.BUCKET
    family = window["kind"].partition(":")[2]
    work = defaultdict(list)
    for r in rows:
        if window["starts_at"] <= r[0] + size and r[0] <= window["ts"] and family in r[3]:
            work[max(start, r[0] // size)].append(r)
    points, top = {}, 0
    for ts, percent in window["readings"]:
        top = max(top, percent)
        points[ts // size] = top
    steps, last = [], 0
    for at, percent in sorted(points.items()):
        # Readings are whole points, so a step waits for a few of them before it is split up.
        if percent - last >= 3 or at == max(points):
            steps.append((at, percent - last))
            last = percent
    out, since = [], start
    for at, gain in steps:
        here = [r for b in range(since, at + 1) for r in work.get(b, ())]
        spent = sum(r[11] for r in here)
        if spent:
            out += [(r[0], r[2], r[1], gain * r[11] / spent) for r in here]
        elif gain:
            out.append((at * size, None, None, gain))
        since = at + 1
    return out


def limits(db, data, now):
    found = []
    for w in readings(db, now):
        curve = defaultdict(float)
        for ts, project, sid, points in explain(w, data.rows):
            curve[ts, project, None if project in data.bots else sid] += points
        w["curve"] = [[ts, p, s, round(v, 4)] for (ts, p, s), v in sorted(curve.items(), key=lambda c: c[0][0])]
        del w["readings"]
        found.append(w)
    return found


def export(db, now=None):
    """Everything the page draws from. It filters and sums in the browser, so controls answer at once."""
    now = int(now or time.time())
    data = Data(db)
    projects, models, sessions, about = {}, {}, {}, []

    def number(table, key):
        return table.setdefault(key, len(table))

    count = defaultdict(int)
    for sid, _ in data.prompts:
        count[sid] += 1
    merged = defaultdict(lambda: [0] * 9)
    for ts, sid, project, model, agent, *sums in data.rows:
        if project in data.bots:
            who = -1
        else:
            who = number(sessions, sid)
            if who == len(about):
                s = data.sessions.get(sid, {})
                about.append({"id": sid, "title": s.get("title"), "project": number(projects, project),
                              "branch": s.get("branch"), "cwd": s.get("cwd"), "first": s.get("first"),
                              "last": s.get("last"), "prompts": count[sid]})
        into = merged[ts // store.BUCKET, who, number(projects, project), number(models, model), agent]
        for i, v in enumerate(sums):
            into[i] += v
    typed, runs = defaultdict(int), defaultdict(int)
    for sid, ts in data.prompts:
        project = data.sessions.get(sid, {}).get("project", "Unknown")
        if project not in data.bots:
            typed[ts // store.BUCKET, number(projects, project)] += 1
    for s in data.sessions.values():
        if s["project"] in data.bots and s["first"]:
            runs[s["first"] // store.BUCKET, number(projects, s["project"])] += 1
    windows = limits(db, data, now)
    for w in windows:
        w["curve"] = [[ts, -1 if p is None else number(projects, p), sessions.get(s, -1), v] for ts, p, s, v in w["curve"]]
    return {
        "now": now, "synced": int(store.meta(db, "synced", 0)), "progress": float(store.meta(db, "progress", 0)),
        "bucket": store.BUCKET, "prices": pricing.TABLE,
        "unpriced": [m for m in models if not pricing.is_priced(m)],
        "projects": [{"name": label(p), "path": p, "scripted": p in data.bots} for p in projects],
        "models": [{"id": m, "rates": pricing.TABLE["models"].get(pricing.model_key(m))} for m in models],
        "sessions": about, "limits": windows,
        "rows": [[*k, *v[:6], round(v[6], 5), round(v[7], 5)] for k, v in sorted(merged.items())],
        "prompts": [[*k, n] for k, n in sorted(typed.items())],
        "runs": [[*k, n] for k, n in sorted(runs.items())],
    }


def summary(db, session=None, now=None):
    """The few numbers the side pane shows."""
    now = int(now or time.time())
    data = Data(db)
    midnight = int(datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    windows = limits(db, data, now)
    for w in windows:
        users = defaultdict(float)
        for _, project, _, points in w.pop("curve"):
            users["Not on this Mac" if project is None else label(project)] += points
        w["users"] = sorted(users.items(), key=lambda u: -u[1])[:4]
    return {
        "now": now, "progress": float(store.meta(db, "progress", 0)), "limits": windows,
        "today": sum(r[11] for r in data.rows if r[0] >= midnight),
        "month": sum(r[11] for r in data.rows if r[0] >= midnight - 29 * 86400),
        "session": sum(r[11] for r in data.rows if r[1] == session),
    }

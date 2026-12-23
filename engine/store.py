"""The local usage database: reads only the log lines written since the last sync.

Claude Code writes one log line per content block, and every line of a reply repeats that
reply's usage. Rows are therefore keyed by message id, so a reply counts once however many
lines, resumed sessions or forks repeat it.
"""
import json
import os
import re
import sqlite3
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from contextlib import contextmanager

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None

import pricing

SCHEMA_VERSION = "2"
SCHEMA = """
create table if not exists meta(key text primary key, value text);
create table if not exists files(path text primary key, inode int, size int, offset int, mtime real);
create table if not exists messages(
  id text primary key, ts int, model text, session text, owner_born real, agent int,
  input int, output int, cache_read int, write_5m int, write_1h int,
  searches int, fast int, us int, cost real);
create index if not exists messages_ts on messages(ts);
create index if not exists messages_session on messages(session);
create table if not exists sessions(
  id text primary key, cwd text, project text, branch text, title text, title_rank int,
  first_ts int, last_ts int);
create table if not exists prompts(id text primary key, session text, ts int);
create index if not exists prompts_session on prompts(session);
create table if not exists tools(id text primary key, session text, ts int, name text);
create index if not exists tools_ts on tools(ts);
create table if not exists ledger(
  session text, model text, total_input int, output int, cost real, primary key(session, model));
-- Replies a forked or resumed session repeats from another one. They are never counted twice, but a
-- fork's ledger includes them, so they are needed to read that ledger correctly.
create table if not exists copies(session text, id text, primary key(session, id)) without rowid;
-- Quarter-hour sums the report reads instead of every reply; only sessions in `dirty` are re-summed.
create table if not exists buckets(
  bucket int, session text, model text, agent int, replies int,
  input int, output int, cache_read int, write_5m int, write_1h int, cost real);
create index if not exists buckets_session on buckets(session);
-- Every plan-limit reading Claude Code has reported; percent is of the window that ends at resets_at.
create table if not exists limits(kind text, ts int, percent real, resets_at int, primary key(kind, ts)) without rowid;
create table if not exists dirty(session text primary key) without rowid;
create trigger if not exists messages_added after insert on messages begin
  insert into dirty select ifnull(new.session, '') where ifnull(new.session, '') not in (select session from dirty);
end;
create trigger if not exists messages_changed after update on messages begin
  insert into dirty select ifnull(new.session, '') where ifnull(new.session, '') not in (select session from dirty);
  insert into dirty select ifnull(old.session, '') where ifnull(old.session, '') not in (select session from dirty);
end;
create trigger if not exists messages_moved after update of session on messages when old.session <> new.session begin
  insert into copies select old.session, old.id
    where not exists (select 1 from copies where session = old.session and id = old.id);
  delete from copies where session = new.session and id = new.id;
end;
"""
BUCKET = 900
TITLE_RANK = {"custom-title": 3, "ai-title": 2, "agent-name": 1}
TITLE_FIELD = {"custom-title": "customTitle", "ai-title": "aiTitle", "agent-name": "agentName"}
POOL_ABOVE = 40_000_000


def home():
    return os.environ.get("USAGE_STATS_HOME") or os.path.expanduser("~/.claude/usage-stats")


def logs_root():
    return os.environ.get("USAGE_STATS_LOGS") or os.path.expanduser("~/.claude/projects")


def connect():
    folder = home()
    os.makedirs(folder, mode=0o700, exist_ok=True)
    path = os.path.join(folder, "usage.db")
    db = sqlite3.connect(path, timeout=30, isolation_level=None)
    os.chmod(path, 0o600)
    db.execute("pragma journal_mode=wal")
    db.execute("pragma synchronous=normal")
    db.executescript(SCHEMA)
    db.execute("insert or ignore into meta values('schema', ?)", (SCHEMA_VERSION,))
    db.create_function("price", 9, pricing.cost, deterministic=True)
    return db


@contextmanager
def only_one():
    """Yields whether this process holds the sync lock. Two syncs at once would be safe, only wasteful."""
    if not fcntl:
        yield True
        return
    with open(os.path.join(home(), "sync.lock"), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True


def meta(db, key, default=None):
    row = db.execute("select value from meta where key=?", (key,)).fetchone()
    return row[0] if row else default


def set_meta(db, key, value):
    db.execute("insert or replace into meta values(?, ?)", (key, str(value)))


def changed(db):
    """The page asks for new numbers only when this has moved."""
    db.execute("insert into meta values('revision', 1) on conflict(key) do update set value = value + 1")


def limit_kind(label):
    """'Weekly · Fable', as the desktop app words it, to 'seven_day:fable'."""
    words = label.lower()
    if words.startswith("5-hour") or words == "five_hour":
        return "five_hour"
    if words in ("weekly", "seven_day") or "all models" in words:
        return "seven_day"
    model = re.fullmatch(r"weekly\W+(.+)", words)
    return "seven_day:" + model[1].strip() if model else None


def save_limits(db, readings, now=None):
    """readings: [{kind or label, percentUsed, resetsAt}], as either Claude Code source gives them."""
    now = int(now or time.time())
    for r in readings:
        kind = limit_kind(r.get("kind") or r.get("label") or "")
        if not kind or not r.get("resetsAt") or r.get("percentUsed") is None:
            continue
        resets = round(epoch(r["resetsAt"]) / 60) * 60  # sources differ by a second or so
        last = db.execute("select percent, resets_at, ts from limits where kind=? order by ts desc limit 1", (kind,)).fetchone()
        db.execute("insert or replace into limits values(?,?,?,?)", (kind, now, r["percentUsed"], resets))
        if not last or last[:2] != (r["percentUsed"], resets) or now - last[2] > 300:
            changed(db)


def epoch(stamp):
    """2026-12-23T21:24:01.123Z to whole seconds, without datetime's per-line cost."""
    from calendar import timegm
    return timegm((int(stamp[0:4]), int(stamp[5:7]), int(stamp[8:10]),
                   int(stamp[11:13]), int(stamp[14:16]), int(stamp[17:19])))


def usage_row(record):
    msg = record.get("message") or {}
    use, model, mid = msg.get("usage"), msg.get("model"), msg.get("id")
    if not use or not mid or not model or model.startswith("<"):
        return None
    parts = [use]
    steps = [s for s in use.get("iterations") or [] if s.get("type") == "message"]
    if steps and not (use.get("output_tokens") or use.get("input_tokens") or use.get("cache_read_input_tokens")):
        parts = steps  # an interrupted reply can leave the totals at zero but keep its steps
    inp = out = read = w5m = w1h = 0
    for p in parts:
        inp += p.get("input_tokens") or 0
        out += p.get("output_tokens") or 0
        read += p.get("cache_read_input_tokens") or 0
        written = p.get("cache_creation_input_tokens") or 0
        split = p.get("cache_creation") or {}
        hour = min(written, split.get("ephemeral_1h_input_tokens") or 0)
        w1h += hour
        w5m += written - hour
    return (mid, epoch(record["timestamp"]), model, record.get("sessionId"),
            1 if record.get("isSidechain") else 0, inp, out, read, w5m, w1h,
            (use.get("server_tool_use") or {}).get("web_search_requests") or 0,
            1 if use.get("speed") == "fast" else 0,
            1 if use.get("inference_geo") == "us" else 0)


def is_typed(record):
    if record.get("isMeta") or record.get("isSidechain") or "toolUseResult" in record:
        return False
    body = (record.get("message") or {}).get("content")
    if isinstance(body, str):
        return not body.startswith("<")
    return any(b.get("type") == "text" and not b.get("text", "").startswith("<")
               for b in body or [] if isinstance(b, dict))


def parse(job):
    """Reads one file from its saved offset. Runs in a worker, so it only returns plain data."""
    path, offset = job
    got = {"path": path, "messages": {}, "tools": {}, "prompts": {}, "ledger": {}, "titles": {},
           "sessions": {}, "offset": offset, "bad": 0}
    try:
        fh = open(path, "rb")
    except OSError:
        return got
    with fh:
        info = os.fstat(fh.fileno())
        got["born"] = getattr(info, "st_birthtime", info.st_mtime)
        fh.seek(offset)
        for line in fh:
            if not line.endswith(b"\n"):
                break  # still being written; the next sync picks it up whole
            got["offset"] += len(line)
            reply = b'"type":"assistant"' in line and b'"usage"' in line
            typed = not reply and b'"type":"user"' in line and b'"toolUseResult"' not in line
            head = line[:80]
            other = not reply and not typed and (b"-title" in head or b'"agent-name"' in head or b'"cost-state"' in head)
            if not (reply or typed or other):
                continue
            try:
                d = json.loads(line)
                kind, sid = d.get("type"), d.get("sessionId")
                if kind == "assistant":
                    row = usage_row(d)
                    if row is None:
                        continue
                    old = got["messages"].get(row[0])
                    if old:
                        row = old[:5] + tuple(max(a, b) for a, b in zip(old[5:], row[5:]))
                    got["messages"][row[0]] = row
                    for block in d["message"].get("content") or []:
                        if isinstance(block, dict) and block.get("type") == "tool_use":
                            got["tools"][block["id"]] = (block["id"], sid, row[1], block["name"])
                elif kind == "user":
                    if not is_typed(d):
                        continue
                    got["prompts"][d["uuid"]] = (d["uuid"], sid, epoch(d["timestamp"]))
                elif kind == "cost-state":
                    got["ledger"][sid] = [
                        (sid, m, u["inputTokens"] + u["cacheReadInputTokens"] + u["cacheCreationInputTokens"],
                         u["outputTokens"], u["costUSD"]) for m, u in d["modelUsage"].items()]
                    continue
                elif kind in TITLE_RANK:
                    rank = TITLE_RANK[kind]
                    if rank >= got["titles"].get(sid, (0,))[0]:
                        got["titles"][sid] = (rank, d.get(TITLE_FIELD[kind]) or "")
                    continue
                else:
                    continue
                ts = epoch(d["timestamp"])
                seen = got["sessions"].get(sid)
                if seen is None:
                    got["sessions"][sid] = [d.get("cwd") or "", d.get("gitBranch") or "", ts, ts]
                else:
                    seen[2], seen[3] = min(seen[2], ts), max(seen[3], ts)
            except (ValueError, KeyError, TypeError, AttributeError):
                got["bad"] += 1
    return got


def project_of(cwd, cache={}):
    """The repository a folder belongs to: worktrees and subfolders count toward the main one."""
    if cwd in cache:
        return cache[cwd]
    path = cwd
    for marker in ("/.claude/worktrees/", "/.worktrees/"):
        if marker in path:
            path = path.split(marker)[0]
    if "/Claude/scratch-workspaces/" in path or "/local-agent-mode-sessions/" in path:
        found = "No folder"
    elif not path:
        found = "Unknown"
    elif path.startswith(("/private/tmp", "/tmp", "/private/var", "/var")):
        found = "Temporary folders"
    else:
        found, probe, top = path, path, os.path.expanduser("~")
        while len(probe) > 1 and probe != top:
            if os.path.isdir(os.path.join(probe, ".git")):
                found = probe
                break
            probe = os.path.dirname(probe)
        if found == top:
            found = "Home folder"
    cache[cwd] = found
    return found


def save(db, batch):
    """One commit for many files. Each file's offset lands with its rows, so a crash loses nothing."""
    db.execute("begin immediate")
    try:
        for got, stat in batch:
            put(db, got, stat)
        db.execute("commit")
    except BaseException:
        db.execute("rollback")
        raise


def put(db, got, stat):
    born = got.get("born", 0)
    db.executemany("""
        insert into messages values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,null)
        on conflict(id) do update set
          session = case when excluded.owner_born < owner_born then excluded.session else session end,
          owner_born = min(owner_born, excluded.owner_born),
          ts = min(ts, excluded.ts), agent = max(agent, excluded.agent),
          input = max(input, excluded.input), output = max(output, excluded.output),
          cache_read = max(cache_read, excluded.cache_read),
          write_5m = max(write_5m, excluded.write_5m), write_1h = max(write_1h, excluded.write_1h),
          searches = max(searches, excluded.searches), cost = null""",
        [r[:4] + (born,) + r[4:] for r in got["messages"].values()])
    db.executemany("insert or ignore into copies select ?, id from messages where id = ? and session <> ?",
                   [(r[3], r[0], r[3]) for r in got["messages"].values() if r[3]])
    db.executemany("insert or ignore into tools values(?,?,?,?)", got["tools"].values())
    db.executemany("insert or ignore into prompts values(?,?,?)", got["prompts"].values())
    for sid, (cwd, branch, first, last) in got["sessions"].items():
        db.execute("""
            insert into sessions(id, cwd, project, branch, first_ts, last_ts, title_rank) values(?,?,?,?,?,?,0)
            on conflict(id) do update set
              cwd = case when excluded.first_ts < ifnull(first_ts, 9e9) then excluded.cwd else cwd end,
              project = case when excluded.first_ts < ifnull(first_ts, 9e9) then excluded.project else project end,
              branch = excluded.branch,
              first_ts = min(ifnull(first_ts, 9e9), excluded.first_ts),
              last_ts = max(ifnull(last_ts, 0), excluded.last_ts)""",
            (sid, cwd, project_of(cwd), branch, first, last))
    for sid, (rank, title) in got["titles"].items():
        db.execute("insert or ignore into sessions(id, title_rank) values(?, 0)", (sid,))
        db.execute("update sessions set title=?, title_rank=? where id=? and title_rank<=?", (title, rank, sid, rank))
    for rows in got["ledger"].values():
        db.executemany("""
            insert into ledger values(?,?,?,?,?) on conflict(session, model) do update set
              total_input=max(total_input, excluded.total_input),
              output=max(output, excluded.output), cost=max(cost, excluded.cost)""", rows)
    db.execute("insert or replace into files values(?,?,?,?,?)",
               (got["path"], stat.st_ino, stat.st_size, got["offset"], stat.st_mtime))


def reprice(db):
    known = db.execute("select value from meta where key='prices'").fetchone()
    if not known or known[0] != pricing.VERSION:
        db.execute("update messages set cost=null")
        db.execute("insert or replace into meta values('prices', ?)", (pricing.VERSION,))
    db.execute("""update messages set cost=price(model, input, output, cache_read, write_5m, write_1h,
                  searches, fast, us) where cost is null""")


def summarize(db):
    db.execute("begin immediate")
    db.execute("delete from buckets where session in (select session from dirty)")
    db.execute("""
        insert into buckets
        select ts / ? * ?, ifnull(session, ''), model, agent, count(*), sum(input), sum(output),
               sum(cache_read), sum(write_5m), sum(write_1h), sum(cost)
        from messages where ifnull(session, '') in (select session from dirty) group by 1, 2, 3, 4""", (BUCKET, BUCKET))
    db.execute("delete from dirty")
    db.execute("commit")


def pending(db):
    known = {r[0]: r[1:] for r in db.execute("select path, inode, size, offset, mtime from files")}
    jobs = []
    for folder, _, names in os.walk(logs_root()):
        for name in names:
            if not name.endswith(".jsonl") or name == "journal.jsonl":
                continue
            path = os.path.join(folder, name)
            try:
                stat = os.stat(path)
            except OSError:
                continue
            old = known.get(path)
            if old and old[0] == stat.st_ino and old[1] == stat.st_size and old[3] == stat.st_mtime:
                continue
            same = old and old[0] == stat.st_ino and stat.st_size >= old[2]
            jobs.append((path, old[2] if same else 0, stat))
    jobs.sort(key=lambda j: -j[2].st_mtime)  # newest first, so recent days are right early on
    return jobs


def sync(db, progress=None, workers=4):
    """Returns what was read. Safe to stop at any point: each file commits with its offset."""
    began = time.time()
    jobs = pending(db)
    todo = sum(j[2].st_size - j[1] for j in jobs)
    done = bad = 0
    stats = {j[0]: j for j in jobs}
    batch, saved, shown = [], time.time(), [time.time()]

    def finish(got):
        nonlocal done, bad, saved
        _, start, stat = stats[got["path"]]
        batch.append((got, stat))
        done += stat.st_size - start
        bad += got["bad"]
        if len(batch) >= 200 or time.time() - saved > 1:
            flush()

    def flush():
        nonlocal saved
        save(db, batch)
        batch.clear()
        if todo > POOL_ABOVE and time.time() - shown[0] > 5:
            reprice(db)
            summarize(db)  # a long first read fills the page in as it goes
            shown[0] = time.time()
        saved = time.time()
        set_meta(db, "progress", round(done / max(1, todo), 3))
        changed(db)
        if progress:
            progress(done, todo)

    if todo > POOL_ABOVE:
        with ProcessPoolExecutor(workers) as pool:
            waiting = [pool.submit(parse, j[:2]) for j in jobs]
            for ready in as_completed(waiting):
                finish(ready.result())
    else:
        for job in jobs:
            finish(parse(job[:2]))
    if batch:
        flush()
    reprice(db)
    summarize(db)
    set_meta(db, "progress", 1)
    set_meta(db, "synced", int(time.time()))
    return {"files": len(jobs), "bytes": todo, "unreadable_lines": bad, "seconds": round(time.time() - began, 2)}

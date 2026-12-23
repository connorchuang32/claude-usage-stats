import http.client, json, os, sys, tempfile, threading, time, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "engine"))
import pricing, report, server, store


def reply(mid, block=None, sid="s1", ts="2026-12-01T10:00:00.000Z", model="claude-opus-5-6", out=100, read=1000, **extra):
    use = {"input_tokens": 10, "output_tokens": out, "cache_read_input_tokens": read,
           "cache_creation_input_tokens": 50, "cache_creation": {"ephemeral_1h_input_tokens": 50}}
    use.update(extra.pop("usage", {}))
    return dict({"type": "assistant", "timestamp": ts, "sessionId": sid, "cwd": "/work/app", "gitBranch": "main",
                 "message": {"id": mid, "model": model, "usage": use, "content": [block] if block else []}}, **extra)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["USAGE_STATS_HOME"] = os.path.join(self.tmp.name, "db")
        os.environ["USAGE_STATS_LOGS"] = os.path.join(self.tmp.name, "logs")
        os.makedirs(os.path.join(self.tmp.name, "logs", "p"))
        self.db = store.connect()

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def write(self, name, rows, mode="a", end="\n"):
        path = os.path.join(self.tmp.name, "logs", "p", name)
        with open(path, mode) as fh:
            fh.write("\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + end)
        return path

    def one(self, sql):
        return self.db.execute(sql).fetchone()


class StoreTest(Base):
    def test_reply_split_over_lines_counts_once(self):
        tool = {"type": "tool_use", "id": "t1", "name": "Bash"}
        self.write("a.jsonl", [reply("m1"), reply("m1", tool), reply("m1")])
        store.sync(self.db)
        self.assertEqual(self.one("select count(*), sum(output), sum(cache_read) from messages"), (1, 100, 1000))
        self.assertEqual(self.one("select count(*) from tools")[0], 1)

    def test_fork_keeps_messages_with_the_original_session(self):
        first = self.write("a.jsonl", [reply("m1", sid="s1")])
        store.sync(self.db)
        self.write("b.jsonl", [reply("m1", sid="s2"), reply("m2", sid="s2")])
        store.sync(self.db)
        self.assertEqual(self.db.execute("select id, session from messages order by id").fetchall(), [("m1", "s1"), ("m2", "s2")])

    def test_fork_ledger_does_not_recount_the_parent(self):
        spent = pricing.cost("claude-opus-5-6", 10, 100, 1000, 0, 50)
        def ledger(sid, cost):
            return {"type": "cost-state", "sessionId": sid, "modelUsage": {"claude-opus-5-6": {
                "inputTokens": 0, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "outputTokens": 0, "costUSD": cost}}}
        self.write("a.jsonl", [reply("m1", sid="s1"), ledger("s1", spent)])
        store.sync(self.db)
        self.write("b.jsonl", [reply("m1", sid="s2"), reply("m2", sid="s2"), ledger("s2", 2.5 * spent)])
        store.sync(self.db)
        rows = report.export(self.db)["rows"]
        self.assertAlmostEqual(sum(r[-2] for r in rows), 2.5 * spent, 4)
        self.assertAlmostEqual(sum(r[-1] for r in rows), 0.5 * spent, 4)

    def test_ledger_inherited_from_a_trimmed_parent_is_ignored(self):
        self.write("a.jsonl", [reply("m1"), {"type": "cost-state", "sessionId": "s1", "modelUsage": {"claude-opus-5-6": {
            "inputTokens": 0, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "outputTokens": 0, "costUSD": 500}}}])
        store.sync(self.db)
        self.assertEqual(sum(r[-1] for r in report.export(self.db)["rows"]), 0)

    def test_sums_follow_new_replies(self):
        self.write("a.jsonl", [reply("m1")])
        store.sync(self.db)
        self.write("a.jsonl", [reply("m1", out=150), reply("m2")])
        store.sync(self.db)
        self.assertEqual(self.one("select sum(replies), sum(output) from buckets"), (2, 250))

    def test_only_new_lines_are_read(self):
        self.write("a.jsonl", [reply("m1")])
        store.sync(self.db)
        self.assertEqual(store.sync(self.db)["files"], 0)
        self.write("a.jsonl", [reply("m2")])
        again = store.sync(self.db)
        self.assertEqual(again["files"], 1)
        self.assertLess(again["bytes"], 700)
        self.assertEqual(self.one("select count(*) from messages")[0], 2)

    def test_half_written_line_waits(self):
        self.write("a.jsonl", [reply("m1")])
        whole = json.dumps(reply("m2"), separators=(",", ":"))
        path = os.path.join(self.tmp.name, "logs", "p", "a.jsonl")
        with open(path, "a") as fh:
            fh.write(whole[:80])
        store.sync(self.db)
        self.assertEqual(self.one("select count(*) from messages")[0], 1)
        with open(path, "a") as fh:
            fh.write(whole[80:] + "\n")
        store.sync(self.db)
        self.assertEqual(self.one("select count(*) from messages")[0], 2)

    def test_rewritten_or_deleted_log_never_double_counts_or_loses_history(self):
        path = self.write("a.jsonl", [reply("m1"), reply("m2")])
        store.sync(self.db)
        self.write("a.jsonl", [reply("m2")], mode="w")
        store.sync(self.db)
        os.remove(path)
        store.sync(self.db)
        self.assertEqual(self.one("select count(*), sum(output) from messages"), (2, 200))

    def test_bad_lines_and_placeholders_are_skipped(self):
        self.write("a.jsonl", [reply("m0", model="<synthetic>"), reply("m1")])
        with open(os.path.join(self.tmp.name, "logs", "p", "a.jsonl"), "a") as fh:
            fh.write('{"type":"assistant","usage" broken\n')
        self.assertEqual(store.sync(self.db)["unreadable_lines"], 1)
        self.assertEqual(self.one("select count(*) from messages")[0], 1)

    def test_interrupted_reply_uses_its_steps(self):
        steps = [{"type": "message", "input_tokens": 2, "output_tokens": 327, "cache_read_input_tokens": 9}]
        self.write("a.jsonl", [reply("m1", usage={"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0,
                                                   "cache_creation_input_tokens": 0, "iterations": steps})])
        store.sync(self.db)
        self.assertEqual(self.one("select input, output, cache_read from messages"), (2, 327, 9))

    def test_prompts_skip_tool_results(self):
        base = {"type": "user", "sessionId": "s1", "timestamp": "2026-12-01T10:00:00Z", "cwd": "/work/app"}
        self.write("a.jsonl", [
            dict(base, uuid="u1", message={"content": "hello"}),
            dict(base, uuid="u2", message={"content": [{"type": "tool_result"}]}),
            dict(base, uuid="u3", toolUseResult={}, message={"content": "x"}),
            dict(base, uuid="u4", isMeta=True, message={"content": "x"})])
        store.sync(self.db)
        self.assertEqual(self.one("select count(*) from prompts")[0], 1)

    def test_custom_title_beats_generated_title(self):
        self.write("a.jsonl", [reply("m1"), {"type": "custom-title", "customTitle": "Mine", "sessionId": "s1"},
                               {"type": "ai-title", "aiTitle": "Theirs", "sessionId": "s1"}])
        store.sync(self.db)
        self.assertEqual(self.one("select title from sessions")[0], "Mine")

    def test_worktrees_roll_up(self):
        self.assertEqual(store.project_of("/x/app/.claude/worktrees/abc"), "/x/app")


class PaceTest(unittest.TestCase):
    def test_projection(self):
        now = 1_800_000_000
        half = {"kind": "five_hour", "ts": now, "percent": 60, "resets_at": now + 9000}
        self.assertEqual(report.pace(half, now)["projected"], 120)
        self.assertEqual(report.pace(half, now)["full_at"], now + 6000)
        early = {"kind": "seven_day", "ts": now, "percent": 3, "resets_at": now + 7 * 86400 - 600}
        self.assertNotIn("projected", report.pace(early, now))


class LimitTest(Base):
    NOW = store.epoch("2026-12-01T12:00:00Z")

    def reading(self, percent, at, label="5-hour limit", resets="2026-12-01T14:00:00.412Z"):
        store.save_limits(self.db, [{"label": label, "percentUsed": percent, "resetsAt": resets}], store.epoch(at))

    def shares(self):
        found = {}
        for project, _, _, points in ((p, s, t, v) for t, p, s, v in report.limits(self.db, report.Data(self.db), self.NOW)[0]["curve"]):
            found[project] = found.get(project, 0) + points
        return found

    def test_both_sources_name_the_same_limits(self):
        self.assertEqual([store.limit_kind(k) for k in ("5-hour limit", "five_hour", "Weekly \u00b7 all models", "seven_day",
                          "Weekly \u00b7 Fable", "spend_limit")],
                         ["five_hour", "five_hour", "seven_day", "seven_day", "seven_day:fable", None])

    def test_climb_is_split_by_cost_between_readings(self):
        self.write("a.jsonl", [reply("m1", ts="2026-12-01T09:20:00Z"),
                               dict(reply("m2", sid="s2", ts="2026-12-01T10:20:00Z"), cwd="/work/other")])
        store.sync(self.db)
        self.reading(10, "2026-12-01T09:40:00Z")
        self.reading(40, "2026-12-01T10:40:00Z")
        self.assertEqual({k: round(v) for k, v in self.shares().items()}, {"/work/app": 10, "/work/other": 30})

    def test_climb_without_work_here_is_from_elsewhere(self):
        self.write("a.jsonl", [reply("m1", ts="2026-12-01T09:20:00Z")])
        store.sync(self.db)
        self.reading(10, "2026-12-01T09:40:00Z")
        self.reading(30, "2026-12-01T11:40:00Z")
        self.assertEqual({k: round(v) for k, v in self.shares().items()}, {"/work/app": 10, None: 20})

    def test_model_limit_counts_only_that_model(self):
        self.write("a.jsonl", [reply("m1", ts="2026-12-01T09:20:00Z"),
                               dict(reply("m2", sid="s2", ts="2026-12-01T09:25:00Z", model="claude-fable-5-2"), cwd="/work/other")])
        store.sync(self.db)
        self.reading(8, "2026-12-01T11:00:00Z", "Weekly \u00b7 Fable", "2026-12-05T14:00:00Z")
        self.assertEqual({k: round(v) for k, v in self.shares().items()}, {"/work/other": 8})

    def test_a_reset_window_is_marked(self):
        self.reading(90, "2026-12-01T09:00:00Z", resets="2026-12-01T11:00:00Z")
        window = report.readings(self.db, self.NOW)[0]
        self.assertTrue(window["expired"])
        self.assertNotIn("projected", window)


class ServerTest(Base):
    def setUp(self):
        super().setUp()
        self.write("a.jsonl", [reply("m1")])
        store.sync(self.db)
        board = self.board = server.Board()
        board.synced = 9e12  # no background reads during the test
        self.web = server.ThreadingHTTPServer(("127.0.0.1", 0), server.handler(board, "x"))
        threading.Thread(target=self.web.serve_forever, args=(0.01,), daemon=True).start()

    def tearDown(self):
        self.web.shutdown()
        self.web.server_close()
        super().tearDown()

    def get(self, path, **headers):
        port = self.web.server_address[1]
        link = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        link.request("GET", path, headers=dict({"Host": f"127.0.0.1:{port}"}, **headers))
        got = link.getresponse()
        body = got.read()
        link.close()
        return got, body

    def test_data_and_unchanged_data(self):
        got, body = self.get("/api/data")
        self.assertEqual(len(json.loads(body)["rows"]), 1)
        again, empty = self.get("/api/data", **{"If-None-Match": got.getheader("ETag")})
        self.assertEqual((again.status, empty), (304, b""))

    def test_the_last_answer_does_not_wait_for_a_new_one(self):
        self.get("/api/data")
        self.board.synced = time.time()
        with self.board.building:
            got, body = self.get("/api/data")
        self.assertEqual(len(json.loads(body)["rows"]), 1)
        self.write("b.jsonl", [reply("m2")])
        self.board.synced = 0
        self.assertEqual(self.get("/api/data")[0].getheader("X-Busy"), "1")
        for _ in range(200):
            if len(json.loads(self.get("/api/data")[1])["rows"]) > 1 or json.loads(self.get("/api/data")[1])["rows"][0][5] > 1:
                break
            time.sleep(0.02)
        rows = json.loads(self.get("/api/data")[1])["rows"]
        self.assertEqual(sum(r[5] for r in rows), 2)

    def test_refuses_other_names_and_paths(self):
        self.assertEqual(self.get("/api/data", Host="evil.example")[0].status, 403)
        self.assertEqual(self.get("/../engine/store.py")[0].status, 404)


class PriceTest(unittest.TestCase):
    def test_published_example(self):  # the pricing page's cached example, less session runtime
        self.assertAlmostEqual(pricing.cost("claude-opus-5-6", 10000, 15000, 40000, 0, 0), 0.348)

    def test_haiku_long_prompt_tier(self):
        self.assertAlmostEqual(pricing.cost("claude-haiku-5-5", 100000, 0, 0, 0, 0), 0.01)
        self.assertAlmostEqual(pricing.cost("claude-haiku-5-5", 100001, 0, 0, 0, 0), 0.0500005)

    def test_dated_ids_and_unknown_models(self):
        self.assertTrue(pricing.is_priced("claude-haiku-4-5-20251001"))
        self.assertTrue(pricing.is_priced("claude-opus-5-5[1m]"))
        self.assertFalse(pricing.is_priced("claude-next-9"))
        self.assertEqual(pricing.cost("claude-next-9", 5, 5, 5, 5, 5), 0)


if __name__ == "__main__":
    unittest.main()

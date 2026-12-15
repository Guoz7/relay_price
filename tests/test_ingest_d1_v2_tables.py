"""Local migration, public projection and delta contract. No Worker network requests."""
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import ingest_d1 as ingest  # noqa: E402


class ObservationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = self.root / "local.sqlite"
        env = patch.dict(os.environ, RELAY_SPOT_FILES="", RELAY_PROCUREMENT_FILES="")
        env.start()
        self.addCleanup(env.stop)

    def save(self, name, doc):
        path = self.root / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(doc), encoding="utf8")
        return str(path)

    def test_0001_to_0009_real_l1_and_indexes(self):
        migrations = sorted(ingest.SCHEMA_SQL_PATH.parent.glob("*.sql"))
        self.assertEqual([p.name[:4] for p in migrations[:9]], [f"{n:04}" for n in range(1, 10)])
        with sqlite3.connect(self.db) as con:
            for path in migrations[:8]:
                con.executescript(path.read_text("utf8"))
            hot = con.execute("PRAGMA table_info(stations)").fetchall()
            con.executescript(migrations[8].read_text("utf8"))
            self.assertEqual(con.execute("PRAGMA table_info(stations)").fetchall(), hot)
        con.close()
        # Exercise the CLI against the real public file when present, or a self-contained fixture in CI.
        source = ROOT / "data" / "postlogin-l1.json"
        if source.exists():
            expected = json.loads(source.read_bytes())["stations"]["allapilink.com"]["channel_monitors"]
            l1_patch = patch.object(ingest, "DATA", ROOT / "data")
        else:
            fixture_doc = {
                "stations": {
                    "allapilink.com": {
                        "observed_at": "2026-12-14T18:32:04Z",
                        "source_type": "site_self_monitor",
                        "concurrency": 5,
                        "channel_monitors": [
                            {
                                "name": "GPT-pro主力",
                                "primary_model": "gpt-6.3-astra",
                                "availability_7d": 98.22,
                                "primary_latency_ms": 1400,
                                "primary_ping_latency_ms": 23,
                                "timeline": [{"checked_at": "2026-12-14T18:29:22Z", "status": "operational", "latency_ms": 1400}],
                            }
                        ],
                    }
                }
            }
            self.save("postlogin-l1.json", fixture_doc)
            expected = fixture_doc["stations"]["allapilink.com"]["channel_monitors"]
            l1_patch = patch.object(ingest, "DATA", self.root)
        with l1_patch, patch.object(sys, "argv", ["ingest_d1.py", "--sqlite", str(self.db), "--telemetry-only", "--verify-delta"]):
            ingest.main()
        with sqlite3.connect(self.db) as con:
            self.assertEqual(con.execute("SELECT count(*) FROM stations").fetchone()[0], 0)
            self.assertEqual(con.execute("SELECT source_type,shard_id FROM station_postlogin_l1 WHERE domain='allapilink.com'").fetchone(),
                             ("site_self_monitor", ingest.shard_id("allapilink.com")))
            actual = con.execute("SELECT channel_name,timeline_json,ping_latency_ms FROM channel_monitors WHERE domain='allapilink.com'").fetchall()
            self.assertEqual({r[0] for r in actual}, {m["name"] for m in expected})
            first = next(r for r in actual if r[0] == expected[0]["name"])
            self.assertEqual(json.loads(first[1]), expected[0]["timeline"])
            self.assertEqual(first[2], expected[0].get("primary_ping_latency_ms"))
            plans = [
                "SELECT * FROM station_postlogin_l1 WHERE domain='d'",
                "SELECT * FROM channel_monitors WHERE domain='d' ORDER BY channel_name",
                "SELECT * FROM spot_verifications WHERE domain='d' ORDER BY observed_at DESC LIMIT 20",
                "SELECT * FROM procurement_ledger WHERE domain='d' ORDER BY updated_at DESC LIMIT 20",
                "SELECT * FROM procurement_ledger WHERE model_slug='m' AND run_id='r'",
            ]
            for query in plans:
                plan = con.execute("EXPLAIN QUERY PLAN " + query).fetchall()
                print(plan)
                self.assertTrue(all("SEARCH" in row[3] and ("COVERING" in row[3] or "PRIMARY KEY" in row[3]) for row in plan))
        con.close()

    def test_shards_spot_ledger_replay_and_remote(self):
        stamp = "2026-12-14T16:00:00Z"
        dom = "a.example"
        l1 = {"observed_at": stamp, "concurrency": 4, "balance_visible": True, "logged_in_groups": ["g"]}
        self.save("postlogin-l1.json", {"stations": {dom: l1}})
        self.save("l1-shards/2.json", {"shard_id": 2, "stations": {dom: {
            **l1, "observed_at": "2026-12-15T01:00:00+08:00", "concurrency": 8,
            "channel_monitors": [{"name": "A", "timeline": [1, {"latency_ms": 2, "debug": "omit"}]}]}}})
        base = {"domain": dom, "model": "m", "group": "g"}
        os.environ["RELAY_SPOT_FILES"] = self.save("spot.json", {"generated_at": stamp, "results": [
            {**base, "iq": 91, "auth": 82, "rt": 10, "ttft_p50_ms": 200, "ok": False, "passed": False}]})
        self.save("procurement-ledger.json", [{"run_id": "r", **base, "stage": "pilot_testing", "tier": "L4",
                  "samples_20plus_ok": True, "receipt_tri_match_ok": True, "effective_cny_rate": 1,
                  "status": "pass", "updated_at": stamp}])
        dataset = {"observations": ingest.build_observations(self.root)}
        for count in (1, 0):
            changes = ingest.sync_to_sqlite(self.db, dataset)["observations_written"]
            self.assertEqual(list(changes.values()), [count] * 4)
        (self.root / "l1-shards/2.json").unlink()
        ingest.sync_to_sqlite(self.db, {"observations": ingest.build_observations(self.root)})
        with sqlite3.connect(self.db) as con:
            self.assertEqual(con.execute("SELECT concurrency,shard_id FROM station_postlogin_l1").fetchone(), (8, "2"))
            self.assertEqual(con.execute("SELECT timeline_json FROM channel_monitors").fetchone()[0], '[1,{"latency_ms":2}]')
            self.assertEqual(con.execute("SELECT tier,iq_score,authenticity_score,reasoning_tokens,ttft_ms,ok,passed FROM spot_verifications").fetchone(),
                             ("L3", 91, 82, 10, 200, 0, 0))
            self.assertEqual(con.execute("SELECT tier,effective_cny_rate FROM procurement_ledger").fetchone(), ("L4", 1))
        con.close()
        with patch.object(ingest.urllib.request, "urlopen") as mock:
            mock.return_value.__enter__.return_value.read.return_value = b'{"ok":true}'
            ingest.push_to_remote("https://worker.example", "dummy", dataset)
            bodies = [json.loads(c.args[0].data) for c in mock.call_args_list]
            self.assertEqual([b["kind"] for b in bodies], ["postlogin_l1", "spot_verifications", "procurement_ledger"])
            self.assertEqual(bodies[0]["rows"][0][0], bodies[0]["monitors"][0][0])
            self.assertEqual(bodies[0]["monitors"][0][1], "A")

    def test_legacy_undated_pelican_does_not_claim_current_time(self):
        os.environ["RELAY_SPOT_FILES"] = self.save("pelican-results.json", [
            {"domain": "spot.test", "ok": False, "err": "private"}])
        spot, = ingest.build_observations(self.root)["spot_verifications"]
        self.assertEqual(spot[:6], ("spot.test", "", "", "pelican", "", "L3"))
        self.assertEqual(spot[-2], 0)
        self.assertNotIn("private", spot)

    def test_reject_secrets_and_incomplete_l4(self):
        for value in ("sk-x", "Bearer dummy", "access_token", "password", "cookie", "a@example.test", "api_key"):
            self.save("postlogin-l1.json", {"stations": {}, "extra": [value]})
            with self.assertRaisesRegex(ValueError, "unsafe observation"):
                ingest.build_observations(self.root)
            with self.assertRaisesRegex(ValueError, "unsafe observation"):
                ingest.sync_to_sqlite(self.db, {"observations": {"station_postlogin_l1": [[value]]}})
            self.assertFalse(self.db.exists())
        self.save("postlogin-l1.json", {"stations": {}})
        self.save("procurement-ledger.json", [{"run_id": "r", "domain": "a.example", "model": "m", "tier": "L4",
                   "updated_at": "2026-01-01T00:00:00Z", "samples_20plus_ok": True}])
        with self.assertRaisesRegex(ValueError, "invalid procurement"):
            ingest.build_observations(self.root)

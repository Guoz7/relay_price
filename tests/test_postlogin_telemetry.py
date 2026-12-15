"""Offline fixtures. No real accounts, remote requests or generated credentials on disk."""
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import collect_postlogin_telemetry as C
import dashboard as D
import probes
import scoring
import verifications as V


class PostLoginTests(unittest.TestCase):
    def setUp(self):
        self.account = dict(domain="relay.test", system_type="sub2api", access_token=uuid4().hex)

    def test_all_endpoints_and_public_projection(self):
        replies = [
            {"balance": 8, "concurrency": 4, "allowed_groups": [1], "email": "ignored"},
            [{"availability_7d": 98.26, "primary_model": "m", "primary_latency_ms": 312,
              "primary_ping_latency_ms": 32, "error_rate": 0.1, "cache_rate": 0.25,
              "timeline": [{"status": "ok", "latency_ms": 123, "message": "private"}]}],
            {"items": [{"availability_24h": 90.0}]},
            {"currency": "CNY", "usd_to_cny_rate": 2, "groups": [
                {"name": "g", "rate_multiplier": 0.1, "peak_rate_multiplier": 0.5,
                 "is_exclusive": True, "models": ["m"]}]},
            [{"name": "alt", "models": ["m"]}],
            {"total_requests": 42, "untrusted": "private"},
        ]
        request = Mock(side_effect=[(200, json.dumps({"data": x})) for x in replies])
        data = C.collect(self.account, request=request)
        self.assertEqual(request.call_count, 6)
        self.assertEqual(data["usage_stats"]["total_requests"], 42)
        self.assertEqual(data["session_state"], "ok")
        self.assertEqual(data["model_plaza"][-1]["peak_rate_multiplier"], 0.5)
        self.assertEqual(data["available_channels"][-1]["group_name"], "alt")
        self.assertEqual(data["channel_monitors"][0]["timeline"][0]["latency_ms"], 123)
        self.assertNotIn("private", C.checked_json(data))
        public = C.l1_snapshot(data)
        self.assertFalse({"balance", "usage_stats", "verdict", "allowed_groups", "passed_stage2"} & public.keys())
        self.assertEqual(public["source_type"], "site_self_monitor")
        self.assertEqual(C.onboarding_fields(data)["usd_to_cny_rate"], 2)
        html = D.heartbeat_card([], verif={"site_self_monitor": public})
        for phrase in ["站方自报", "98.26%", "近 7 天", "近 24h", "并发上限 4", "312ms"]:
            self.assertIn(phrase, html)

    def test_nested_platforms_and_failed_pelican(self):
        result = {}
        C.extract(C.SUB[4], [{"platforms": [{"groups": [{"name": "premium", "rate_multiplier": 0.25}],
                                            "supported_models": [{"model_id": "m"}]}]}], result)
        self.assertTrue(any(row.get("group_name") == "premium" and row.get("model_id") == "m"
                            for row in result["available_channels"]))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "pelican-results.json"
            path.write_text(json.dumps([{"domain": "spot.test", "ok": False, "err": "private"}]), encoding="utf8")
            view = C.display_observations(Path(tmp), [path])["spot.test"]
            self.assertEqual(view["spots"][0]["metrics"]["success_rate"], 0)
            self.assertNotIn("private", C.checked_json(view))

    def test_no_follow_no_refresh(self):
        for code, body, expected in [(401, "", "auth_expired"), (200, '{"code":401}', "auth_expired"),
                                     (302, "", "redirect_stop"), (403, "cf-chl", "challenge_stop"),
                                     (200, "Turnstile", "challenge_stop"), (403, "", "forbidden")]:
            request = Mock(return_value=(code, body))
            self.assertEqual(C.collect(self.account, request=request)["session_state"], expected)
            self.assertEqual(request.call_count, 1)
        self.assertIsNone(C.NoRedirect().redirect_request(None, None, 302, "", {}, "https://other.test/"))

    def test_foreign_origin_and_foreign_cookie(self):
        request = Mock()
        for origin in ("https://other.test", "http://relay.test", "https://relay.test" + "@" + "other.test"):
            result = C.collect(dict(self.account, origin=origin), request=request)
            self.assertEqual(result["session_state"], "origin_mismatch")
        request.assert_not_called()
        headers = C.headers_for({"cookies": [{"domain": "other.test", "name": "x", "value": uuid4().hex}]}, "relay.test")
        self.assertNotIn("Cookie", headers)

    def test_reject_reflected_session_and_private_strings(self):
        secret = self.account["access_token"]
        request = Mock(side_effect=[(200, "{}"), (200, json.dumps([{"name": secret, "status": 1}])),
                                    *[(200, "{}")] * 4])
        with self.assertRaises(ValueError):
            C.collect(self.account, request=request)
        for prefix in ("sk" + "-", "Bearer" + " ", "Cookie" + ": ", "user" + "@"):
            with self.assertRaises(ValueError):
                C.checked_json({"name": prefix + "abcd.test"})

    def test_newapi_public_no_credentials(self):
        request = Mock(return_value=(200, json.dumps({"data": [
            {"name": "core", "monitors": [{"name": "upstream", "uptime": 0.99, "status": 1}]}]})))
        data = C.collect({"domain": "relay.test", "system_type": "new-api"}, request=request)
        self.assertEqual(request.call_count, 1)
        self.assertEqual(request.call_args.args[1], {"Accept": "application/json"})
        self.assertEqual(data["channel_monitors"][0]["category"], "core")
        html = D.heartbeat_card([], verif={"site_self_monitor": C.l1_snapshot(data)})
        self.assertIn("频道或站级", html)
        self.assertNotIn("24h", html)

    def test_sqlite_read_only_explicit_targets(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "vault.local"
            con = sqlite3.connect(db)
            con.execute("CREATE TABLE stations(domain,origin,system_type,user_id,access_token,cookies_json)")
            con.execute("INSERT INTO stations(domain) VALUES ('a.test'), ('b.test')")
            con.commit()
            con.close()
            before = db.read_bytes()
            self.assertEqual([x["domain"] for x in C.accounts(db, None, {"b.test"})], ["b.test"])
            self.assertEqual(before, db.read_bytes())
            with self.assertRaises(sqlite3.OperationalError):
                C.accounts(db.with_suffix(".absent"), None, {"b.test"})


class GroupEvidenceTests(unittest.TestCase):
    def test_grouped_daily_roundtrip_and_no_composite_unlock(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            now = datetime(2026, 12, 2, tzinfo=timezone.utc)
            rows = [{"ts": now.isoformat(), "domain": "relay.test", "canonical": "gpt-6.3-astra",
                     "group": g, "ok": True, "billing_drift_pct": 0} for g in ("a", "b") for _ in range(12)]
            (root / "data.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf8")
            station = probes.aggregate_runs(root, root / "probes.json", now=now)["stations"]["relay.test"]
            self.assertFalse(station["passed_stage2"])
            self.assertFalse(station["routes"]["gpt-6.3-astra"]["passed_stage2"])
            events = V.import_self_probes(root)
            self.assertEqual(len(events), 2)
            self.assertEqual(events[0]["metrics"]["canvas_12"][0][0], "ok")
            st = V.reduce_ledger(events)["stations"]["relay.test"]
            self.assertEqual(set(st["group_models"]), {"a", "b"})
            self.assertEqual(len(st["recent_events"]), 2)
            self.assertIn("gpt-6.3-astra", st["models"])
            self.assertEqual(D._extract_layered_telemetry([], station, st)["tier"], "L3")

    def test_cross_group_success_cannot_clear_flag(self):
        opts = dict(domain="relay.test", model="m", source_type="self_probe", source_name="agentied")
        bad = V.make_event(**opts, group="a", verdict="fake", verified_at="2026-12-01")
        ok = V.make_event(**opts, group="b", verdict="authentic", verified_at="2026-12-02")
        st = V.reduce_ledger([bad, ok])["stations"]["relay.test"]
        self.assertTrue(st["has_active_flag"])
        self.assertEqual(st["verdict"], "fake")

    def test_sample_and_billing_gates(self):
        for n, drift, expected in [(3, 1, False), (19, 0, False), (20, None, False), (20, 1, True)]:
            sample = probes._summarize_bucket([dict(ok=True, billing_drift_pct=drift)] * n, 7)
            self.assertEqual(sample["passed_stage2"], expected)
            self.assertEqual(scoring.score_probe(dict(sample, passed_stage2=True))[1], 2 if expected else 1)
            self.assertEqual(D._extract_layered_telemetry([], sample, {})["tier"], "L4" if expected else "L3")
        self.assertEqual(scoring.score_probe(dict(sample, billing_samples=0))[1], 1)
        self.assertEqual(scoring.score_probe(dict(sample, total_samples=5, success_rate=0.5))[1], 2)

    def test_all_layers_visible_together(self):
        data = {"site_self_monitor": C.l1_snapshot({"concurrency": 2, "channel_monitors": [{"availability_7d": 71.54}]}),
                "latest_external": [{"source_name": "aiapipk", "metrics": {"uptime_24h": 99.5}}],
                "latest_self": {"source_type": "self_probe", "model": "m", "group": "a",
                                "metrics": {"samples": 3, "ttft_ms": 456, "tps": 66, "rt": 0, "iq_score": 100}}}
        html = D.heartbeat_card([], verif=data)
        for phrase in ("L3 我方点测", "仅 3 次点测", "非长期 SLA", "防降智 100", "推理 rt 0",
                       "L2 第三方持续拨测", "99.5%", "71.54%", "L0 仅控制面探活"):
            self.assertIn(phrase, html)
        self.assertNotIn("L4 本站", html)
        self.assertEqual(D._extract_layered_telemetry([], None, {
            "models": {"m": {"source_type": "user_receipt", "metrics": {"ttft_ms": 1}}}})["tier"], "L0")

    def test_offline_spots_not_attestations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / "sample.json"
            rows = [{"domain": "spot.test", "stream_attempts": 3, "stream_ok": 2, "ttft_p50_ms": 900},
                    {"domain": "spot.test", "group": "g", "iq_score": 100, "reasoning_tokens": 19},
                    {"domain": "spot.test", "ok": True, "svg_elements": 13, "ttfb_ms": 523}]
            path.write_text(json.dumps(rows), encoding="utf8")
            view = C.display_observations(root, [path])["spot.test"]
            self.assertNotIn("verdict", view)
            html = D.heartbeat_card([], verif=view)
            for s in ("Pelican", "首字节 523ms", "推理 rt 19", "首字 900ms", "66.7%"):
                self.assertIn(s, html)

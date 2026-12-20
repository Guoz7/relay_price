"""Regression coverage for authenticated L1/L2 evidence handoff."""
from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "v2/scripts"))

import build_model_evidence as BME
import ingest_d1 as ING
from collect_postlogin_telemetry import SECRET_RE


class PostLoginIntegrationTests(unittest.TestCase):
    def test_authenticated_topup_precedes_legacy_text(self):
        args = ("a.test", {}, {}, {}, "最低充值 10 元", "", {})
        self.assertEqual(BME.resolve_min_topup(*args), (10.0, False))
        self.assertEqual(BME.resolve_min_topup(*args, {"topup_info": {"min_topup": 22}}), (22.0, False))

    def test_stripe_veto_and_authoritative_payment_method(self):
        vetoed = BME.build_pay_methods(
            {"business": {"pay_methods": ["stripe", "alipay"]}},
            {"pay_methods_raw": ["stripe"]}, {"stripe_enabled": True, "payment_methods": ["stripe"]},
            {"topup_info": {"enable_stripe_topup": False}},
        )
        self.assertEqual(vetoed, ["alipay"])
        authoritative = BME.build_pay_methods(None, None, None, {
            "topup_info": {"enable_stripe_topup": True, "enable_online_topup": True, "pay_methods": ["alipay"]}
        })
        self.assertEqual(set(authoritative), {"stripe", "alipay", "online"})
        self.assertEqual(BME.build_pay_methods(None, None, None, {"topup_info": {"pay_methods": ["stripe"]}}), ["stripe"])

    def test_authenticated_fx_only_upgrades_null_or_ambiguous(self):
        facts = {"l1_state": "ok", "usd_to_cny_rate": 1.0}
        self.assertEqual(BME.adopt_postlogin_fx("NULL_RATE", None, None, facts), ("CLAIMED", 1.0))
        boundary = dict(facts, usd_to_cny_rate=7.884)
        self.assertEqual(BME.adopt_postlogin_fx("AMBIGUOUS_73", None, 7.3, boundary), ("MULTI_SOURCE", 7.884))
        self.assertEqual(BME.adopt_postlogin_fx("AMBIGUOUS_73", None, 7.3, facts), ("CLAIMED", 1.0))
        self.assertEqual(BME.adopt_postlogin_fx("USD_FX_CONFLICT", 7.3, None, facts), ("USD_FX_CONFLICT", 7.3))
        self.assertEqual(BME.adopt_postlogin_fx("VERIFIED", 2.0, None, facts), ("VERIFIED", 2.0))
        for fx in (False, 0.04999, 30.001, float("nan")):
            self.assertEqual(BME.adopt_postlogin_fx("NULL_RATE", None, None, dict(facts, usd_to_cny_rate=fx)), ("NULL_RATE", None))
        self.assertEqual(BME.adopt_postlogin_fx("NULL_RATE", None, None, dict(facts, l1_state="partial")), ("NULL_RATE", None))

    def test_schema3_trailing_public_fields_and_secret_scrub(self):
        with tempfile.TemporaryDirectory() as td:
            data = Path(td)
            snap = data / "snap"
            snap.mkdir()
            domains = ("rich.test", "failed.test", "empty.test")
            (snap / "stations.json").write_text(json.dumps({"rows": [[d] + [None] * 17 for d in domains]}))
            private = "sk-synthetic-test-key"
            protocols = ["openai", "anthropic", "gemini", "openai-response", "image", "video", "audio", "embed", "extra"]
            timestamp = "2026-12-10T08:00:00.123456Z"
            facts = {
                "l1_state": "ok", "usd_to_cny_rate": 1.23456, "topup_info": {"min_topup": 5},
                "selectable_groups": [{"name": private}, {"name": "default"}], "observed_at": timestamp,
                "l2_state": "ok", "l2_models": {"count": 12, "endpoints": protocols, "sample": [private]},
            }
            facts_file = data / "facts.json"
            facts_file.write_text(json.dumps({"stations": {
                domains[0]: facts,
                domains[1]: dict(facts, l2_state="unavailable", selectable_groups=[]),
                domains[2]: dict(facts, l2_models={"count": 0}),
            }}))
            with mock.patch.multiple(BME, DATA_DIR=data, RAW_DIR=data / "raw", SNAP_DIR=snap, POSTLOGIN_FACTS_FILE=facts_file):
                BME.main()
            payload = (snap / "evidence-stations.json").read_text(encoding="utf-8")
            self.assertIsNone(SECRET_RE.search(payload))
            rows = json.loads(payload)["s"]
            self.assertEqual(rows[domains[0]][0], 5)
            self.assertEqual(rows[domains[0]][5:7], ["CLAIMED", 1.2346])
            self.assertEqual(rows[domains[0]][25:27], [2, [12, protocols[:8], timestamp[:24]]])
            self.assertEqual(rows[domains[1]][25:27], [None, None])
            self.assertIsNone(rows[domains[2]][26])

    def test_d1_billing_profile_round_trip(self):
        with tempfile.TemporaryDirectory() as td:
            data = Path(td)
            (data / "ops").mkdir()
            facts = {"on.test": {"enable_stripe_topup": True, "min_topup": 12,
                                "pay_methods": ["alipay", "  {dirty}", "[dirty]", "sk-synthetic"]},
                     "off.test": {"enable_stripe_topup": False, "min_topup": 12, "pay_methods": ["stripe"]}}
            (data / "ops/postlogin-l1-l2-facts.json").write_text(json.dumps({"stations": {
                d: {"topup_info": ti} for d, ti in facts.items()}}))
            model = "deepseek-v4.1-flash"
            stations = {d: {"display_name": d, "name": d, "status": "active", "fetched_at": datetime.now(timezone.utc),
                            "groups": [{"name": "default", "ratio": 1, "selectable": True}],
                            "raw_status": {"stripe_enabled": True, "payment_methods": ["stripe", "paypal"]}}
                        for d in facts}
            stations["off.test"]["min_topup"] = 7
            stations["on.test"]["raw_status"] = {"payment_methods": ["paypal"]}
            quotes = [ING.P.Quote(domain=d, model=model, canonical=model, family="deepseek", kind="token",
                                  group="default", group_ratio=1.0, group_desc=None, input_cny=1.0, output_cny=2.0, cache_cny=None)
                      for d in facts]
            with (mock.patch.object(ING, "DATA", data),
                  mock.patch.object(ING.B, "load_snapshots", return_value=(quotes, stations)),
                  mock.patch.object(ING.B, "load_run_stats", return_value={}),
                  mock.patch.object(ING.B, "load_closed_stations", return_value={})):
                dataset = ING.build_relational_dataset({"usd_cny_rate": 6.67})
            db = data / "test.sqlite"
            ING.sync_to_sqlite(db, dataset)
            con = sqlite3.connect(db)
            try:
                profiles = {d: json.loads(p)["billing"] for d, p in con.execute("SELECT domain, contacts_json FROM station_details")}
            finally:
                con.close()
            self.assertEqual(set(profiles["on.test"]["payMethods"]), {"alipay", "stripe", "paypal"})
            self.assertEqual(profiles["on.test"]["minTopup"], 12)
            self.assertEqual(profiles["off.test"]["payMethods"], ["paypal"])
            self.assertEqual(profiles["off.test"]["minTopup"], 7)


if __name__ == "__main__":
    unittest.main()

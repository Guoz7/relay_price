"""Regression tests for additive Sprint 9 multidimensional station facts."""
from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "v2/scripts"))

import build_model_evidence as BME


class S9MultidimEvidenceTests(unittest.TestCase):
    def setUp(self):
        data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        ops = data / "ops"
        ops.mkdir()
        self.snap = data / "snap"
        self.snap.mkdir()
        self.enterContext(mock.patch.multiple(
            BME, DATA_DIR=data, RAW_DIR=data / "raw", SNAP_DIR=self.snap,
            POSTLOGIN_FACTS_FILE=ops / "postlogin-l1-l2-facts.json",
            SIGNUP_BONUS_FACTS_FILE=ops / "signup-bonus-facts.json",
            OVERALL_STABILITY_FACTS_FILE=ops / "overall-stability-facts.json",
            PUBLIC_TELEMETRY_FACTS_FILE=ops / "public-telemetry-facts.json",
        ))
        self.log = self.enterContext(redirect_stdout(io.StringIO()))
        self.domains = [f"{c}.test" for c in "abcde"]
        (self.snap / "stations.json").write_text(json.dumps({"rows": [[d] + [None] * 17 for d in self.domains]}))

    def build_rows(self):
        BME.main()
        rows = json.loads((self.snap / "evidence-stations.json").read_text(encoding="utf-8"))["s"]
        return [rows[d] for d in self.domains]

    def test_bonus_sources_and_secret_guard(self):
        original = self.build_rows()
        self.assertTrue(all(len(row) == 29 and row[27:] == [None, None] for row in original))
        stamp = "2026-12-19T08:20:30.123456Z"
        BME.SIGNUP_BONUS_FACTS_FILE.write_text(json.dumps({"stations": {
            "a.test": {"observed_usd": 0.05, "declared_usd": 100, "checkin_enabled": True, "observed_at": stamp},
            "b.test": {"observed_usd": 101, "declared_usd": 5},
            "c.test": {"checkin_enabled": True},
            "d.test": {"observed_usd": 0.049, "declared_usd": True, "observed_at": stamp},
            "e.test": {"observed_usd": 2, "observed_at": stamp + " sk-synthetic-test-key"},
        }}))
        rows = self.build_rows()
        self.assertEqual([r[:27] for r in rows], [r[:27] for r in original])
        self.assertEqual([r[27] for r in rows], [
            [0.05, 100, 1, stamp[:20]], [None, 5, 0, None], [None, None, 1, None], None, [2, None, 0, None],
        ])
        self.assertIn("'signup_bonus_attached': 4", self.log.getvalue())

    def test_stability_keeps_zero_and_rejects_invalid_metrics(self):
        BME.OVERALL_STABILITY_FACTS_FILE.write_text(json.dumps({"stations": {
            "a.test": {"uptime7d": 99.9, "samples30d": 8, "stableDays": 10, "liveStatusMs": 60000, "cfChallenged": True},
            "b.test": {"uptime7d": 0, "samples30d": 0, "stableDays": 0, "liveStatusMs": 1},
            "c.test": {"uptime7d": 101, "samples30d": -1, "stableDays": 1.5, "liveStatusMs": 60001},
            "d.test": {"cfChallenged": True},
            "e.test": {"uptime7d": 100, "samples30d": True, "stableDays": "5", "liveStatusMs": 0},
        }}))
        self.assertEqual([r[28] for r in self.build_rows()], [
            [99.9, 8, 10, 60000, 1], [0, 0, 0, 1, 0], None, [None, None, None, None, 1], [100, None, None, None, 0],
        ])
        self.assertIn("'overall_stability_attached': 4", self.log.getvalue())

    def test_restore_only_missing_or_thinner_public_telemetry(self):
        src = BME.PUBLIC_TELEMETRY_FACTS_FILE
        dst = self.snap / "public-telemetry.json"
        src.write_text(json.dumps({"byDomain": {"a.test": {"totalUsers": 123}, "b.test": {}}}, indent=2))
        BME.main()
        self.assertEqual(dst.read_bytes(), src.read_bytes())
        for n in (1, 2, 3):
            current = json.dumps({"byDomain": {d: {} for d in self.domains[:n]}})
            dst.write_text(current)
            BME.main()
            self.assertEqual(dst.read_text(), src.read_text() if n < 2 else current)

    def test_verified_live_is_not_authenticity(self):
        core = self.snap / "core.json"
        core.write_text(json.dumps({"schema": 1, "verifications": {}}))
        latest = BME.DATA_DIR / "verifications" / "latest.json"
        latest.parent.mkdir()
        events = [
            {"source_name": "stream", "verdict": "verified_live", "ttft_ms": 300},
            {"source_name": "free", "tier": "L3_free_balance", "metrics": {"ttft_ms": 450}},
            {"source_name": "conflict", "tier": "L4", "verdict": "verified_live"},
            {"source_name": "full", "verdict": "authentic"},
        ]
        latest.write_text(json.dumps({"stations": {"a.test": {
            "verified_at": "2026-12-19T08:00:00Z", "recent_events": [
                dict(event, model="deepseek-v4.1-flash", source_type="self_probe") for event in events
            ],
        }}}))
        BME.main()
        rows = {r[9]: r for r in json.loads(core.read_text(encoding="utf-8"))["verifications"]["a.test"]}
        for source in ("stream", "free", "conflict"):
            self.assertEqual(rows[source][:2], ["L3", "verified_live"])
        self.assertEqual(rows["stream"][4], 300)
        self.assertEqual(rows["free"][4], 450)
        self.assertEqual(rows["full"][:2], ["L4", "authentic"])


if __name__ == "__main__":
    unittest.main()

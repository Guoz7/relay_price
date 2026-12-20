"""Sprint 10: mirror evidence, persisted snapshots and station-only monitors."""
from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "v2/scripts"))
import build_model_evidence as BME


class S10MirrorFoldTests(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        ops = self.data / "ops"
        ops.mkdir()
        self.snap = self.data / "snap"
        self.snap.mkdir()
        self.enterContext(mock.patch.multiple(
            BME, DATA_DIR=self.data, RAW_DIR=self.data / "raw", SNAP_DIR=self.snap,
            POSTLOGIN_FACTS_FILE=ops / "postlogin-l1-l2-facts.json",
            SIGNUP_BONUS_FACTS_FILE=ops / "signup-bonus-facts.json",
            OVERALL_STABILITY_FACTS_FILE=ops / "overall-stability-facts.json",
            PUBLIC_TELEMETRY_FACTS_FILE=ops / "public-telemetry-facts.json",
            MODEL_TRAFFIC_FACTS_FILE=ops / "model-traffic-facts.json",
            PIPELINE_MANIFEST_FILE=ops / "pipeline-manifest.json",
            EXTERNAL_MONITORS_FACTS_FILE=ops / "external-monitors-facts.json",
        ))
        self.log = self.enterContext(redirect_stdout(io.StringIO()))
        rows = [[d, d, None, None, None, "active"] + [None] * 12 for d in ("a.test", "b.test", "c.test")]
        (self.snap / "stations.json").write_text(json.dumps({"rows": rows}), encoding="utf-8")

    def build(self):
        BME.main()
        doc = json.loads((self.snap / "evidence-stations.json").read_text(encoding="utf-8"))
        self.assertEqual(doc["schema"], 3)
        self.assertTrue(all(len(row) == 29 for row in doc["s"].values()))
        return doc["s"]

    def test_mirrors_fill_gaps_without_overwriting_primary(self):
        (self.data / "stations-state.json").write_text(json.dumps({
            "mirror-a.test": {"mirror_of": "a.test"},
            "mirror-b.test": {"mirror_of": "b.test"},
            "orphan.test": {"mirror_of": "unknown.test"},
            "c.test": {"mirror_of": "a.test"},
        }), encoding="utf-8")
        source = {
            "l1_state": "ok", "l2_state": "ok", "observed_at": "2026-12-19T12:00:00Z",
            "l2_models": {"count": 99, "endpoints": ["openai"]},
            "selectable_groups": [{"name": "g1"}, {"name": "g2"}], "topup_info": {"min_topup": 4},
        }
        primary = {
            "l2_state": "ok", "observed_at": "2026-12-18T12:00:00Z",
            "l2_models": {"count": 8, "endpoints": ["responses"]},
            "selectable_groups": [{"name": "primary"}], "topup_info": {"min_topup": 3},
        }
        BME.POSTLOGIN_FACTS_FILE.write_text(json.dumps({"stations": {
            "a.test": {"l2_state": "no_key"}, "b.test": primary,
            "mirror-a.test": source, "mirror-b.test": source, "orphan.test": source,
            "c.test": {**source, "l2_models": {"count": 500}},
        }}), encoding="utf-8")
        rows = self.build()
        self.assertEqual(set(rows), {"a.test", "b.test", "c.test"})
        self.assertEqual(rows["a.test"][0], 4)
        self.assertEqual(rows["a.test"][25:27], [2, [99, ["openai"], source["observed_at"]]])
        self.assertEqual(rows["b.test"][0], 3)
        self.assertEqual(rows["b.test"][25:27], [1, [8, ["responses"], primary["observed_at"]]])
        self.assertIn("'l2_mirror_folded': 1", self.log.getvalue())

    def test_same_root_requires_unique_brand_or_pricing_and_never_overwrites_a_primary_field(self):
        names = {"a.test": "Blue Relay", "b.test": "One", "b2.b.test": "One", "c.test": "Another"}
        pricing = {"pricing_sha256": "1234", "last_pricing_http": 200}
        state = {
            "api.a.test": {"last_site_name": "BlueRelay"}, "api.b.test": {"site_name": "One"},
            "api.c.test": pricing, "c.test": pricing, "different.test": pricing,
        }
        source = {"l2_state": "ok", "l2_models": {"count": 2}, "selectable_groups": ["default"]}
        facts = {d: source for d in state if d not in names}
        facts["a.test"] = {"l2_state": "ok", "l2_models": {"count": 10}}
        self.assertEqual(BME._fold_mirror_postlogin(set(names), facts, state, names), 2)
        self.assertEqual(facts["a.test"]["l2_models"], {"count": 10})
        self.assertEqual(facts["a.test"]["selectable_groups"], ["default"])
        self.assertEqual(facts["c.test"]["l2_models"], {"count": 2})
        self.assertNotIn("b.test", facts)
        self.assertNotIn("b2.b.test", facts)

    def test_sync_and_external_station_monitor(self):
        BME.MODEL_TRAFFIC_FACTS_FILE.write_text(json.dumps({"bySlug": {"demo": {"heatScore": 80}}}))
        BME.PIPELINE_MANIFEST_FILE.write_text(json.dumps({"schema": "pipeline_v1", "stages": []}))
        BME.EXTERNAL_MONITORS_FACTS_FILE.write_text(json.dumps({"scope": "station_external", "monitors": {
            "a.test": {"uptime24h": 99.56, "status": "up", "checkedAt": "2026-12-19T12:00:00Z"},
            "b.test": {"uptime24h": 12, "status": "down"},
            "c.test": {"online": False, "scope": "station_external", "uptime": 90},
        }}))
        (self.data / "status-pages.json").write_text(json.dumps({"stations": {
            "b.test": {"uptime24h": 100, "engine": "uptime-kuma"},
        }}))
        rows = self.build()
        self.assertEqual(rows["a.test"][23], [99.56, "up", "external_monitor", "2026-12-19T12:00:00Z"])
        self.assertEqual(rows["b.test"][23], [100, None, "uptime-kuma", None])
        self.assertEqual(rows["c.test"][23], [None, "down", "external_monitor", None])
        self.assertEqual(rows["a.test"][28], None)
        for source, filename in ((BME.MODEL_TRAFFIC_FACTS_FILE, "model-traffic.json"),
                                 (BME.PIPELINE_MANIFEST_FILE, "pipeline-manifest.json")):
            self.assertEqual((self.snap / filename).read_bytes(), source.read_bytes())


if __name__ == "__main__":
    unittest.main()

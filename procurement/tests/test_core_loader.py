"""Unit tests for procurement core libraries (loader, rfq, manifest, gate)."""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from procurement.lib.gate import check_gate, write_gate_template
from procurement.lib.loader import (
    DEFAULT_REPO_ROOT,
    DEFAULT_RUNS_ROOT,
    SnapshotBundle,
    evaluate_rate_evidence,
    freeze_inputs,
    load_frozen_bundle,
    load_snapshot_bundle,
)
from procurement.lib.manifest import build_manifest, scan_dir_for_secret_leaks, sha256_file, sha256_json
from procurement.lib.rfq import _parse_yaml_lite, generate_run_id, load_rfq, validate_rfq


REQUIRED_STATION_KEYS = {
    "domain",
    "name",
    "grade",
    "score",
    "status",
    "is_flagged",
    "uptime30d",
    "median_ms",
    "hb_strip",
    "traffic_rank",
    "domain_age_days",
    "model_count",
    "group_count",
    "has_free",
    "topup_price",
    "verif_level",
    "rate_flag",
    "rate_grade",
    "rate_extracted",
    "rate_evidence",
    "trial_grade",
    "min_topup_cny",
    "pay_methods",
    "support_grade",
    "support_summary",
    "channel_tags",
    "groups",
    "owner_cluster_id",
    "cluster_size",
    "cluster_peers",
    "cluster_signals",
    "infra",
    "deep",
    "changes_30d",
    "config_changes",
}

REQUIRED_QUOTE_KEYS = {
    "domain",
    "group_name",
    "group_ratio",
    "lane",
    "kind",
    "input_cny",
    "output_cny",
    "cache_cny",
    "call_cny",
    "monthly_cny",
    "is_free",
    "raw_model_name",
    "raw_model_alias_mismatch",
    "default_group_available",
    "protocols",
}


class TestLoaderAndFreeze(unittest.TestCase):
    def test_default_roots_isolation(self) -> None:
        self.assertEqual(DEFAULT_REPO_ROOT, Path(__file__).resolve().parents[2])
        self.assertEqual(DEFAULT_RUNS_ROOT, DEFAULT_REPO_ROOT.parent / "procurement-runs")
        self.assertFalse(DEFAULT_RUNS_ROOT.is_relative_to(DEFAULT_REPO_ROOT))

    def test_evaluate_rate_evidence_rules(self) -> None:
        now_ms = datetime(2026, 12, 10, 12, 0, 0, tzinfo=timezone.utc).timestamp() * 1000.0
        # Fresh VERIFIED -> L-A
        ev_fresh = {"rate_flag": "VERIFIED", "rate_extracted": 1.0, "enriched_at": "2026-12-10T10:00:00Z", "rate_evidence": "ok"}
        res = evaluate_rate_evidence(ev_fresh, 1.0, "2026-12-10T10:00:00Z", now_ms)
        self.assertEqual(res["rate_grade"], "L-A")
        self.assertFalse(res["rate_expired"])

        # Expired VERIFIED (>72h) -> L-B + expired
        ev_stale = {"rate_flag": "VERIFIED", "rate_extracted": 1.0, "enriched_at": "2026-12-06T00:00:00Z", "rate_evidence": "old"}
        res_stale = evaluate_rate_evidence(ev_stale, 1.0, "2026-12-06T00:00:00Z", now_ms)
        self.assertEqual(res_stale["rate_grade"], "L-B")
        self.assertTrue(res_stale["rate_expired"])

        # NOTICE_EXPLICIT_RATE corroborated vs uncorroborated
        ev_notice = {"rate_flag": "NOTICE_EXPLICIT_RATE", "rate_extracted": 1.0, "enriched_at": "2026-12-10T11:00:00Z"}
        self.assertEqual(evaluate_rate_evidence(ev_notice, 1.0, None, now_ms)["rate_grade"], "L-B")
        self.assertEqual(evaluate_rate_evidence(ev_notice, 7.3, None, now_ms)["rate_grade"], "L-C")

        # L-D flags
        for flag in ("USD_FX_CONFLICT", "SUSPECTED_DEFAULT_73", "NULL_RATE", "AMBIGUOUS_73"):
            self.assertEqual(evaluate_rate_evidence({"rate_flag": flag}, None, None, now_ms)["rate_grade"], "L-D")

    def test_real_snapshot_unpack_and_freeze_replay(self) -> None:
        snap_dir = DEFAULT_REPO_ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
        if not (snap_dir / "stations.json").is_file():
            self.skipTest("_internal_snap not present in workspace")

        # Load flagship + non-flagship fallback model
        bundle = load_snapshot_bundle(DEFAULT_REPO_ROOT, models=["claude-sonnet-5-5", "deepseek-r1"])
        self.assertIsInstance(bundle, SnapshotBundle)
        self.assertTrue(bundle.data_version)
        self.assertGreater(len(bundle.stations), 1000)
        self.assertIn("claude-sonnet-5-5", bundle.market_quotes)
        self.assertIn("deepseek-r1", bundle.market_quotes)
        self.assertGreater(len(bundle.market_quotes["claude-sonnet-5-5"]), 100)
        self.assertGreater(len(bundle.market_quotes["deepseek-r1"]), 10)
        self.assertIn("claude-sonnet-5-5", bundle.official_prices)
        self.assertTrue(any(k.endswith("stations.json") for k in bundle.source_hashes))

        sample_st = next(iter(bundle.stations.values()))
        self.assertTrue(REQUIRED_STATION_KEYS.issubset(sample_st.keys()))
        self.assertIsInstance(sample_st["channel_tags"], list)
        self.assertIsInstance(sample_st["groups"], list)

        # Verify at least one clustered station resolved owner_cluster_id
        clustered = [st for st in bundle.stations.values() if st["owner_cluster_id"] is not None]
        self.assertGreater(len(clustered), 10)
        self.assertGreaterEqual(clustered[0]["cluster_size"], 2)
        self.assertIsInstance(clustered[0]["cluster_peers"], list)

        # Verify market quote schema for both flagship and evidence-m fallback
        q_flagship = bundle.market_quotes["claude-sonnet-5-5"][0]
        self.assertTrue(REQUIRED_QUOTE_KEYS.issubset(q_flagship.keys()))
        q_fallback = bundle.market_quotes["deepseek-r1"][0]
        self.assertTrue(REQUIRED_QUOTE_KEYS.issubset(q_fallback.keys()))

        # Freeze and lossless reload
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run-001"
            frozen_hashes = freeze_inputs(bundle, run_dir, ["claude-sonnet-5-5", "deepseek-r1"])
            self.assertIn("inputs/frozen-bundle.json", frozen_hashes)
            frozen_path = run_dir / "inputs" / "frozen-bundle.json"
            self.assertEqual(frozen_hashes["inputs/frozen-bundle.json"], sha256_file(frozen_path))

            reloaded = load_frozen_bundle(run_dir)
            self.assertEqual(reloaded.data_version, bundle.data_version)
            self.assertEqual(reloaded.updated_at, bundle.updated_at)
            self.assertEqual(len(reloaded.stations), len(bundle.stations))
            self.assertEqual(sha256_json(reloaded.stations), sha256_json(bundle.stations))
            self.assertEqual(sha256_json(reloaded.market_quotes), sha256_json(bundle.market_quotes))
            self.assertEqual(sha256_json(reloaded.official_prices), sha256_json(bundle.official_prices))


class TestRfqAndTemplates(unittest.TestCase):
    def test_load_template_and_yaml_lite_parity(self) -> None:
        tpl_path = DEFAULT_REPO_ROOT / "procurement" / "templates" / "rfq-spec-template.yaml"
        rfq_main = load_rfq(tpl_path)
        rfq_lite = _parse_yaml_lite(tpl_path.read_text(encoding="utf-8-sig"))
        self.assertEqual(rfq_main, rfq_lite)

        ok, errs, norm = validate_rfq(rfq_main)
        self.assertTrue(ok, f"Template RFQ validation failed: {errs}")
        self.assertEqual(errs, [])
        self.assertEqual(len(norm["models"]), 3)

        fixed_now = datetime(2026, 12, 11, 4, 0, 0, tzinfo=timezone.utc)
        run_id_1, hash_1 = generate_run_id(norm, now=fixed_now)
        run_id_2, hash_2 = generate_run_id(norm, now=fixed_now)
        self.assertEqual(run_id_1, run_id_2)
        self.assertEqual(hash_1, hash_2)
        self.assertEqual(hash_1, sha256_json(norm))
        self.assertTrue(run_id_1.startswith("proc-20261211T040000Z-"))

    def test_validate_rfq_rejects_missing_or_invalid_fields(self) -> None:
        ok, errs, _ = validate_rfq({
            "title": "",
            "models": [{"slug": "claude-sonnet-5-5", "monthly_weight": 0}],
            "budget": {"monthly_cap_cny": -10, "pilot_per_station_cny": 0},
            "sla": {"min_uptime30d": 120},
            "compliance": {
                "allowed_rate_grades": ["L-Z"],
                "banned_channel_tags": "kiro",
                "require_invoice": "yes",
                "min_domain_age_days": -1,
                "min_support_grade": "INVALID",
                "max_min_topup_cny": -5,
                "max_price_hike_30d_pct": -1,
            },
            "portfolio": {
                "primary_count": 0,
                "hot_backup_count": -1,
                "require_heterogeneous": "true",
            },
        })
        self.assertFalse(ok)
        self.assertGreaterEqual(len(errs), 10)


class TestManifestAndSecretScan(unittest.TestCase):
    def test_sha256_json_key_order_independent(self) -> None:
        a = {"b": 2, "a": {"y": "中文", "x": 1}}
        b = {"a": {"x": 1, "y": "中文"}, "b": 2}
        self.assertEqual(sha256_json(a), sha256_json(b))

    def test_manifest_and_secret_leak_detection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run-sec"
            (run_dir / "stage-4").mkdir(parents=True)
            safe_json = run_dir / "stage-4" / "channel-manifest.json"
            safe_json.write_text(
                json.dumps({"channels": [{"domain": "example.com", "key": "${SECRET_KEY_EXAMPLE_COM}"}]}),
                encoding="utf-8",
            )

            m_clean = build_manifest(run_dir, "run-sec", "v1", "rfqhash123")
            self.assertEqual(m_clean["schema_version"], "1.1")
            self.assertTrue(m_clean["key_leak_check"]["passed"])
            self.assertEqual(m_clean["key_leak_check"]["findings"], [])
            self.assertIn("stage-4/channel-manifest.json", m_clean["artifacts"])
            self.assertEqual(
                m_clean["artifacts"]["stage-4/channel-manifest.json"],
                sha256_file(safe_json),
            )

            # Inject fake sk- key, Bearer token, and structured api_key
            leak_md = run_dir / "stage-3" / "leak.md"
            leak_md.parent.mkdir(parents=True)
            fake_sk = "sk-fakeSecretToken1234567890abcd"
            leak_md.write_text(
                f"debug key: {fake_sk}\nheader: Authorization: Bearer tok_abcdef1234567890xyz\n",
                encoding="utf-8",
            )
            findings = scan_dir_for_secret_leaks(run_dir, extra_secrets={"custom_secret_token_99"})
            kinds = {f["kind"] for f in findings}
            self.assertIn("api_key_sk", kinds)
            self.assertIn("bearer_token", kinds)

            m_dirty = build_manifest(run_dir, "run-sec", "v1", "rfqhash123")
            self.assertFalse(m_dirty["key_leak_check"]["passed"])
            self.assertNotIn(fake_sk, (run_dir / "manifest.json").read_text(encoding="utf-8"))


class TestGates(unittest.TestCase):
    def test_gate2_and_gate3_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run-gate"
            run_dir.mkdir(parents=True)

            # Missing gate
            ok, data, errs = check_gate(run_dir, 2)
            self.assertFalse(ok)
            self.assertIsNone(data)
            self.assertTrue(errs)

            # Write pending template
            pending2 = write_gate_template(
                run_dir,
                2,
                {"run_id": "run-gate", "candidate_domains": ["a.com", "b.com"], "pilot_per_station_cny": 20},
            )
            self.assertTrue(pending2.is_file())
            ok, _, errs = check_gate(run_dir, 2)
            self.assertFalse(ok)
            self.assertIn("pending", errs[0].lower())

            # Sign Gate 2 with invalid budget & valid approval
            g2_path = run_dir / "gates" / "gate-2.yaml"
            g2_path.write_text(
                "approved: true\napprover: alice\napproved_at: 2026-12-11T04:00:00Z\n"
                "authorized_pilot_budget_cny: 0\napproved_domains: []\n",
                encoding="utf-8",
            )
            ok, _, errs = check_gate(run_dir, 2)
            self.assertFalse(ok)
            self.assertGreaterEqual(len(errs), 2)

            g2_path.write_text(
                "approved: true\napprover: alice\napproved_at: 2026-12-11T04:00:00Z\n"
                "authorized_pilot_budget_cny: 40\napproved_domains:\n  - a.com\n  - b.com\n",
                encoding="utf-8",
            )
            ok, g2_data, errs = check_gate(run_dir, 2)
            self.assertTrue(ok, errs)
            self.assertEqual(g2_data["approved_domains"], ["a.com", "b.com"])

            # Gate 3 template + JSON sign-off
            pending3 = write_gate_template(
                run_dir,
                3,
                {"run_id": "run-gate", "approved_portfolio_domains": ["a.com", "b.com"]},
            )
            self.assertTrue(pending3.is_file())
            g3_json = run_dir / "gates" / "gate-3.json"
            g3_json.write_text(
                json.dumps({
                    "approved": True,
                    "approver": "bob",
                    "approved_at": "2026-12-11T05:00:00Z",
                    "approved_portfolio_domains": ["a.com", "b.com"],
                }),
                encoding="utf-8",
            )
            ok3, g3_data, errs3 = check_gate(run_dir, 3)
            self.assertTrue(ok3, errs3)
            self.assertEqual(g3_data["approver"], "bob")

            # Check static templates parse cleanly
            for tpl_name in ("gate-2-template.yaml", "gate-3-template.yaml"):
                tpl = DEFAULT_REPO_ROOT / "procurement" / "templates" / tpl_name
                parsed = _parse_yaml_lite(tpl.read_text(encoding="utf-8-sig"))
                self.assertIsInstance(parsed, dict)
                self.assertFalse(parsed["approved"])


if __name__ == "__main__":
    unittest.main()

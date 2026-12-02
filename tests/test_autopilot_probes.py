"""Tests for autopilot top-rank authenticity probes, confirmation re-probes, low-balance isolation, and verification bridging."""
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import probes as PR  # noqa: E402
import verifications as V  # noqa: E402


def _cfg_file(tmp: Path, cap: int = 100) -> Path:
    p = tmp / "targets.json"
    p.write_text(json.dumps({
        "daily_call_cap": cap,
        "targets": [{
            "domain": "top1.relay.test",
            "base_url": "https://top1.relay.test/v1",
            "api_key": "sk-sentinel-test",
            "routes": [
                {"canonical": "claude-sonnet-5-5", "model": "claude-sonnet-5-5", "protocol": "anthropic"},
            ],
        }],
    }), encoding="utf-8")
    return p


def _fake_suite_report(checks: list[str], *, ok: bool = True, fail_check: str | None = None,
                       tamper: bool = False, fail_fast: str | None = None, http_status: int | None = None) -> dict:
    results = []
    for c in checks:
        if fail_fast:
            ev = {"error": fail_fast}
            if http_status is not None:
                ev["http_status"] = http_status
            results.append({"id": c, "status": "fail", "evidence": ev})
        elif tamper and c == "thinking":
            results.append({"id": c, "status": "fail", "evidence": {"tamper_result": "accepted"}})
        elif fail_check == c or not ok:
            results.append({"id": c, "status": "fail", "evidence": {"detail": "mismatch"}})
        else:
            results.append({"id": c, "status": "pass", "evidence": {}})
    return {
        "seed": 42,
        "tier": "custom",
        "checks": checks,
        "upstream_calls": len(checks),
        "fail_fast": fail_fast,
        **PR.VM.summarize(results),
        "results": results,
    }


class AutopilotProbesTests(unittest.TestCase):
    def test_classify_probe_error_separates_low_balance_and_transient(self):
        self.assertEqual(PR.classify_probe_error(402, "payment required"), "low_balance")
        self.assertEqual(PR.classify_probe_error(400, "insufficient_quota: 余额不足"), "low_balance")
        self.assertEqual(PR.classify_probe_error(403, "Insufficient user quota, remaining quota: -0.002"), "low_balance")
        self.assertEqual(PR.classify_probe_error(429, "rate limit exceeded"), "transient")
        self.assertEqual(PR.classify_probe_error(503, "upstream error"), "transient")
        self.assertEqual(PR.classify_probe_error(None, "request timed out"), "transient")
        self.assertIsNone(PR.classify_probe_error(200, "model mismatch"))

    def test_suite_record_does_not_poison_fidelity_on_low_balance_or_503_or_403_fail_fast(self):
        rep402 = _fake_suite_report(["fingerprint", "thinking", "tool", "cache"],
                                    fail_fast="HTTP 402 insufficient_quota", http_status=402)
        rec402 = PR.suite_record("auth", rep402)
        self.assertFalse(rec402["ok"])
        self.assertTrue(rec402.get("low_balance"))
        self.assertNotIn("auth_pass", rec402)

        rep503 = _fake_suite_report(["iq_trace", "iq_logic", "iq_constraints"],
                                    fail_fast="HTTP 503 service unavailable", http_status=503)
        rec503 = PR.suite_record("iq", rep503)
        self.assertFalse(rec503["ok"])
        self.assertTrue(rec503.get("transient_error"))
        self.assertNotIn("iq_pass", rec503)

        rep403 = _fake_suite_report(["fingerprint"],
                                    fail_fast="指纹探测 HTTP 403：Key / URL / 模型不可用，已跳过其余 3 项以免浪费 token", http_status=403)
        rec403 = PR.suite_record("auth", rep403)
        self.assertFalse(rec403["ok"])
        self.assertNotIn("auth_pass", rec403)

    def test_confirm_reprobe_recovers_flaky_and_confirms_real_downgrade(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _cfg_file(tmp)
            calls_seen: list[object] = []

            # Case 1: first IQ call fails, fresh-seed retry passes -> flaky_recovered
            outcomes = [
                _fake_suite_report(["iq_trace", "iq_logic", "iq_constraints"], fail_check="iq_logic"),
                _fake_suite_report(["iq_trace", "iq_logic", "iq_constraints"], ok=True),
            ]

            def fake_run_suite(base, key, model, protocol="auto", checks=None, tier=None, seed=None, context_tokens=None):
                calls_seen.append(seed)
                return outcomes.pop(0)

            orig = PR.VM.run_suite
            PR.VM.run_suite = fake_run_suite
            try:
                recs = PR.run_probes(cfg, "iq", runs_dir=tmp / "runs1", confirm_failures=True, confirm_delay=0.0)
            finally:
                PR.VM.run_suite = orig

            self.assertEqual(len(calls_seen), 2)
            self.assertIsNotNone(calls_seen[1])  # fresh random seed on confirmation retry
            self.assertTrue(recs[0]["iq_pass"])
            self.assertTrue(recs[0].get("flaky_recovered"))
            self.assertEqual(recs[0].get("confirm_reprobe"), "recovered")
            self.assertEqual(recs[0]["calls"], 6)

            # Case 2: both IQ calls fail -> confirmed_failure
            outcomes2 = [
                _fake_suite_report(["iq_trace", "iq_logic", "iq_constraints"], fail_check="iq_trace"),
                _fake_suite_report(["iq_trace", "iq_logic", "iq_constraints"], fail_check="iq_constraints"),
            ]
            PR.VM.run_suite = lambda *a, **kw: outcomes2.pop(0)
            try:
                recs2 = PR.run_probes(cfg, "iq", runs_dir=tmp / "runs2", confirm_failures=True, confirm_delay=0.0)
            finally:
                PR.VM.run_suite = orig
            self.assertFalse(recs2[0]["iq_pass"])
            self.assertTrue(recs2[0].get("confirmed_failure"))
            self.assertEqual(recs2[0].get("confirm_reprobe"), "confirmed")

            # Case 3: tampered signature accepted -> immediate veto without retry
            seen3 = []
            def fake_tamper(*a, **kw):
                seen3.append(1)
                return _fake_suite_report(["fingerprint", "thinking", "tool", "cache"], tamper=True)

            PR.VM.run_suite = fake_tamper
            try:
                recs3 = PR.run_probes(cfg, "auth", runs_dir=tmp / "runs3", confirm_failures=True, confirm_delay=0.0)
            finally:
                PR.VM.run_suite = orig
            self.assertEqual(len(seen3), 1)
            self.assertTrue(recs3[0]["tamper_accepted"])
            self.assertTrue(recs3[0].get("confirmed_failure"))
            self.assertEqual(recs3[0].get("confirm_reprobe"), "tamper_immediate")

    def test_aggregate_low_balance_alert_and_fidelity_isolation(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            runs = tmp / "runs"
            runs.mkdir()
            now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
            rows = [
                {"ts": "2026-12-01T10:00:00+00:00", "domain": "wallet.empty", "canonical": "gpt-6.1-sol", "mode": "auth", "ok": True, "auth_pass": True, "tamper_accepted": False},
                {"ts": "2026-12-02T10:00:00+00:00", "domain": "wallet.empty", "canonical": "gpt-6.1-sol", "mode": "auth", "ok": False, "low_balance": True, "auth_pass": False, "tamper_accepted": False},
                {"ts": "2026-12-02T08:00:00+00:00", "domain": "wallet.refilled", "canonical": "gpt-6.1-sol", "mode": "check", "ok": False, "low_balance": True},
                {"ts": "2026-12-02T11:00:00+00:00", "domain": "wallet.refilled", "canonical": "gpt-6.1-sol", "mode": "check", "ok": True},
            ]
            (runs / "2026-12-02.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
            doc = PR.aggregate_runs(runs, tmp / "probes.json", window_days=7, now=now)
            we = doc["stations"]["wallet.empty"]
            wr = doc["stations"]["wallet.refilled"]
            self.assertTrue(we["low_balance_alert"])
            self.assertEqual(we["low_balance_count"], 1)
            # Low-balance record excluded from fidelity so auth_pass_rate stays 1.0!
            self.assertEqual(we["auth_pass_rate"], 1.0)
            self.assertFalse(we["downgrade_alert"])
            # Refilled wallet recovered after low_balance -> alert cleared
            self.assertFalse(wr["low_balance_alert"])

    def test_import_self_probes_maps_stage2_authentic_billing_and_skips_empty_wallet(self):
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            probes_doc = {
                "generated_at": "2026-12-02T12:00:00+00:00",
                "window_days": 7,
                "stations": {
                    "gold.relay": {
                        "total_samples": 24, "ok_samples": 24, "success_rate": 1.0,
                        "auth_pass_rate": 1.0, "iq_pass_rate": 1.0, "context_pass_rate": 1.0,
                        "tamper_accepted_count": 0, "downgrade_alert": False, "passed_stage2": True,
                        "verified_tier": "L3", "last_probed_at": "2026-12-02T11:00:00+00:00",
                    },
                    "tamper.relay": {
                        "total_samples": 4, "ok_samples": 4, "success_rate": 1.0,
                        "auth_pass_rate": 0.0, "tamper_accepted_count": 1, "downgrade_alert": True,
                        "verified_tier": "L0", "last_probed_at": "2026-12-02T11:00:00+00:00",
                    },
                    "trunc.relay": {
                        "total_samples": 6, "ok_samples": 6, "success_rate": 1.0,
                        "auth_pass_rate": 1.0, "iq_pass_rate": 1.0, "context_pass_rate": 0.25,
                        "tamper_accepted_count": 0, "downgrade_alert": False,
                        "verified_tier": "L2", "last_probed_at": "2026-12-02T11:00:00+00:00",
                    },
                    "overcharge.relay": {
                        "total_samples": 8, "ok_samples": 8, "success_rate": 1.0,
                        "billing_drift_pct": 65.0, "billing_samples": 3, "tamper_accepted_count": 0,
                        "verified_tier": "L0", "last_probed_at": "2026-12-02T11:00:00+00:00",
                    },
                    "emptywallet.relay": {
                        "total_samples": 3, "ok_samples": 0, "success_rate": 0.0,
                        "low_balance_alert": True, "tamper_accepted_count": 0,
                        "verified_tier": "L0", "last_probed_at": "2026-12-02T11:00:00+00:00",
                    },
                },
            }
            (data_dir / "probes.json").write_text(json.dumps(probes_doc), encoding="utf-8")
            evs = V.import_self_probes(data_dir)
            by_dom = {e["domain"]: e for e in evs}
            self.assertEqual(by_dom["gold.relay"]["verdict"], "authentic")
            self.assertEqual(by_dom["tamper.relay"]["verdict"], "fake")
            self.assertEqual(by_dom["trunc.relay"]["verdict"], "downgraded")
            self.assertEqual(by_dom["overcharge.relay"]["verdict"], "fake")
            self.assertNotIn("emptywallet.relay", by_dom)

    def test_sync_probe_targets_preserves_manual_and_never_leaks_keys(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            dist_dir = root / "dist"
            data_dir.mkdir()
            dist_dir.mkdir()
            (dist_dir / "station-index.json").write_text(json.dumps({
                "rows": [{"d": "manual.top"}, {"d": "open.two"}, {"d": "missing.three"}]
            }), encoding="utf-8")
            (data_dir / "probe-keys.local.json").write_text(json.dumps({
                "manual.top": {"api_key": "sk-auto-should-not-overwrite", "quota": 50000, "tested_model": "gpt-4o-mini"},
                "open.two": {"api_key": "sk-secret-open-two", "base_url": "https://open.two", "quota": 50000, "tested_model": "deepseek-chat"},
                "zero.empty": {"api_key": "sk-zero", "quota": 0, "tested_model": "gpt-4o-mini"},
            }), encoding="utf-8")
            out_file = data_dir / "probe-targets.local.json"
            out_file.write_text(json.dumps({
                "targets": [{
                    "domain": "manual.top",
                    "enabled": True,
                    "base_url": "https://manual.top/v1",
                    "api_key": "sk-manual-gold",
                    "routes": [{"canonical": "claude-sonnet-5-5", "model": "claude-sonnet-5-5", "protocol": "anthropic"}],
                }]
            }), encoding="utf-8")

            rep = PR.sync_probe_targets(data_dir, out_file, top_n=3)
            rep_json = json.dumps(rep, ensure_ascii=False)
            self.assertNotIn("sk-manual-gold", rep_json)
            self.assertNotIn("sk-secret-open-two", rep_json)
            self.assertEqual(rep["manual_preserved"], 1)
            self.assertEqual(rep["auto_synced"], 1)
            self.assertEqual(rep["top_covered"], 2)
            self.assertEqual([g["domain"] for g in rep["top_gaps_sample"]], ["missing.three"])

            written = json.loads(out_file.read_text(encoding="utf-8"))
            by_d = {t["domain"]: t for t in written["targets"]}
            self.assertEqual(by_d["manual.top"]["api_key"], "sk-manual-gold")
            self.assertEqual(by_d["open.two"]["base_url"], "https://open.two/v1")
            self.assertNotIn("zero.empty", by_d)


if __name__ == "__main__":
    unittest.main()

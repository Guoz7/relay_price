"""Unit tests for Stage 3 (Benchmark + Bill X-Ray), Stage 4 (Portfolio), and De-identified Feedback."""

from __future__ import annotations

import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from procurement.feedback.deidentify import ALLOWED_FEEDBACK_KEYS, export_deidentified_feedback
from procurement.lib.loader import SnapshotBundle, freeze_inputs
from procurement.lib.manifest import scan_dir_for_secret_leaks
from procurement.stages.stage3_benchmark import ENTERPRISE_BENCHMARK_CASES, run_stage3_benchmark
from procurement.stages.stage3_bill_xray import reconcile_bill_xray
from procurement.stages.stage4_portfolio import check_heterogeneity, run_stage4_portfolio, secret_placeholder_for_domain


def _make_station(
    domain: str,
    cluster_id: str | None,
    ip: str,
    asn: int,
    cdn: str = "",
    server: str = "nginx",
    peers: list[str] | None = None,
) -> dict:
    return {
        "domain": domain,
        "name": domain,
        "grade": "A",
        "score": 85.0,
        "status": "active",
        "is_flagged": False,
        "uptime30d": 99.5,
        "median_ms": 420.0,
        "hb_strip": [],
        "traffic_rank": 10000,
        "domain_age_days": 500,
        "model_count": 20,
        "group_count": 2,
        "has_free": False,
        "topup_price": 1.0,
        "verif_level": "L2",
        "rate_flag": "VERIFIED",
        "rate_grade": "L-A",
        "rate_extracted": 1.0,
        "rate_evidence": "verified",
        "trial_grade": "LOW_ENTRY",
        "min_topup_cny": 10.0,
        "pay_methods": ["alipay"],
        "support_grade": "FULL",
        "support_summary": "24/7",
        "channel_tags": [],
        "groups": [{"group": "default", "ratio": 1.0}],
        "owner_cluster_id": cluster_id,
        "cluster_size": 2 if peers else 1,
        "cluster_peers": peers or [],
        "cluster_signals": [],
        "infra": {
            "ip": ip,
            "asn": asn,
            "cdn": cdn,
            "server": server,
            "protocols": {"openai": True, "responses": True, "anthropic": True},
        },
        "deep": {},
        "changes_30d": [],
        "config_changes": [],
    }


def _make_quote(domain: str, input_cny: float, output_cny: float, cache_cny: float = 0.01) -> dict:
    return {
        "domain": domain,
        "group_name": "default",
        "group_ratio": 1.0,
        "lane": "standard",
        "kind": "token",
        "input_cny": input_cny,
        "output_cny": output_cny,
        "cache_cny": cache_cny,
        "call_cny": None,
        "monthly_cny": None,
        "is_free": False,
        "raw_model_name": "deepseek-v4.1-flash",
        "raw_model_alias_mismatch": False,
        "default_group_available": True,
        "protocols": ["openai", "responses"],
    }


def _setup_run_dir(
    tmp: Path,
    stations: dict[str, dict],
    quotes: list[dict],
    candidates: list[dict],
) -> Path:
    run_dir = tmp / "run-test-001"
    (run_dir / "stage-0").mkdir(parents=True, exist_ok=True)
    (run_dir / "stage-1").mkdir(parents=True, exist_ok=True)
    (run_dir / "gates").mkdir(parents=True, exist_ok=True)

    rfq = {
        "title": "Enterprise Test RFQ",
        "models": [
            {
                "slug": "deepseek-v4.1-flash",
                "required": True,
                "monthly_input_m": 10.0,
                "monthly_output_m": 5.0,
                "monthly_cache_m": 2.0,
            }
        ],
        "budget": {"monthly_cap_cny": 5000.0, "pilot_per_station_cny": 20.0},
        "portfolio": {"primary_count": 1, "hot_backup_count": 1, "require_heterogeneous": True},
    }
    (run_dir / "stage-0" / "rfq-spec.json").write_text(json.dumps(rfq), encoding="utf-8")

    bundle = SnapshotBundle(
        data_version="test-v1.1",
        updated_at="2026-12-11T00:00:00Z",
        stations=stations,
        market_quotes={"deepseek-v4.1-flash": quotes},
        official_prices={
            "models": {
                "deepseek-v4.1-flash": {
                    "currency": "CNY",
                    "in_cny": 1.0,
                    "out_cny": 4.0,
                    "cache_cny": 0.02,
                }
            }
        },
        source_hashes={},
    )
    freeze_inputs(bundle, run_dir, ["deepseek-v4.1-flash"])

    cand_doc = {
        "run_id": "run-test-001",
        "data_version": "test-v1.1",
        "input_pool_size": len(stations),
        "shortlist_count": len(candidates),
        "elimination_summary": {},
        "candidates": candidates,
    }
    (run_dir / "stage-1" / "candidate-list.json").write_text(json.dumps(cand_doc), encoding="utf-8")
    return run_dir


def _sign_gate2(run_dir: Path, approved_domains: list[str], budget: float = 50.0) -> None:
    gate2 = {
        "gate": 2,
        "approved": True,
        "approver": "alice.ops",
        "approved_at": "2026-12-11T04:00:00Z",
        "authorized_pilot_budget_cny": budget,
        "approved_domains": approved_domains,
    }
    (run_dir / "gates" / "gate-2.json").write_text(json.dumps(gate2), encoding="utf-8")


def _sign_gate3(run_dir: Path, portfolio_domains: list[str]) -> None:
    gate3 = {
        "gate": 3,
        "approved": True,
        "approver": "bob.cfo",
        "approved_at": "2026-12-11T05:00:00Z",
        "approved_portfolio_domains": portfolio_domains,
    }
    (run_dir / "gates" / "gate-3.json").write_text(json.dumps(gate3), encoding="utf-8")


class TestStage3Benchmark(unittest.TestCase):
    def test_benchmark_cases_cap_and_gate2_block(self) -> None:
        self.assertEqual(len(ENTERPRISE_BENCHMARK_CASES), 5)
        for case in ENTERPRISE_BENCHMARK_CASES:
            self.assertLessEqual(case["max_tokens"], 64)

        with tempfile.TemporaryDirectory() as td:
            run_dir = _setup_run_dir(
                Path(td),
                {"alpha.example.com": _make_station("alpha.example.com", "c1", "1.1.1.1", 1001)},
                [_make_quote("alpha.example.com", 0.5, 2.0)],
                [{"domain": "alpha.example.com", "enterprise_score": 90.0}],
            )
            with self.assertRaises(PermissionError):
                run_stage3_benchmark(run_dir, dry_run=True)

            # Unsigned gate-2 with approved=False must also block
            (run_dir / "gates" / "gate-2.json").write_text(
                json.dumps({"approved": False, "approver": "x", "approved_at": "2026-12-11"}),
                encoding="utf-8",
            )
            with self.assertRaises(PermissionError):
                run_stage3_benchmark(run_dir, dry_run=True)

    def test_dry_run_and_secret_redaction_and_budget_breaker(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            run_dir = _setup_run_dir(
                tmp,
                {
                    "alpha.example.com": _make_station("alpha.example.com", "c1", "1.1.1.1", 1001),
                    "beta.example.com": _make_station("beta.example.com", "c2", "2.2.2.2", 1002),
                },
                [_make_quote("alpha.example.com", 0.5, 2.0), _make_quote("beta.example.com", 0.6, 2.2)],
                [{"domain": "alpha.example.com", "enterprise_score": 90.0}],
            )
            _sign_gate2(run_dir, ["alpha.example.com"], budget=20.0)

            secret_key = "sk-SUPERSECRETKEY1234567890ABCDEF"
            secrets_path = tmp / "secrets.json"
            secrets_path.write_text(
                json.dumps(
                    {
                        "targets": [
                            {
                                "domain": "alpha.example.com",
                                "base_url": "https://alpha.example.com/v1",
                                "api_key": secret_key,
                            },
                            {
                                "domain": "unapproved.example.com",
                                "base_url": "https://unapproved.example.com/v1",
                                "api_key": "sk-UNAPPROVED999999999999",
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )

            res = run_stage3_benchmark(run_dir, secrets_config_path=secrets_path, dry_run=True)
            self.assertTrue(res["dry_run"])
            self.assertEqual(res["tested_domains"], ["alpha.example.com"])
            self.assertIn("unapproved.example.com", res["skipped_unapproved_domains"])

            bm_text = (run_dir / "stage-3" / "benchmark-alpha.example.com.json").read_text(encoding="utf-8")
            self.assertNotIn(secret_key, bm_text)
            self.assertNotRegex(bm_text, r"\bsk-[A-Za-z0-9_-]{12,}")

            # Budget circuit breaker trips when authorized budget is too small
            _sign_gate2(run_dir, ["alpha.example.com"], budget=0.001)
            tripped = run_stage3_benchmark(run_dir, secrets_config_path=secrets_path, dry_run=True)
            self.assertTrue(tripped["budget_summary"]["circuit_breaker_triggered"])

    def test_live_probe_odys_chat_swallow_temp400_and_redaction(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            run_dir = _setup_run_dir(
                tmp,
                {"odys-like.example.com": _make_station("odys-like.example.com", "c1", "1.1.1.1", 1001)},
                [_make_quote("odys-like.example.com", 0.5, 2.0)],
                [{"domain": "odys-like.example.com", "enterprise_score": 88.0}],
            )
            _sign_gate2(run_dir, ["odys-like.example.com"], budget=20.0)

            leaked_key = "sk-LIVETESTSECRETKEY9876543210XYZ"
            secrets_path = tmp / "secrets-live.json"
            secrets_path.write_text(
                json.dumps(
                    {
                        "targets": [
                            {
                                "domain": "odys-like.example.com",
                                "base_url": "https://odys-like.example.com/v1",
                                "api_key": leaked_key,
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )

            seen_payloads: list[tuple[str, dict]] = []

            def fake_http(url: str, headers: dict, payload: dict, timeout: float = 30.0):
                seen_payloads.append((url, payload))
                if url.endswith("/responses"):
                    return 200, {"output": [{"type": "function_call", "name": "get_exchange_rate"}]}, 55.0
                if "temperature" in payload:
                    # Echo secret inside error to prove redaction scrubs upstream error strings
                    return 400, {"error": f"non-default temperature rejected for Bearer {leaked_key}"}, 45.0
                if "tools" in payload:
                    # Simulate Odys bug: finish_reason=stop with empty content and no tool_calls
                    return 200, {"choices": [{"finish_reason": "stop", "message": {"content": "", "tool_calls": []}}]}, 60.0
                if len(payload.get("messages", [])) == 2 and "R-002" in payload["messages"][1]["content"]:
                    return 200, {"usage": {"prompt_tokens": 1300, "prompt_tokens_details": {"cached_tokens": 1024}}}, 40.0
                return 200, {"model": payload["model"], "choices": [{"message": {"content": "OK"}}]}, 50.0

            with mock.patch("procurement.stages.stage3_benchmark._http_post_json", side_effect=fake_http):
                res = run_stage3_benchmark(run_dir, secrets_config_path=secrets_path, dry_run=False)

            dom_res = res["results_by_domain"]["odys-like.example.com"]
            self.assertFalse(dom_res["dry_run"])
            self.assertTrue(dom_res["chat_swallowed_tools_detected"])
            cases = {c["case_id"]: c for c in dom_res["cases"]}
            self.assertTrue(cases["tool_calling_anti_empty"]["chat_swallowed_tools"])
            self.assertTrue(cases["tool_calling_anti_empty"]["recommend_responses_routing"])
            self.assertTrue(cases["prompt_cache_hit"]["cache_hit"])
            self.assertEqual(cases["prompt_cache_hit"]["cached_tokens"], 1024)
            self.assertTrue(cases["non_default_param_boundary"]["rejected_non_default_temperature"])
            self.assertFalse(cases["non_default_param_boundary"]["param_stripped"])
            self.assertEqual(cases["mini_concurrency_stability"]["total_count"], 3)
            self.assertIsNotNone(cases["mini_concurrency_stability"]["p95_ms"])

            # Verify temperature=0.3 was actually sent (never stripped)
            temp_calls = [p for _, p in seen_payloads if "temperature" in p]
            self.assertEqual(len(temp_calls), 1)
            self.assertEqual(temp_calls[0]["temperature"], 0.3)

            # Verify zero secret leakage across all files in stage-3 (and manifest secret scanner passes)
            for artifact in (run_dir / "stage-3").rglob("*"):
                if artifact.is_file():
                    txt = artifact.read_text(encoding="utf-8")
                    self.assertNotIn(leaked_key, txt)
                    self.assertIsNone(re.search(r"\bsk-[A-Za-z0-9_-]{12,}", txt))
            self.assertEqual(scan_dir_for_secret_leaks(run_dir, extra_secrets={leaked_key}), [])


class TestStage3BillXRay(unittest.TestCase):
    def test_tri_match_missing_fails(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            run_dir = Path(td)
            res = reconcile_bill_xray(
                run_dir,
                "alpha.example.com",
                {
                    "actual_topup_cny": 10.0,
                    "credited_usd_or_quota": 10.0,
                    "effective_fx_cny_per_usd": 1.0,
                    "pre_probe_balance_raw": 10.0,
                    "post_probe_balance_raw": 8.0,
                    "observed_usage": {"prompt_tokens": 1_000_000, "completion_tokens": 250_000, "cached_tokens": 0},
                    "quoted_rates_cny_per_m": {"input": 1.0, "output": 4.0, "cache": 0.02},
                    "tri_match_hashes": {"pre_topup_shot_sha256": "aaa111222333"},
                    "balance_api_verified": False,
                },
            )
            self.assertEqual(res["tri_match_status"], "UNVERIFIED_EVIDENCE")
            self.assertEqual(res["verdict"], "FAIL")

    def test_api_flag_cannot_replace_distinct_sha256_documents(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            for digests in [(), ("a"*64, "b"*64, "z"*64), ("a"*64, "b"*64, "A"*64)]:
                from procurement.stages.stage3_bill_xray import REQUIRED_TRI_MATCH_KEYS
                result = reconcile_bill_xray(Path(td), "audit.test", {
                    "balance_api_verified": True,
                    "tri_match_hashes": dict(zip(REQUIRED_TRI_MATCH_KEYS, digests)),
                    "pre_probe_balance_raw": 2, "post_probe_balance_raw": 1,
                    "effective_fx_cny_per_usd": 1,
                    "observed_usage": {"prompt_tokens": 1_000_000},
                    "quoted_rates_cny_per_m": {"input": 1},
                })
                self.assertEqual(result["verdict"], "FAIL")
                self.assertFalse(result["tri_match_complete"])

    def test_drift_thresholds_and_small_sample_warning(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            run_dir = Path(td)
            hashes = {
                "pre_topup_shot_sha256": "a" * 64,
                "payment_receipt_sha256": "b" * 64,
                "post_probe_shot_sha256": "c" * 64,
            }
            # 1) PASS (drift 5%, >= 1 CNY so no small sample warning)
            pass_res = reconcile_bill_xray(
                run_dir,
                "pass.example.com",
                {
                    "actual_topup_cny": 10.0,
                    "credited_usd_or_quota": 10.0,
                    "effective_fx_cny_per_usd": 1.0,
                    "pre_probe_balance_raw": 10.0,
                    "post_probe_balance_raw": 7.9,
                    "observed_usage": {"prompt_tokens": 1_000_000, "completion_tokens": 250_000, "cached_tokens": 0},
                    "quoted_rates_cny_per_m": {"input": 1.0, "output": 4.0, "cache": 0.02},
                    "tri_match_hashes": hashes,
                },
            )
            self.assertEqual(pass_res["verdict"], "PASS")
            self.assertEqual(pass_res["drift_pct"], 5.0)
            self.assertFalse(pass_res["small_sample_extrapolation_warning"])

            # 2) CONDITIONAL (drift 25%) + small sample warning (< 1 CNY)
            cond_res = reconcile_bill_xray(
                run_dir,
                "cond.example.com",
                {
                    "actual_topup_cny": 10.0,
                    "credited_usd_or_quota": 10.0,
                    "effective_fx_cny_per_usd": 1.0,
                    "pre_probe_balance_raw": 1.0,
                    "post_probe_balance_raw": 0.75,
                    "observed_usage": {"prompt_tokens": 100_000, "completion_tokens": 25_000, "cached_tokens": 0},
                    "quoted_rates_cny_per_m": {"input": 1.0, "output": 4.0, "cache": 0.02},
                    "balance_api_verified": True,
                    "tri_match_hashes": hashes,
                },
            )
            self.assertEqual(cond_res["verdict"], "CONDITIONAL")
            self.assertEqual(cond_res["drift_pct"], 25.0)
            self.assertTrue(cond_res["small_sample_extrapolation_warning"])
            self.assertIn("小样本外推", cond_res["small_sample_warning_note"])

            # 3) FAIL (drift 50% > 30%)
            fail_res = reconcile_bill_xray(
                run_dir,
                "fail.example.com",
                {
                    "actual_topup_cny": 10.0,
                    "credited_usd_or_quota": 10.0,
                    "effective_fx_cny_per_usd": 1.0,
                    "pre_probe_balance_raw": 10.0,
                    "post_probe_balance_raw": 7.0,
                    "observed_usage": {"prompt_tokens": 1_000_000, "completion_tokens": 250_000, "cached_tokens": 0},
                    "quoted_rates_cny_per_m": {"input": 1.0, "output": 4.0, "cache": 0.02},
                    "tri_match_hashes": hashes,
                },
            )
            self.assertEqual(fail_res["verdict"], "FAIL")
            self.assertEqual(fail_res["drift_pct"], 50.0)
            self.assertTrue((run_dir / "stage-3" / "acceptance-summary.json").is_file())
            self.assertTrue((run_dir / "gates" / "gate-3-pending.yaml").is_file())


class TestStage4PortfolioAndFeedback(unittest.TestCase):
    def test_heterogeneous_backup_rejects_same_cluster_and_same_ip(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            stations = {
                "p1.example.com": _make_station("p1.example.com", "cluster-A", "10.0.0.1", 45102, "aliyun"),
                "same-cluster.example.com": _make_station("same-cluster.example.com", "cluster-A", "10.0.0.2", 13335, "cf"),
                "same-ip.example.com": _make_station("same-ip.example.com", "cluster-B", "10.0.0.1", 13335, "cf"),
                "true-backup.example.com": _make_station("true-backup.example.com", "cluster-C", "20.0.0.9", 16509, "aws"),
            }
            quotes = [
                _make_quote("p1.example.com", 0.5, 2.0),
                _make_quote("same-cluster.example.com", 0.52, 2.05),
                _make_quote("same-ip.example.com", 0.54, 2.1),
                _make_quote("true-backup.example.com", 0.6, 2.4),
            ]
            cands = [
                {"domain": "p1.example.com", "enterprise_score": 95.0},
                {"domain": "same-cluster.example.com", "enterprise_score": 94.0},
                {"domain": "same-ip.example.com", "enterprise_score": 93.0},
                {"domain": "true-backup.example.com", "enterprise_score": 90.0},
            ]
            run_dir = _setup_run_dir(tmp, stations, quotes, cands)

            manifest = run_stage4_portfolio(run_dir, require_gate3=False)
            self.assertTrue(manifest["provisional_pre_pilot"])
            alloc = manifest["allocations"][0]
            self.assertEqual(alloc["primary"]["domain"], "p1.example.com")
            self.assertEqual(alloc["hot_backup"]["domain"], "true-backup.example.com")
            self.assertTrue(alloc["diversity_checks"]["passed"])
            self.assertFalse(alloc["single_point_of_failure_warning"])
            rejected_doms = {r["domain"] for r in alloc["rejected_same_origin_candidates"]}
            self.assertEqual(rejected_doms, {"same-cluster.example.com", "same-ip.example.com"})

            # Check channel-manifest placeholders only (zero real keys)
            ch_doc = json.loads((run_dir / "stage-4" / "channel-manifest.json").read_text(encoding="utf-8"))
            for ch in ch_doc["channels"]:
                self.assertEqual(ch["api_key"], secret_placeholder_for_domain(ch["domain"]))
                self.assertTrue(ch["api_key"].startswith("${SECRET_KEY_"))
            ch_text = (run_dir / "stage-4" / "channel-manifest.json").read_text(encoding="utf-8")
            self.assertNotRegex(ch_text, r"\bsk-[A-Za-z0-9_-]{12,}")
            self.assertEqual(scan_dir_for_secret_leaks(run_dir), [])

    def test_spof_warning_when_only_same_origin_exists(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            stations = {
                "p1.example.com": _make_station("p1.example.com", "cluster-A", "10.0.0.1", 45102),
                "clone.example.com": _make_station("clone.example.com", "cluster-A", "10.0.0.2", 13335),
            }
            quotes = [_make_quote("p1.example.com", 0.5, 2.0), _make_quote("clone.example.com", 0.55, 2.1)]
            cands = [{"domain": "p1.example.com", "enterprise_score": 95.0}, {"domain": "clone.example.com", "enterprise_score": 92.0}]
            run_dir = _setup_run_dir(tmp, stations, quotes, cands)

            manifest = run_stage4_portfolio(run_dir)
            alloc = manifest["allocations"][0]
            self.assertIsNone(alloc["hot_backup"])
            self.assertTrue(alloc["single_point_of_failure_warning"])

    def test_require_gate3_and_deidentified_feedback_allowlist(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            stations = {
                "p1.example.com": _make_station("p1.example.com", "c1", "1.1.1.1", 1001),
                "b1.example.com": _make_station("b1.example.com", "c2", "2.2.2.2", 1002),
            }
            quotes = [_make_quote("p1.example.com", 0.5, 2.0), _make_quote("b1.example.com", 0.6, 2.4)]
            cands = [{"domain": "p1.example.com", "enterprise_score": 95.0}, {"domain": "b1.example.com", "enterprise_score": 90.0}]
            run_dir = _setup_run_dir(tmp, stations, quotes, cands)

            hashes = {
                "pre_topup_shot_sha256": "1" * 64,
                "payment_receipt_sha256": "2" * 64,
                "post_probe_shot_sha256": "3" * 64,
            }
            reconcile_bill_xray(
                run_dir,
                "p1.example.com",
                {
                    "actual_topup_cny": 10.0,
                    "credited_usd_or_quota": 10.0,
                    "effective_fx_cny_per_usd": 1.0,
                    "pre_probe_balance_raw": 10.0,
                    "post_probe_balance_raw": 8.0,
                    "observed_usage": {"prompt_tokens": 1_000_000, "completion_tokens": 250_000, "cached_tokens": 0},
                    "quoted_rates_cny_per_m": {"input": 1.0, "output": 4.0, "cache": 0.02},
                    "tri_match_hashes": hashes,
                },
            )
            reconcile_bill_xray(
                run_dir,
                "b1.example.com",
                {
                    "actual_topup_cny": 10.0,
                    "credited_usd_or_quota": 10.0,
                    "effective_fx_cny_per_usd": 1.0,
                    "pre_probe_balance_raw": 10.0,
                    "post_probe_balance_raw": 8.0,
                    "observed_usage": {"prompt_tokens": 1_000_000, "completion_tokens": 250_000, "cached_tokens": 0},
                    "quoted_rates_cny_per_m": {"input": 1.0, "output": 4.0, "cache": 0.02},
                    "balance_api_verified": False,  # missing tri_match -> FAIL
                },
            )

            with self.assertRaises(PermissionError):
                run_stage4_portfolio(run_dir, require_gate3=True)

            _sign_gate3(run_dir, ["p1.example.com"])
            released = run_stage4_portfolio(run_dir, require_gate3=True)
            self.assertFalse(released["provisional_pre_pilot"])
            self.assertEqual(released["selected_domains"], ["p1.example.com"])

            fb_dir = tmp / "feedback-out"
            out_file = export_deidentified_feedback(run_dir, fb_dir)
            fb_doc = json.loads(out_file.read_text(encoding="utf-8"))
            self.assertEqual(len(fb_doc["records"]), 1)
            rec = fb_doc["records"][0]
            self.assertEqual(tuple(rec.keys()), ALLOWED_FEEDBACK_KEYS)
            self.assertEqual(rec["domain"], "p1.example.com")
            self.assertEqual(rec["verified_topup_cny"], 1.0)
            self.assertEqual(rec["evidence_kind"], "procurement_bill_xray")
            self.assertEqual(rec["grade"], "L-A")

            # Assert zero leaks of private budget, hashes, negotiated quotes, or keys
            raw_fb = out_file.read_text(encoding="utf-8")
            for forbidden in ("monthly_cap_cny", "enterprise_score", "quoted_rates", "tri_match", "1" * 64, "sk-"):
                self.assertNotIn(forbidden, raw_fb)

            # Assert protected _internal_snap write is blocked
            with self.assertRaises(ValueError):
                export_deidentified_feedback(run_dir, tmp / "_internal_snap")

    def test_heterogeneity_helper_direct(self) -> None:
        a = _make_station("a.com", "c1", "1.2.3.4", 100, "aliyun", "nginx")
        b = _make_station("b.com", "c2", "5.6.7.8", 200, "aws", "caddy")
        c = _make_station("c.com", None, "9.9.9.9", 300, peers=["a.com"])
        self.assertTrue(check_heterogeneity(a, b)["passed"])
        self.assertFalse(check_heterogeneity(a, c)["cluster_distinct"])
        self.assertFalse(check_heterogeneity(a, c)["passed"])


if __name__ == "__main__":
    unittest.main()

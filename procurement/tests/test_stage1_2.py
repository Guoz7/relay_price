"""Unit tests for Stage 0 (RFQ + freeze), Stage 1 (shortlist + dedup + replay), and Stage 2 (offline DD)."""
from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from procurement.lib.gate import check_gate
from procurement.lib.loader import DEFAULT_REPO_ROOT, SnapshotBundle
from procurement.lib.manifest import sha256_file
from procurement.stages.stage0_rfq import run_stage0
from procurement.stages.stage1_shortlist import ELIMINATION_PRIORITY, run_stage1
from procurement.stages.stage2_dd import run_stage2, safe_domain_slug


def _make_station(domain: str, **overrides: object) -> dict:
    base: dict = {
        "domain": domain,
        "name": domain,
        "grade": "A",
        "score": 90.0,
        "status": "active",
        "is_flagged": False,
        "flag_reason": None,
        "uptime30d": 99.6,
        "median_ms": 220.0,
        "p90_ms": 450.0,
        "hb_strip": "oooooooooooo",
        "traffic_rank": 40_000,
        "domain_age_days": 540,
        "stability_score": 98,
        "model_count": 40,
        "group_count": 3,
        "has_free": False,
        "has_web_chat": True,
        "has_caveat_groups": False,
        "has_anthropic": True,
        "topup_price": 1.0,
        "verif_level": "L2+",
        "verif_tps": 60.0,
        "verif_ttft_ms": 380.0,
        "verif_cache_rate": 0.8,
        "rate_flag": "VERIFIED",
        "rate_grade": "L-A",
        "rate_extracted": 1.0,
        "rate_evidence": "verified topup 1:1",
        "rate_expired": False,
        "trial_grade": "LOW_ENTRY",
        "min_topup_cny": 10.0,
        "pay_methods": ["alipay", "wechat"],
        "support_grade": "FULL",
        "support_summary": "7x12 online + invoice",
        "channel_tags": ["official_direct"],
        "groups": [{"group": "default", "ratio": 1.0, "channel_tags": [], "desc": "standard"}],
        "owner_cluster_id": None,
        "cluster_size": 1,
        "cluster_peers": [],
        "cluster_signals": [],
        "infra": {
            "ip": "1.2.3.4",
            "asn": 45102,
            "asnOrg": "Alibaba Cloud",
            "cdn": "阿里云",
            "isCdn": False,
            "country": "CN",
            "countryLabel": "中国大陆",
            "server": "nginx",
            "tlsValid": True,
            "tlsIssuer": "Let's Encrypt",
            "tlsExp": "2027-06-01",
            "tlsDays": 90,
            "h3": True,
            "cors": True,
            "protocols": {"responses": True, "anthropic": True, "gemini": True},
        },
        "deep": {
            "system": "new-api",
            "site_name": domain,
            "contact_info": "support@" + domain,
            "doc_url": f"https://{domain}/docs",
            "policy_tags": ["支持发票"],
            "registration_enabled": True,
            "turnstile_enabled": False,
        },
        "changes_30d": [],
        "config_changes": [],
        "gate1_policy": "OPEN",
        "gate1_detail": "200 OK",
        "registration_enabled": True,
        "email_verify": True,
        "turnstile": False,
        "status_page_url": f"https://status.{domain}",
        "system_label": "new-api",
        "notice_excerpt": "1:1 CNY billing",
        "contact_badges": ["工单"],
    }
    for k, v in overrides.items():
        if k == "infra" and isinstance(v, dict):
            merged_infra = dict(base["infra"])
            merged_infra.update(v)
            base["infra"] = merged_infra
        elif k == "deep" and isinstance(v, dict):
            merged_deep = dict(base["deep"])
            merged_deep.update(v)
            base["deep"] = merged_deep
        else:
            base[k] = v
    return base


def _make_quote(domain: str, **overrides: object) -> dict:
    base: dict = {
        "domain": domain,
        "group_name": "default",
        "group_ratio": 0.4,
        "lane": "standard",
        "kind": "token",
        "input_cny": 6.0,
        "output_cny": 30.0,
        "cache_cny": 0.6,
        "call_cny": None,
        "monthly_cny": 25.0,
        "savings_pct": 60.0,
        "is_free": False,
        "raw_model_name": "gpt-6.1-sol",
        "raw_model_alias_mismatch": False,
        "default_group_available": True,
        "protocols": ["openai", "responses", "anthropic"],
        "channel_tags": [],
        "source": "market_snapshot",
    }
    base.update(overrides)
    return base


def _base_rfq_dict(**overrides: object) -> dict:
    rfq: dict = {
        "title": "Enterprise Procurement Stage 0-2 Test",
        "models": [
            {
                "slug": "gpt-6.1-sol",
                "required": True,
                "monthly_weight": 1.0,
                "monthly_input_m": 10.0,
                "monthly_output_m": 2.0,
                "monthly_cache_m": 5.0,
                "max_input_cny": 12.0,
                "max_output_cny": 60.0,
                "max_monthly_cny": 50.0,
                "protocols": ["openai", "responses"],
            }
        ],
        "budget": {
            "monthly_cap_cny": 500.0,
            "pilot_per_station_cny": 25.0,
        },
        "sla": {
            "min_uptime30d": 98.0,
        },
        "compliance": {
            "allowed_rate_grades": ["L-A", "L-B", "L-C"],
            "banned_channel_tags": ["official_reverse", "kiro", "welfare_free"],
            "require_invoice": True,
            "min_domain_age_days": 90,
            "min_support_grade": "BASIC",
            "max_min_topup_cny": 500.0,
            "max_price_hike_30d_pct": 20.0,
        },
        "portfolio": {
            "primary_count": 1,
            "hot_backup_count": 1,
            "require_heterogeneous": True,
        },
    }
    rfq.update(overrides)
    return rfq


class TestStage012Pipeline(unittest.TestCase):
    def _build_synthetic_bundle(self) -> SnapshotBundle:
        stations_list = [
            # Rule 1: flagged_or_inactive (also fails rate/channel to test short-circuit priority)
            _make_station("flagged-multi.example.com", is_flagged=True, rate_grade="L-D", channel_tags=["kiro"]),
            _make_station("inactive.example.com", status="offline"),
            # Rule 2: missing_required_model
            _make_station("nomodel.example.com"),
            # Rule 3: unverified_or_disallowed_rate (L-D)
            _make_station("ld-rate.example.com", rate_grade="L-D", rate_flag="SUSPECTED_DEFAULT_73"),
            # Rule 4: banned_channel_tag (3 variants)
            _make_station("rev.example.com", channel_tags=["official_reverse"]),
            _make_station("kiro.example.com", channel_tags=["kiro"]),
            _make_station("freeonly.example.com", channel_tags=["welfare_free"]),
            # Rule 5: uptime_below_sla
            _make_station("lowup.example.com", uptime30d=95.0),
            # Rule 6: domain_too_young
            _make_station("young.example.com", domain_age_days=45),
            # Rule 7: support_below_min
            _make_station("nosup.example.com", support_grade="DOCS_ONLY"),
            # Rule 8: min_topup_too_high
            _make_station("hightopup.example.com", min_topup_cny=1000.0),
            # Rule 9: price_above_ceiling (per-model ceiling & monthly_cap_cny)
            _make_station("overprice-model.example.com"),
            _make_station("overprice-cap.example.com"),
            # Rule 10: protocol_mismatch
            _make_station(
                "noresponses.example.com",
                infra={"protocols": {"responses": False, "anthropic": True, "gemini": True}},
            ),
            # Rule 11: cluster_duplicate (higher vs lower score)
            _make_station(
                "dup-high.example.com",
                owner_cluster_id="CL2-DUP",
                cluster_size=2,
                cluster_peers=["dup-low.example.com"],
                cluster_signals=["共享源站IP"],
                rate_grade="L-A",
                infra={"ip": "9.9.9.1", "asn": 1001},
            ),
            _make_station(
                "dup-low.example.com",
                owner_cluster_id="CL2-DUP",
                cluster_size=2,
                cluster_peers=["dup-high.example.com"],
                cluster_signals=["共享源站IP"],
                rate_grade="L-C",
                infra={"ip": "9.9.9.1", "asn": 1001},
            ),
            # Rule 11: cluster_duplicate tie-breaker by domain
            _make_station(
                "beta-tie.example.com",
                owner_cluster_id="CL2-TIE",
                cluster_size=2,
                cluster_peers=["alpha-tie.example.com"],
                cluster_signals=["共享QQ群"],
                rate_grade="L-B",
                infra={"ip": "9.9.9.2", "asn": 1002},
            ),
            _make_station(
                "alpha-tie.example.com",
                owner_cluster_id="CL2-TIE",
                cluster_size=2,
                cluster_peers=["beta-tie.example.com"],
                cluster_signals=["共享QQ群"],
                rate_grade="L-B",
                infra={"ip": "9.9.9.2", "asn": 1002},
            ),
            # Passing singleton with volatility penalty (>20% hike in 30d + frequent config changes)
            _make_station(
                "volatile.example.com",
                owner_cluster_id=None,
                infra={"ip": "8.8.8.1", "asn": 2001},
                changes_30d=[
                    {
                        "run_at": "2026-12-08T00:00:00Z",
                        "type": "changed",
                        "domain": "volatile.example.com",
                        "model": "gpt-6.1-sol",
                        "old": ["token", 4.0, 20.0, None, 4.0, 20.0, None, "default"],
                        "new": ["token", 6.0, 30.0, None, 6.0, 30.0, None, "default"],
                    }
                ],
                config_changes=[{"run_at": f"2026-12-0{i}T00:00:00Z", "text": "倍率调整"} for i in range(1, 7)],
            ),
            # Passing singleton with alias mismatch + non-default group only
            _make_station(
                "clean-top.example.com",
                owner_cluster_id=None,
                infra={"ip": "8.8.8.2", "asn": 2002},
            ),
        ]

        stations = {st["domain"]: st for st in stations_list}
        quotes: list[dict] = []
        for dom in stations:
            if dom == "nomodel.example.com":
                continue
            if dom == "overprice-model.example.com":
                quotes.append(_make_quote(dom, input_cny=18.0, output_cny=70.0, monthly_cny=60.0))
            elif dom == "overprice-cap.example.com":
                # Passes per-model ceiling (<=12 / <=60 / <=50), but 10*11 + 2*55 + 5*11 = 275 -> wait, make 11.9 & 59 & monthly_cny 49 -> wait: 10*11.9+2*59+5*11.9 = 296.5; set cap=250 in test or make cache=None -> 10*11.9+2*59+5*11.9 = 296.5; wait budget cap is 500!
                # Let's give overprice-cap high input/output that fits 12/60/50? With 10M in + 2M out + 5M cache, max possible under 12/60 is 120+120+60 = 300 < 500.
                # So let's test budget.monthly_cap_cny via a multi-model or tighter budget test separately, AND here test overprice-model!
                quotes.append(_make_quote(dom, input_cny=13.0, output_cny=30.0, monthly_cny=35.0))
            elif dom == "clean-top.example.com":
                quotes.append(
                    _make_quote(
                        dom,
                        group_name="gpt-pro",
                        group_ratio=0.35,
                        raw_model_name="openai/gpt-6.1-sol-2026",
                        raw_model_alias_mismatch=True,
                        default_group_available=False,
                    )
                )
            else:
                quotes.append(_make_quote(dom))

        return SnapshotBundle(
            data_version="snap-test-v1",
            updated_at="2026-12-10T12:00:00Z",
            stations=stations,
            market_quotes={"gpt-6.1-sol": quotes},
            official_prices={
                "gpt-6.1-sol": {
                    "slug": "gpt-6.1-sol",
                    "in_cny": 14.0,
                    "out_cny": 70.0,
                    "cache_cny": 1.4,
                    "official_monthly_cny": 80.0,
                }
            },
            source_hashes={"_internal_snap/stations.json": "deadbeef"},
        )

    def test_stage0_invalid_rfq_lists_all_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bad_rfq = tmp_path / "bad-rfq.json"
            bad_rfq.write_text(json.dumps({"title": "", "models": []}), encoding="utf-8")
            with self.assertRaises(ValueError) as ctx:
                run_stage0(bad_rfq, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            msg = str(ctx.exception)
            self.assertIn("title", msg)
            self.assertIn("models", msg)
            self.assertIn("budget", msg)

    def test_full_stage0_1_2_and_replay_on_synthetic_bundle(self) -> None:
        bundle = self._build_synthetic_bundle()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(_base_rfq_dict()), encoding="utf-8")
            runs_dir = tmp_path / "runs"

            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=runs_dir, repo_root=tmp_path)

            run_dir = Path(s0["run_dir"])
            self.assertTrue((run_dir / "inputs" / "frozen-bundle.json").is_file())
            self.assertTrue((run_dir / "stage-0" / "rfq-spec.json").is_file())
            self.assertTrue((run_dir / "stage-0" / "spec-validation-report.json").is_file())
            self.assertEqual(s0["input_pool_size"], len(bundle.stations))

            # Stage 1 reads strictly from frozen-bundle.json
            s1 = run_stage1(run_dir)
            summary = s1["elimination_summary"]
            self.assertEqual(
                sum(summary.values()) + s1["shortlist_count"],
                s1["input_pool_size"],
                "Accounting identity failed",
            )
            self.assertEqual(list(summary.keys()), list(ELIMINATION_PRIORITY))
            self.assertEqual(summary["flagged_or_inactive"], 2)
            self.assertEqual(summary["missing_required_model"], 1)
            self.assertEqual(summary["unverified_or_disallowed_rate"], 1)
            self.assertEqual(summary["banned_channel_tag"], 3)
            self.assertEqual(summary["uptime_below_sla"], 1)
            self.assertEqual(summary["domain_too_young"], 1)
            self.assertEqual(summary["support_below_min"], 1)
            self.assertEqual(summary["min_topup_too_high"], 1)
            self.assertEqual(summary["price_above_ceiling"], 2)
            self.assertEqual(summary["protocol_mismatch"], 1)
            self.assertEqual(summary["cluster_duplicate"], 2)
            self.assertEqual(s1["shortlist_count"], 4)  # dup-high, alpha-tie, volatile, clean-top

            cand_doc = json.loads((run_dir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8"))
            elim_doc = json.loads((run_dir / "stage-1" / "eliminated-list.json").read_text(encoding="utf-8"))
            cand_domains = {c["domain"] for c in cand_doc["candidates"]}
            self.assertEqual(
                cand_domains,
                {"clean-top.example.com", "dup-high.example.com", "alpha-tie.example.com", "volatile.example.com"},
            )
            dup_domains = {e["domain"] for e in elim_doc["by_reason"]["cluster_duplicate"]}
            self.assertEqual(dup_domains, {"dup-low.example.com", "beta-tie.example.com"})

            # Verify volatility penalty applied to volatile.example.com vs clean-top.example.com
            by_dom = {c["domain"]: c for c in cand_doc["candidates"]}
            self.assertLess(by_dom["volatile.example.com"]["score_breakdown"]["volatility_penalty"], -10.0)
            self.assertEqual(by_dom["clean-top.example.com"]["score_breakdown"]["volatility_penalty"], 0.0)
            self.assertGreater(by_dom["clean-top.example.com"]["enterprise_score"], by_dom["volatile.example.com"]["enterprise_score"])
            self.assertTrue((run_dir / "stage-1" / "shortlist-report.md").is_file())

            # Replay must match SHA-256 identically
            s1_replay = run_stage1(run_dir, replay=True)
            self.assertTrue(s1_replay["sha256_match"])
            self.assertEqual(s1_replay["original_sha256"], s1_replay["replay_sha256"])
            self.assertEqual(
                sha256_file(run_dir / "stage-1" / "candidate-list.json"),
                sha256_file(run_dir / "stage-1" / "replay-candidate-list.json"),
            )

            # Stage 2 offline DD completeness
            s2 = run_stage2(run_dir)
            self.assertEqual(s2["dd_count"], 4)
            self.assertTrue((run_dir / "stage-2" / "dd-summary.json").is_file())
            self.assertTrue((run_dir / "stage-2" / "dd-report.md").is_file())
            self.assertTrue((run_dir / "gates" / "gate-2-pending.yaml").is_file())

            ok_gate, _, _ = check_gate(run_dir, 2)
            self.assertFalse(ok_gate)

            dd_clean = json.loads(
                (run_dir / "stage-2" / f"dd-{safe_domain_slug('clean-top.example.com')}.json").read_text(encoding="utf-8")
            )
            self.assertEqual(len(dd_clean["seven_gates"]), 7)
            self.assertTrue(dd_clean["models_detail"][0]["alias_drift_detected"])
            check_ids = {c["check_id"] for c in dd_clean["manual_checks_required"]}
            self.assertIn("invoice_entity_verification", check_ids)
            self.assertIn("wallet_topup_screenshot", check_ids)
            self.assertIn("model_alias_check", check_ids)
            self.assertIn("group_token_binding", check_ids)

            # Test top_k slicing
            s2_top1 = run_stage2(run_dir, top_k=1)
            self.assertEqual(s2_top1["dd_count"], 1)

    def test_budget_monthly_cap_ceiling(self) -> None:
        stations = {
            "cheap.example.com": _make_station("cheap.example.com"),
            "cap-exceed.example.com": _make_station("cap-exceed.example.com"),
        }
        bundle = SnapshotBundle(
            data_version="snap-cap",
            updated_at="2026-12-10T12:00:00Z",
            stations=stations,
            market_quotes={
                "gpt-6.1-sol": [
                    _make_quote("cheap.example.com", input_cny=5.0, output_cny=20.0, cache_cny=0.5, monthly_cny=20.0),
                    _make_quote("cap-exceed.example.com", input_cny=11.0, output_cny=50.0, cache_cny=5.0, monthly_cny=45.0),
                ]
            },
            official_prices={"gpt-6.1-sol": {"in_cny": 14.0, "out_cny": 70.0, "cache_cny": 1.4}},
            source_hashes={},
        )
        rfq = _base_rfq_dict(budget={"monthly_cap_cny": 150.0, "pilot_per_station_cny": 20.0})
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            s1 = run_stage1(Path(s0["run_dir"]))
            self.assertEqual(s1["shortlist_count"], 1)
            self.assertEqual(s1["elimination_summary"]["price_above_ceiling"], 1)

    def test_zero_self_operated_bias_and_evidence_grade_order(self) -> None:
        st_self = _make_station("agentied.top", isSelfOperated=True, partnerTier="self", rate_grade="L-A")
        st_peer = _make_station("neutral-peer.example.com", isSelfOperated=False, partnerTier="standard", rate_grade="L-A")
        st_lb = _make_station("grade-b.example.com", rate_grade="L-B")
        st_lc = _make_station("grade-c.example.com", rate_grade="L-C")

        bundle = SnapshotBundle(
            data_version="snap-neutral",
            updated_at="2026-12-10T12:00:00Z",
            stations={
                "agentied.top": st_self,
                "neutral-peer.example.com": st_peer,
                "grade-b.example.com": st_lb,
                "grade-c.example.com": st_lc,
            },
            market_quotes={
                "gpt-6.1-sol": [
                    _make_quote("agentied.top"),
                    _make_quote("neutral-peer.example.com"),
                    _make_quote("grade-b.example.com"),
                    _make_quote("grade-c.example.com"),
                ]
            },
            official_prices={"gpt-6.1-sol": {"in_cny": 14.0, "out_cny": 70.0, "cache_cny": 1.4}},
            source_hashes={},
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(_base_rfq_dict()), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            run_stage1(run_dir)
            cand_doc = json.loads((run_dir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8"))
            by_dom = {c["domain"]: c for c in cand_doc["candidates"]}

            self.assertEqual(by_dom["agentied.top"]["enterprise_score"], by_dom["neutral-peer.example.com"]["enterprise_score"])
            self.assertEqual(by_dom["agentied.top"]["score_breakdown"], by_dom["neutral-peer.example.com"]["score_breakdown"])
            self.assertGreater(by_dom["neutral-peer.example.com"]["enterprise_score"], by_dom["grade-b.example.com"]["enterprise_score"])
            self.assertGreater(by_dom["grade-b.example.com"]["enterprise_score"], by_dom["grade-c.example.com"]["enterprise_score"])

    def test_real_snapshot_stage0_1_2_smoke(self) -> None:
        snap_dir = DEFAULT_REPO_ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
        if not (snap_dir / "stations.json").is_file():
            self.skipTest("_internal_snap not present in workspace")

        tpl_path = DEFAULT_REPO_ROOT / "procurement" / "templates" / "rfq-spec-template.yaml"
        with tempfile.TemporaryDirectory() as tmp:
            runs_dir = Path(tmp) / "runs"
            s0 = run_stage0(tpl_path, runs_dir=runs_dir, repo_root=DEFAULT_REPO_ROOT)
            run_dir = Path(s0["run_dir"])
            self.assertGreater(s0["input_pool_size"], 1000)

            s1 = run_stage1(run_dir)
            self.assertEqual(
                sum(s1["elimination_summary"].values()) + s1["shortlist_count"],
                s1["input_pool_size"],
            )
            s1_replay = run_stage1(run_dir, replay=True)
            self.assertTrue(s1_replay["sha256_match"])

            s2 = run_stage2(run_dir, top_k=3)
            self.assertLessEqual(s2["dd_count"], 3)
            self.assertTrue(Path(s2["gate2_template_path"]).is_file())


if __name__ == "__main__":
    unittest.main()

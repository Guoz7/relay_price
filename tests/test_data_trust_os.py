"""Unit & integration tests for RelayPrice Data & Trust OS (Track 1).

Covers:
  1. tools/station_state.py: 8-state Entity Lifecycle State Machine + bounded audit log + FieldFact arbitration
  2. tools/enrich_rate_and_topup.py: bilingual min_topup & rate extraction, anchor sanity check, honesty guards
  3. tools/scheduler.py: Opus 5.5 Priority Scoring Formula, collector ranking, DemandBoost, fail-soft demand fetch
  4. tools/probe_iframe_policy.py: --domains-file & merge-preserving incremental updates
  5. tools/slo_report.py: 7 Data Quality SLOs + 8-state tier breakdowns + Markdown summary
  6. v2/scripts/build_model_evidence.py: rate-topup-facts adoption guards + compact slo-report.json emission
  7. GitHub Actions YAML syntax & wiring validation for all 3 workflows
"""
from __future__ import annotations

import asyncio
import gzip
import importlib.util
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

try:
    import yaml  # type: ignore[import-untyped]
except ImportError:
    yaml = None

ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import enrich_rate_and_topup as ERT  # noqa: E402
import probe_iframe_policy as PIP  # noqa: E402
import scheduler as SCH  # noqa: E402
import slo_report as SLO  # noqa: E402
import station_state as SS  # noqa: E402


def _load_bme():
    mod_path = ROOT / "v2" / "scripts" / "build_model_evidence.py"
    spec = importlib.util.spec_from_file_location("bme_data_trust_test", mod_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


BME = _load_bme()


class StationLifecycleStateMachineTests(unittest.TestCase):
    def setUp(self):
        self.t0 = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)

    def test_initial_classification_all_live_and_discovered_states(self):
        # Brand new without probe -> DISCOVERED
        r_disc = SS.evaluate_station_state(
            "new.example", {}, has_pricing=False, is_verified=False, is_flagged=False, now=self.t0
        )
        self.assertEqual(r_disc["state"], "DISCOVERED")

        # Live gateway without pricing -> ACTIVE_LIGHT
        r_light = SS.evaluate_station_state(
            "gw.example",
            {"last_gateway_ok": True, "consecutive_failures": 0},
            has_pricing=False,
            is_verified=False,
            is_flagged=False,
            now=self.t0,
        )
        self.assertEqual(r_light["state"], "ACTIVE_LIGHT")

        # Live with pricing -> ACTIVE_ENRICHED
        r_enr = SS.evaluate_station_state(
            "priced.example",
            {"consecutive_failures": 0, "last_success_at": "2026-12-01T00:00:00Z"},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            now=self.t0,
        )
        self.assertEqual(r_enr["state"], "ACTIVE_ENRICHED")

        # Live with verification -> ACTIVE_VERIFIED
        r_ver = SS.evaluate_station_state(
            "ver.example",
            {"consecutive_failures": 0, "last_success_at": "2026-12-01T00:00:00Z"},
            has_pricing=True,
            is_verified=True,
            is_flagged=False,
            now=self.t0,
        )
        self.assertEqual(r_ver["state"], "ACTIVE_VERIFIED")

        # Flagged overrides verified & pricing -> FLAGGED
        r_flag = SS.evaluate_station_state(
            "bad.example",
            {"consecutive_failures": 0, "last_gateway_ok": True},
            has_pricing=True,
            is_verified=True,
            is_flagged=True,
            now=self.t0,
        )
        self.assertEqual(r_flag["state"], "FLAGGED")

    def test_degraded_isolated_archived_and_verified_fast_degrade(self):
        # ACTIVE_ENRICHED tolerates consec_fail=2, degrades at consec_fail=3
        enr = SS.evaluate_station_state(
            "s.example", {"consecutive_failures": 0}, has_pricing=True, is_verified=False, is_flagged=False, now=self.t0
        )
        enr2 = SS.evaluate_station_state(
            "s.example",
            {"consecutive_failures": 2},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            prev_entry=enr,
            now=self.t0 + timedelta(hours=6),
        )
        self.assertEqual(enr2["state"], "ACTIVE_ENRICHED")
        self.assertEqual(enr2["state_since"], enr["state_since"])  # unchanged

        deg = SS.evaluate_station_state(
            "s.example",
            {"consecutive_failures": 3},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            prev_entry=enr2,
            now=self.t0 + timedelta(hours=12),
        )
        self.assertEqual(deg["state"], "DEGRADED")

        # Still DEGRADED at 6.5 days
        deg_6d = SS.evaluate_station_state(
            "s.example",
            {"consecutive_failures": 10},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            prev_entry=deg,
            now=self.t0 + timedelta(hours=12) + timedelta(days=6, hours=12),
        )
        self.assertEqual(deg_6d["state"], "DEGRADED")

        # Promotes DEGRADED -> ISOLATED at >= 7 days
        iso = SS.evaluate_station_state(
            "s.example",
            {"consecutive_failures": 15},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            prev_entry=deg_6d,
            now=self.t0 + timedelta(hours=12) + timedelta(days=7),
        )
        self.assertEqual(iso["state"], "ISOLATED")

        # Still ISOLATED at 89 days
        iso_89 = SS.evaluate_station_state(
            "s.example",
            {"consecutive_failures": 40},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            prev_entry=iso,
            now=SS.parse_iso_dt(iso["state_since"]) + timedelta(days=89),
        )
        self.assertEqual(iso_89["state"], "ISOLATED")

        # Promotes ISOLATED -> ARCHIVED at >= 90 days
        arc = SS.evaluate_station_state(
            "s.example",
            {"consecutive_failures": 60},
            has_pricing=True,
            is_verified=False,
            is_flagged=False,
            prev_entry=iso_89,
            now=SS.parse_iso_dt(iso["state_since"]) + timedelta(days=90),
        )
        self.assertEqual(arc["state"], "ARCHIVED")

        # ACTIVE_VERIFIED degrades faster at consec_fail == 2!
        ver = SS.evaluate_station_state(
            "v.example", {"consecutive_failures": 0}, has_pricing=True, is_verified=True, is_flagged=False, now=self.t0
        )
        ver_deg = SS.evaluate_station_state(
            "v.example",
            {"consecutive_failures": 2},
            has_pricing=True,
            is_verified=True,
            is_flagged=False,
            prev_entry=ver,
            now=self.t0 + timedelta(hours=2),
        )
        self.assertEqual(ver_deg["state"], "DEGRADED")
        self.assertIn("verified_consec_fail", ver_deg["last_transition_reason"])

    def test_recovery_and_bounded_5_entry_audit_history(self):
        cur = SS.evaluate_station_state(
            "flap.example", {}, has_pricing=False, is_verified=False, is_flagged=False, now=self.t0
        )
        # Walk through > 5 transitions
        steps = [
            (1, {"consecutive_failures": 0, "last_gateway_ok": True}, False, False, False, "ACTIVE_LIGHT"),
            (2, {"consecutive_failures": 0}, True, False, False, "ACTIVE_ENRICHED"),
            (3, {"consecutive_failures": 3}, True, False, False, "DEGRADED"),
            (4, {"consecutive_failures": 0}, True, True, False, "ACTIVE_VERIFIED"),
            (5, {"consecutive_failures": 2}, True, True, False, "DEGRADED"),
            (6, {"consecutive_failures": 0}, True, False, False, "ACTIVE_ENRICHED"),
            (7, {"consecutive_failures": 0}, True, False, True, "FLAGGED"),
        ]
        for day, sr, hp, iv, fl, expected in steps:
            cur = SS.evaluate_station_state(
                "flap.example",
                sr,
                has_pricing=hp,
                is_verified=iv,
                is_flagged=fl,
                prev_entry=cur,
                now=self.t0 + timedelta(days=day),
            )
            self.assertEqual(cur["state"], expected)
        self.assertEqual(len(cur["history"]), 5)
        self.assertEqual(cur["history"][-1][1], "FLAGGED")
        self.assertEqual(cur["history"][-2][1], "ACTIVE_ENRICHED")

    def test_sync_all_states_end_to_end(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw_dir = root / "raw"
            snap_dir = root / "snap"
            raw_dir.mkdir()
            snap_dir.mkdir()
            (raw_dir / "priced.example.json.gz").write_bytes(gzip.compress(b"{}"))
            state_path = root / "stations-state.json"
            state_path.write_text(
                json.dumps(
                    {
                        "priced.example": {"consecutive_failures": 0, "last_success_at": "2026-12-10T00:00:00Z"},
                        "light.example": {"consecutive_failures": 0, "last_gateway_ok": True},
                        "dead.example": {"consecutive_failures": 5, "last_gateway_ok": True},
                        "ver.example": {"consecutive_failures": 0, "last_success_at": "2026-12-10T00:00:00Z"},
                        "fake.example": {"consecutive_failures": 0, "last_gateway_ok": True},
                    }
                ),
                encoding="utf-8",
            )
            ver_path = root / "verif.json"
            ver_path.write_text(
                json.dumps(
                    {
                        "stations": {
                            "ver.example": {"verdict": "authentic"},
                            "fake.example": {"verdict": "fake"},
                        }
                    }
                ),
                encoding="utf-8",
            )
            out_path = root / "station-states.json"
            res = SS.sync_all_states(
                stations_state_path=state_path,
                verifications_path=ver_path,
                raw_dir=raw_dir,
                snap_dir=snap_dir,
                out_path=out_path,
                now="2026-12-10T12:00:00Z",
            )
            self.assertEqual(res["total"], 5)
            self.assertEqual(res["counts"]["ACTIVE_ENRICHED"], 1)
            self.assertEqual(res["counts"]["ACTIVE_LIGHT"], 1)
            self.assertEqual(res["counts"]["DEGRADED"], 1)
            self.assertEqual(res["counts"]["ACTIVE_VERIFIED"], 1)
            self.assertEqual(res["counts"]["FLAGGED"], 1)


class FieldFactArbitrationTests(unittest.TestCase):
    def test_higher_grade_wins_and_lower_grade_blocked_when_fresh(self):
        now = "2026-12-10T12:00:00Z"
        f_b = SS.FieldFact(field="rate_cny", value=2.0, grade="L-B", source="multi", observed_at="2026-12-10T10:00:00Z", ttl_hours=168).to_dict()
        f_c = SS.FieldFact(field="rate_cny", value=7.3, grade="L-C", source="single", observed_at="2026-12-10T11:00:00Z", ttl_hours=168).to_dict()
        f_a = SS.FieldFact(field="rate_cny", value=1.0, grade="L-A", source="bill", observed_at="2026-12-10T11:30:00Z", ttl_hours=720).to_dict()

        # L-C cannot override fresh L-B
        res1 = SS.arbitrate_fact(f_b, f_c, now)
        self.assertEqual(res1["value"], 2.0)
        self.assertEqual(res1["grade"], "L-B")
        self.assertEqual(res1["conflict_status"], "clean")

        # L-A overrides L-B cleanly
        res2 = SS.arbitrate_fact(f_b, f_a, now)
        self.assertEqual(res2["value"], 1.0)
        self.assertEqual(res2["grade"], "L-A")
        self.assertEqual(res2["conflict_status"], "clean")

    def test_expired_higher_grade_yields_with_overridden_status(self):
        now = "2026-12-20T12:00:00Z"
        expired_b = SS.FieldFact(
            field="min_topup_cny", value=50.0, grade="L-B", source="old_status", observed_at="2026-12-01T00:00:00Z", ttl_hours=168
        ).to_dict()
        fresh_c = SS.FieldFact(
            field="min_topup_cny", value=10.0, grade="L-C", source="notice", observed_at="2026-12-20T11:00:00Z", ttl_hours=168
        ).to_dict()
        res = SS.arbitrate_fact(expired_b, fresh_c, now)
        self.assertEqual(res["value"], 10.0)
        self.assertEqual(res["grade"], "L-C")
        self.assertEqual(res["conflict_status"], "overridden")
        self.assertEqual(res["candidate_value"], 50.0)

    def test_same_grade_numeric_divergence_over_20pct_marks_pending_arbitration(self):
        now = "2026-12-10T12:00:00Z"
        f1 = SS.FieldFact(field="rate_cny", value=1.0, grade="L-B", source="notice", observed_at="2026-12-10T10:00:00Z", ttl_hours=168).to_dict()
        f2 = SS.FieldFact(field="rate_cny", value=2.5, grade="L-B", source="about", observed_at="2026-12-10T11:00:00Z", ttl_hours=168).to_dict()
        res = SS.arbitrate_fact(f1, f2, now)
        self.assertEqual(res["conflict_status"], "pending_arbitration")
        self.assertEqual(res["value"], 1.0)
        self.assertEqual(res["candidate_value"], 2.5)
        self.assertEqual(res["candidate_source"], "about")

        # <= 20% divergence updates cleanly
        f3 = SS.FieldFact(field="rate_cny", value=1.1, grade="L-B", source="about", observed_at="2026-12-10T11:00:00Z", ttl_hours=168).to_dict()
        res_ok = SS.arbitrate_fact(f1, f3, now)
        self.assertEqual(res_ok["conflict_status"], "clean")
        self.assertEqual(res_ok["value"], 1.1)


class EnrichRateAndTopupTests(unittest.TestCase):
    def test_bilingual_min_topup_extraction_and_false_positive_guards(self):
        now = "2026-12-10T12:00:00Z"
        cases = [
            ("欢迎使用，最低起充10元，支持支付宝。", 10.0, "L-B"),
            ("本平台起充¥5即可体验全部模型。", 5.0, "L-B"),
            ("满20元起充，支持开票。", 20.0, "L-B"),
            ("单笔最小充值金额：50元", 50.0, "L-B"),
            ("$2起充，本平台 1刀=1元 人民币结算。", 2.0, "L-B"),
        ]
        for txt, expected_val, expected_grade in cases:
            out = ERT.disambiguate_station_facts(
                "case.example",
                status={},
                enrichment={"notice_excerpt": txt},
                now_iso=now,
            )
            self.assertEqual(out["min_topup_cny"], expected_val, txt)
            self.assertEqual(out["min_topup_grade"], expected_grade, txt)

        # False positive guards: promo bonus / discount / token price must NOT become min_topup
        for bad_txt in (
            "活动期间满100送20，多充多送！",
            "全场低至0.5折，最低0.2元/百万token",
            "满500减50优惠券",
        ):
            out = ERT.disambiguate_station_facts(
                "fp.example",
                status={},
                enrichment={"notice_excerpt": bad_txt},
                now_iso=now,
            )
            self.assertIsNone(out["min_topup_cny"], f"False positive min_topup on: {bad_txt}")

    def test_anchor_sanity_check_and_multi_source_rule_on_73(self):
        now = "2026-12-10T12:00:00Z"
        # Station with untouched default 7.3 & CNY-scale DeepSeek model_ratio=1.0 (base_in=2.0 -> @7.3 = ¥14.6 > 5x ¥1.0)
        cny_pricing = {
            "group_ratio": {"default": 1.0},
            "data": [{"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 1.0, "enable_groups": ["default"]}],
        }
        # Solo anchor signal MUST NOT upgrade to L-B MULTI_SOURCE!
        solo = ERT.disambiguate_station_facts(
            "solo73.example",
            status={"price": 7.3, "usd_exchange_rate": 7.3, "stripe_unit_price": 8.0, "quota_display_type": "USD"},
            pricing=cny_pricing,
            now_iso=now,
        )
        self.assertEqual(solo["rate_flag"], "SUSPECTED_DEFAULT_73")
        self.assertNotEqual(solo["rate_grade"], "L-B")

        # Anchor + explicit announcement ("1:1人民币") -> >=2 independent signals agree -> L-B MULTI_SOURCE!
        corrob = ERT.disambiguate_station_facts(
            "corrob73.example",
            status={"price": 7.3, "usd_exchange_rate": 7.3, "stripe_unit_price": 8.0, "quota_display_type": "USD"},
            pricing=cny_pricing,
            enrichment={"notice_excerpt": "本站采用 1:1 人民币充值，无需换算汇率"},
            now_iso=now,
        )
        self.assertEqual(corrob["rate_flag"], "MULTI_SOURCE")
        self.assertEqual(corrob["rate_grade"], "L-B")
        self.assertEqual(corrob["rate_cny"], 1.0)

        # True USD pricing at 7.3 (DeepSeek base_in=$0.15, Claude Sonnet base_in=$3.0)
        usd_pricing = {
            "group_ratio": {"default": 1.0},
            "data": [
                {"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 0.075, "enable_groups": ["default"]},
                {"model_name": "claude-sonnet-5-5", "quota_type": 0, "model_ratio": 1.5, "enable_groups": ["default"]},
            ],
        }
        usd_solo = ERT.disambiguate_station_facts(
            "usd73.example",
            status={"price": 7.3, "usd_exchange_rate": 7.3, "stripe_unit_price": 8.0, "quota_display_type": "USD"},
            pricing=usd_pricing,
            now_iso=now,
        )
        self.assertEqual(usd_solo["rate_flag"], "LIKELY_TRUE_USD")

        # USD_FX_CONFLICT must never be masked without 1:1 proof
        fx_conflict = ERT.disambiguate_station_facts(
            "conflict.example",
            status={"price": 1.0, "usd_exchange_rate": 7.2, "quota_display_type": "USD"},
            enrichment={"notice_excerpt": "稳定高速 AI 中转站"},
            now_iso=now,
        )
        self.assertEqual(fx_conflict["rate_flag"], "USD_FX_CONFLICT")

        # Anti-scam warning ("警惕1元1美金充值") MUST NOT act as 1:1 proof!
        warn_only = ERT.disambiguate_station_facts(
            "warn.example",
            status={"price": 1.0, "usd_exchange_rate": 7.0, "quota_display_type": "USD"},
            enrichment={"notice_excerpt": "请大家仔细鉴别，警惕1元1美金充值但是后台暗改计费！"},
            now_iso=now,
        )
        self.assertEqual(warn_only["rate_flag"], "USD_FX_CONFLICT")

        # Stripe factory default stripe_unit_price=1.0 on USD/FX>=5 station MUST NOT self-corroborate
        stripe_usd_def = ERT.disambiguate_station_facts(
            "stripe1.example",
            status={"price": 1.0, "usd_exchange_rate": 7.0, "stripe_unit_price": 1.0, "quota_display_type": "USD"},
            now_iso=now,
        )
        self.assertEqual(stripe_usd_def["rate_flag"], "USD_FX_CONFLICT")

        # Explicit station disclosure matching raw_price resolves USD_FX_CONFLICT -> L-B MULTI_SOURCE
        # including parenthetical official FX gloss ("官方1.4折（1美金≈7.3元）")!
        yimakeji = ERT.disambiguate_station_facts(
            "reelxai.example",
            status={"price": 1.0, "usd_exchange_rate": 7.3, "quota_display_type": "USD"},
            enrichment={"notice_excerpt": "透明计价：充值比例1元兑换1美金，其他与官方一致。该模型价格为官方1.4折（1美金≈7.3元）"},
            now_iso=now,
        )
        self.assertEqual(yimakeji["rate_flag"], "MULTI_SOURCE")
        self.assertEqual(yimakeji["rate_grade"], "L-B")
        self.assertEqual(yimakeji["rate_cny"], 1.0)
        self.assertEqual(yimakeji["conflict_status"], "clean")

        neko = ERT.disambiguate_station_facts(
            "neko.example",
            status={"price": 2.0, "usd_exchange_rate": 7.1, "quota_display_type": "USD"},
            enrichment={"about_excerpt": "当前价格：2 RMB / USD credit"},
            now_iso=now,
        )
        self.assertEqual(neko["rate_flag"], "MULTI_SOURCE")
        self.assertEqual(neko["rate_cny"], 2.0)

        aigcbest = ERT.disambiguate_station_facts(
            "aigcbest.example",
            status={"price": 1.5, "usd_exchange_rate": 7.0, "quota_display_type": "USD"},
            enrichment={
                "notice_excerpt": "请大家仔细鉴别，警惕1元1美金充值但是后台暗改计费！",
                "home_excerpt": "本站当前兑换比例为 1.5 元 RMB 兑换 1 刀额度",
            },
            now_iso=now,
        )
        self.assertEqual(aigcbest["rate_flag"], "MULTI_SOURCE")
        self.assertEqual(aigcbest["rate_cny"], 1.5)

        # Untouched default 7.3 + CNY display alone MUST NOT self-corroborate into L-B MULTI_SOURCE!
        solo_cny_73 = ERT.disambiguate_station_facts(
            "cny73solo.example",
            status={"price": 7.3, "usd_exchange_rate": 1.0, "quota_display_type": "CNY", "stripe_unit_price": 8.0},
            pricing={"data": []},
            now_iso=now,
        )
        self.assertEqual(solo_cny_73["rate_flag"], "SUSPECTED_DEFAULT_73")
        self.assertNotEqual(solo_cny_73["rate_grade"], "L-B")


class SchedulerAndIframeProberTests(unittest.TestCase):
    def test_exact_priority_formula_and_demand_boost_override(self):
        # Verify exact weights: 0.30*heat + 0.20*core + 0.25*gap + 0.15*ttl - 0.05*cost - 0.05*backoff + boost
        p = SCH.compute_priority_score(
            heat=1.0, model_coreness=0.5, gap_urgency=1.0, ttl_urgency=0.8, unit_cost=0.2, backoff=0.4, demand_boost=0.9
        )
        expected = round(0.30 * 1.0 + 0.20 * 0.5 + 0.25 * 1.0 + 0.15 * 0.8 - 0.05 * 0.2 - 0.05 * 0.4 + 0.9, 6)
        self.assertEqual(p, expected)

        # Build minimal scheduler context: hot.example (rank 1, missing iframe) vs cold.example (rank 5000, urgent demand!)
        row_hot = ["hot.example", "Hot", "A", 95.0, 1, "active", 0, "", 100.0, 50, 50, "llll", 10000, 100, 100, 1, 80, 1.0, "L2+", None, None, None, 100, 2, 80, 50.0, 1, 4, 40.0, 1, 4, 10.0, 1, 4]
        row_cold = ["cold.example", "Cold", "C", 40.0, 1, "active", 0, "", 90.0, 200, 300, "llll", None, 10, 100, 1, 50, 1.0, "L0", None, None, None, 5, 1, None, None, None, None, None, None, None, None, None, None]
        ctx = {
            "states": {
                "hot.example": {"state": "ACTIVE_VERIFIED", "consec_fail": 0, "state_since": "2026-12-01T00:00:00Z"},
                "cold.example": {"state": "ACTIVE_ENRICHED", "consec_fail": 0, "state_since": "2026-12-01T00:00:00Z"},
            },
            "state_counts": {"ACTIVE_VERIFIED": 1, "ACTIVE_ENRICHED": 1},
            "evidence": {},
            "stations": {"hot.example": row_hot, "cold.example": row_cold},
            "active_rank": {"hot.example": 1, "cold.example": 5000},
            "ds32_domains": {"hot.example"},
            "iframe": {},
            "deep": {},
            "contacts": {},
            "status_pages": {},
            "rate_facts": {},
        }

        # Without demand boost, hot.example ranks first
        q_no_demand = SCH.plan_collector_queue("iframe", ctx, budget=10, now="2026-12-10T12:00:00Z")
        self.assertEqual([x["domain"] for x in q_no_demand], ["hot.example", "cold.example"])

        # With urgent DemandBoost (+1.2) on cold.example (Worker /api/v1/internal/enrich-queue contract), cold.example jumps to #1!
        demand = SCH.parse_demand_payload(
            {"ok": True, "total": 1, "items": [{"domain": "cold.example", "tier": "urgent", "fieldsNeeded": ["iframe", "rate"]}]}
        )
        self.assertEqual(demand["cold.example"]["boost"], 1.2)
        self.assertEqual(demand["cold.example"]["collectors"], {"iframe", "rate_topup"})
        q_with_demand = SCH.plan_collector_queue("iframe", ctx, budget=10, demand_queue=demand, now="2026-12-10T12:00:00Z")
        self.assertEqual(q_with_demand[0]["domain"], "cold.example")
        self.assertEqual(q_with_demand[0]["demand_boost"], 1.2)

    def test_fetch_demand_queue_fails_soft_when_unreachable(self):
        self.assertEqual(SCH.fetch_demand_queue(""), {})
        self.assertEqual(SCH.fetch_demand_queue("http://127.0.0.1:1/nonexistent", timeout=0.3), {})

    def test_probe_iframe_policy_domains_file_and_incremental_merge(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            out_path = root / "iframe-policies.json"
            out_path.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "count": 1,
                        "stations": {"keep.example": {"policy": "OPEN", "detail": "existing", "status": 200, "probed_at": "2026-12-09T00:00:00Z"}},
                    }
                ),
                encoding="utf-8",
            )
            dom_file = root / "batch.txt"
            dom_file.write_text("# comment\nnew.example\nNEW.EXAMPLE\n", encoding="utf-8")

            async def _fake_probe(dom, sem, timeout, ssl_ctx):
                return dom, {"policy": "BLOCKED", "detail": "X-Frame-Options: DENY", "status": 200, "probed_at": "2026-12-10T12:00:00Z"}

            with mock.patch.object(PIP, "OUT_PATH", out_path), mock.patch.object(PIP, "probe_one", side_effect=_fake_probe):
                asyncio.run(PIP.run_probe(450, 5, 2.0, domains_file=dom_file, merge=True))

            merged = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(merged["count"], 2)
            self.assertIn("keep.example", merged["stations"])
            self.assertEqual(merged["stations"]["keep.example"]["policy"], "OPEN")
            self.assertEqual(merged["stations"]["new.example"]["policy"], "BLOCKED")


class SloReportAndEvidenceIntegrationTests(unittest.TestCase):
    def test_slo_report_calculates_all_7_slos_and_8_states(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            ops_dir = data_dir / "ops"
            snap_dir = root / "snap"
            (data_dir / "shots").mkdir(parents=True)
            ops_dir.mkdir(parents=True)
            snap_dir.mkdir(parents=True)

            # 2 active stations in stations.json
            r1 = ["a.example", "A", "A", 90.0, 1, "active", 0, "", 100.0, 50, 50, "llll", None, 50, 100, 1, 80, 1.0, "L2+"] + [None] * 16 + ["2026-12-10T10:00:00Z"]
            r2 = ["b.example", "B", "B", 80.0, 1, "active", 0, "", 99.0, 80, 90, "llll", None, 20, 100, 1, 70, 7.3, "L0"] + [None] * 16 + ["2026-12-01T00:00:00Z"]
            (snap_dir / "stations.json").write_text(json.dumps({"rows": [r1, r2]}), encoding="utf-8")
            (snap_dir / "evidence-stations.json").write_text(
                json.dumps(
                    {
                        "schema": 3,
                        "s": {
                            "a.example": [10.0, "2026-12-10T10:00:00", "OPEN", "ok", "2026-12-10T10:00:00", "VERIFIED", 1.0],
                            "b.example": [None, "2026-12-01T00:00:00", "UNKNOWN", None, None, "USD_FX_CONFLICT", 7.2],
                        },
                    }
                ),
                encoding="utf-8",
            )
            (ops_dir / "station-states.json").write_text(
                json.dumps(
                    {
                        "stations": {
                            "a.example": {"state": "ACTIVE_VERIFIED"},
                            "b.example": {"state": "ACTIVE_ENRICHED"},
                            "c.example": {"state": "DEGRADED"},
                        }
                    }
                ),
                encoding="utf-8",
            )
            (data_dir / "shots" / "manifest.json").write_text(
                json.dumps({"stations": {"a.example": {"shots": [{"kind": "pricing", "file": "a/p.webp"}]}}}),
                encoding="utf-8",
            )

            rep = SLO.compute_slo_report(
                data_dir=data_dir, ops_dir=ops_dir, snap_dir=snap_dir, now="2026-12-10T12:00:00Z"
            )
            slos = rep["slos"]
            for key in (
                "gate1_iframe_coverage_t01",
                "gate3_rate_verified_coverage_t01",
                "gate6_topup_known_coverage_t01",
                "freshness_stale_pct",
                "rate_conflict_pct",
                "verified_pool_count",
                "shots_coverage_t01",
            ):
                self.assertIn(key, slos)
            self.assertEqual(slos["gate1_iframe_coverage_t01"]["value"], 50.0)
            self.assertEqual(slos["gate3_rate_verified_coverage_t01"]["value"], 50.0)
            self.assertEqual(slos["gate6_topup_known_coverage_t01"]["value"], 50.0)
            self.assertEqual(slos["freshness_stale_pct"]["value"], 50.0)
            self.assertEqual(slos["rate_conflict_pct"]["value"], 50.0)
            self.assertEqual(slos["verified_pool_count"]["value"], 1)
            self.assertEqual(slos["shots_coverage_t01"]["value"], 50.0)

            for st in SS.STATES:
                self.assertIn(st, rep["state_machine"]["full_corpus"])
            md = SLO.render_markdown(rep)
            self.assertIn("gate1_iframe_coverage_t01", md)
            self.assertIn("ACTIVE_VERIFIED", md)

    def test_build_model_evidence_consumes_rate_topup_facts_and_emits_slo_snap(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            raw_dir = data_dir / "raw"
            ops_dir = data_dir / "ops"
            snap_dir = root / "snap"
            raw_dir.mkdir(parents=True)
            ops_dir.mkdir(parents=True)
            snap_dir.mkdir(parents=True)

            # amb73: AMBIGUOUS_73 (price=7.3 + ¥ topup_note -> cny_signals=1) -> adopts L-B MULTI_SOURCE & L-B min_topup_cny
            # nullr: NULL_RATE (topup_price=None) -> adopts L-B MULTI_SOURCE
            # conflict: USD_FX_CONFLICT -> must NEVER be overridden!
            # verified: VERIFIED via status.verified_topup_cny (identity-neutral) -> must NEVER be overridden!
            r_amb = ["amb73.example", "Amb73", "B", 80.0, 1, "active", 0, "", 100.0, 50, 50, "llll", None, 50, 100, 1.0, 80.0, 7.3] + [None] * 23 + ["¥7.3 = $1 额度"]
            r_null = ["nullr.example", "NullR", "B", 75.0, 1, "active", 0, "", 100.0, 50, 50, "llll", None, 50, 100, 1.0, 75.0, None] + [None] * 24
            r_fx = ["fx.example", "Fx", "B", 80.0, 1, "active", 0, "", 100.0, 50, 50, "llll", None, 50, 100, 1.0, 80.0, 1.0] + [None] * 24
            r_ver = ["verified.example", "Verified", "A", 95.0, 1, "active", 0, "", 100.0, 50, 50, "llll", None, 50, 100, 1.0, 95.0, 1.0] + [None] * 24
            (snap_dir / "stations.json").write_text(json.dumps({"rows": [r_amb, r_null, r_fx, r_ver]}), encoding="utf-8")
            (snap_dir / "core.json").write_text(json.dumps({"flagships": [{"slug": "deepseek-v3.2"}]}), encoding="utf-8")

            with gzip.open(raw_dir / "amb73.example.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"domain": "amb73.example", "status": {"price": 7.3, "usd_exchange_rate": 7.3}, "pricing": {"data": []}}, fh)
            with gzip.open(raw_dir / "nullr.example.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"domain": "nullr.example", "status": {}, "pricing": {"data": []}}, fh)
            with gzip.open(raw_dir / "fx.example.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"domain": "fx.example", "status": {"price": 1.0, "usd_exchange_rate": 7.2, "quota_display_type": "USD"}, "pricing": {"data": []}}, fh)
            with gzip.open(raw_dir / "verified.example.json.gz", "wt", encoding="utf-8") as fh:
                json.dump({"domain": "verified.example", "status": {"price": 1.0, "verified_topup_cny": True}, "pricing": {"data": []}}, fh)

            (ops_dir / "rate-topup-facts.json").write_text(
                json.dumps(
                    {
                        "stations": {
                            "amb73.example": {
                                "min_topup_cny": 10.0,
                                "min_topup_grade": "L-B",
                                "rate_cny": 1.0,
                                "rate_flag": "MULTI_SOURCE",
                                "rate_grade": "L-B",
                                "conflict_status": "clean",
                            },
                            "nullr.example": {
                                "min_topup_cny": None,
                                "min_topup_grade": None,
                                "rate_cny": 2.0,
                                "rate_flag": "MULTI_SOURCE",
                                "rate_grade": "L-B",
                                "conflict_status": "clean",
                            },
                            "fx.example": {
                                "min_topup_cny": 5.0,
                                "min_topup_grade": "L-C",  # L-C must NOT be adopted
                                "rate_cny": 1.0,
                                "rate_flag": "MULTI_SOURCE",
                                "rate_grade": "L-B",
                                "conflict_status": "clean",
                            },
                            "verified.example": {
                                "min_topup_cny": 5.0,
                                "min_topup_grade": "L-B",
                                "rate_cny": 9.9,
                                "rate_flag": "MULTI_SOURCE",
                                "rate_grade": "L-B",
                                "conflict_status": "clean",
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            (ops_dir / "slo-report.json").write_text(
                json.dumps({"schema": 1, "slos": {"verified_pool_count": {"value": 345}}}),
                encoding="utf-8",
            )

            with (
                mock.patch.object(BME, "DATA_DIR", data_dir),
                mock.patch.object(BME, "RAW_DIR", raw_dir),
                mock.patch.object(BME, "SNAP_DIR", snap_dir),
            ):
                BME.main()

            ev = json.loads((snap_dir / "evidence-stations.json").read_text(encoding="utf-8"))["s"]
            # amb73.example adopted L-B min_topup=10.0 and L-B MULTI_SOURCE rate=1.0
            self.assertEqual(ev["amb73.example"][0], 10.0)
            self.assertEqual(ev["amb73.example"][5], "MULTI_SOURCE")
            self.assertEqual(ev["amb73.example"][6], 1.0)
            self.assertEqual(ev["amb73.example"][7], "LOW_ENTRY")

            # nullr.example adopted L-B MULTI_SOURCE rate=2.0
            self.assertEqual(ev["nullr.example"][5], "MULTI_SOURCE")
            self.assertEqual(ev["nullr.example"][6], 2.0)

            # fx.example kept USD_FX_CONFLICT intact and ignored L-C min_topup
            self.assertIsNone(ev["fx.example"][0])
            self.assertEqual(ev["fx.example"][5], "USD_FX_CONFLICT")

            # verified.example kept VERIFIED rate=1.0 intact (never overridden by MULTI_SOURCE!)
            self.assertEqual(ev["verified.example"][5], "VERIFIED")
            self.assertEqual(ev["verified.example"][6], 1.0)

            # Compact slo-report.json copied to SNAP_DIR
            slo_snap = json.loads((snap_dir / "slo-report.json").read_text(encoding="utf-8"))
            self.assertEqual(slo_snap["slos"]["verified_pool_count"]["value"], 345)


class WorkflowsYamlValidationTests(unittest.TestCase):
    def _load_wf(self, name: str) -> tuple[str, dict | None]:
        path = ROOT / ".github" / "workflows" / name
        self.assertTrue(path.is_file(), f"Missing workflow {name}")
        txt = path.read_text(encoding="utf-8")
        self.assertNotIn("\t", txt, f"{name} must not contain tabs")
        doc = None
        if yaml is not None:
            doc = yaml.safe_load(txt)
            self.assertIsInstance(doc, dict)
        return txt, doc

    def test_enrich_orchestrator_workflow(self):
        txt, doc = self._load_wf("enrich-orchestrator.yml")
        if doc is not None:
            on_cfg = doc.get("on") or doc.get(True)
            self.assertEqual(on_cfg["schedule"][0]["cron"], "40 18 * * *")
            self.assertIn("batch_size", on_cfg["workflow_dispatch"]["inputs"])
        else:
            self.assertIn('cron: "40 18 * * *"', txt)
            self.assertIn("batch_size:", txt)
        self.assertIn("actions/cache/restore@v4", txt)
        self.assertIn("python tools/station_state.py --sync", txt)
        self.assertIn("python tools/scheduler.py", txt)
        self.assertIn("--collector iframe", txt)
        self.assertIn("https://agentied.work/api/v1/internal/enrich-queue", txt)
        self.assertIn("python tools/probe_iframe_policy.py --domains-file /tmp/iframe_batch.txt --merge", txt)
        self.assertIn("python tools/enrich_deep.py", txt)
        self.assertIn("python tools/contacts.py harvest --deadline 180", txt)
        self.assertIn("python tools/enrich_status_pages.py --proxy \"\"", txt)
        self.assertIn("python tools/enrich_rate_and_topup.py", txt)
        self.assertIn("python tools/slo_report.py --markdown-out", txt)
        self.assertIn("/api/v1/internal/enrich-queue/ack", txt)
        self.assertIn("[skip ci]", txt)

    def test_longterm_maintenance_workflow(self):
        txt, doc = self._load_wf("longterm-maintenance.yml")
        if doc is not None:
            on_cfg = doc.get("on") or doc.get(True)
            self.assertEqual(on_cfg["schedule"][0]["cron"], "10 20 * * 0")
            self.assertIn("workflow_dispatch", on_cfg)
        else:
            self.assertIn('cron: "10 20 * * 0"', txt)
            self.assertIn("workflow_dispatch:", txt)
        self.assertIn("python tools/station_state.py --sync", txt)
        self.assertIn("--tail-sweep", txt)
        self.assertIn("python tools/slo_report.py --markdown-out", txt)
        self.assertIn("data/ops/slo-report.json", txt)
        self.assertIn("[skip ci]", txt)

    def test_v2_alerts_cron_workflow(self):
        txt, doc = self._load_wf("v2-alerts-cron.yml")
        if doc is not None:
            on_cfg = doc.get("on") or doc.get(True)
            self.assertEqual(on_cfg["schedule"][0]["cron"], "5 * * * *")
            jobs = doc["jobs"]
            self.assertIn("dispatch-alerts", jobs)
            self.assertIn("quality-slo-check", jobs)
            # Keep dispatch-alerts lightweight (no checkout / python setup inside dispatch-alerts)
            dispatch_steps = json.dumps(jobs["dispatch-alerts"]["steps"])
            self.assertNotIn("actions/checkout", dispatch_steps)
        else:
            self.assertIn('cron: "5 * * * *"', txt)
            self.assertIn("dispatch-alerts:", txt)
            self.assertIn("quality-slo-check:", txt)
            dispatch_block = txt.split("quality-slo-check:", 1)[0]
            self.assertNotIn("actions/checkout", dispatch_block)
        self.assertIn("python tools/slo_report.py", txt)


if __name__ == "__main__":
    unittest.main()

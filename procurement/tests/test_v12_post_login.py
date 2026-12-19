"""Unit tests for v1.2 upgrades: Stage 1 quote-level / scale / commercial gates & Stage 2.5 post-login deliverable contract."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from procurement.lib.loader import SnapshotBundle
from procurement.stages.stage0_rfq import run_stage0
from procurement.stages.stage1_shortlist import run_stage1
from procurement.stages.stage25_onboarding import (
    REQUIRED_POST_LOGIN_VIEWS,
    init_stage25_onboarding,
    record_post_login_evidence,
    verify_stage25_deliverables,
)
from procurement.stages.stage4_portfolio import run_stage4_portfolio
from procurement.tests.test_stage1_2 import _base_rfq_dict, _make_quote, _make_station


class TestV12Stage1AndPostLoginDeliverable(unittest.TestCase):
    def test_optional_session_and_same_model_in_two_groups(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            with patch("procurement.stages.stage25_onboarding.init_stage25_onboarding"):
                result = record_post_login_evidence(root, "spot.test", {
                    "postlogin_telemetry": {"balance": 1, "concurrency": 2, "usd_to_cny_rate": 3,
                         "session_state": "auth_expired", "channel_monitors": [{"availability_7d": 98.1}],
                         "unknown": "drop"},
                    "console_pricing": {"target_models_logged_in": [
                        {"slug": "m", "logged_in_group_name": group} for group in ("a", "b")]},
                })
            pack = json.loads(Path(result["pack_path"]).read_bytes())
            self.assertEqual(len(pack["console_pricing"]["target_models_logged_in"]), 2)
            self.assertEqual(pack["postlogin_telemetry"]["session_state"], "auth_expired")
            self.assertEqual(pack["postlogin_telemetry"]["concurrency"], 2)
            self.assertNotIn("unknown", pack["postlogin_telemetry"])

    def test_quote_level_banned_tag_keeps_big_multi_group_station_and_blocks_non_commercial(self) -> None:
        st_big_clean_gemini = _make_station(
            "big-multi.example.com",
            traffic_rank=10_000,
            model_count=320,
            channel_tags=["cloud_enterprise", "kiro"],  # has kiro elsewhere, clean gemini quote
            rate_grade="L-B",
        )
        st_pure_kiro = _make_station(
            "pure-kiro.example.com",
            traffic_rank=20_000,
            model_count=100,
            channel_tags=["kiro"],
            rate_grade="L-B",
        )
        st_non_commercial = _make_station(
            "internal-only.example.com",
            traffic_rank=50_000,
            model_count=120,
            notice_excerpt="本平台仅作为内部技术研究，不面向公众开放注册、充值、购买或任何商业化使用",
            rate_grade="L-B",
        )
        st_tiny = _make_station(
            "tiny-shop.example.com",
            traffic_rank=None,
            model_count=18,
            rate_grade="L-B",
        )

        bundle = SnapshotBundle(
            data_version="snap-v12-test",
            updated_at="2026-12-11T12:00:00Z",
            stations={
                st["domain"]: st
                for st in (st_big_clean_gemini, st_pure_kiro, st_non_commercial, st_tiny)
            },
            market_quotes={
                "gemini-4-carbon": [
                    _make_quote(
                        "big-multi.example.com",
                        group_name="Aistudio-Gemini-2",
                        input_cny=3.54,
                        output_cny=17.7,
                        channel_tags=["cloud_enterprise", "aistudio"],
                    ),
                    _make_quote(
                        "big-multi.example.com",
                        group_name="kiro-group",
                        input_cny=1.0,
                        output_cny=5.0,
                        channel_tags=["kiro"],
                    ),
                    _make_quote("pure-kiro.example.com", input_cny=2.0, output_cny=10.0, channel_tags=[]),
                    _make_quote("internal-only.example.com", input_cny=2.0, output_cny=10.0),
                    _make_quote("tiny-shop.example.com", input_cny=2.0, output_cny=10.0),
                ]
            },
            official_prices={
                "gemini-4-carbon": {"in_cny": 14.5, "out_cny": 87.0, "cache_cny": 1.45}
            },
            source_hashes={},
        )

        rfq = _base_rfq_dict(
            models=[
                {
                    "slug": "gemini-4-carbon",
                    "required": True,
                    "monthly_weight": 1.0,
                    "monthly_input_m": 10.0,
                    "monthly_output_m": 2.0,
                    "max_input_cny": 20.0,
                    "max_output_cny": 100.0,
                    "max_monthly_cny": 500.0,
                }
            ],
            compliance={
                "allowed_rate_grades": ["L-A", "L-B", "L-C"],
                "banned_channel_tags": ["official_reverse", "kiro", "welfare_free"],
                "channel_tag_scope": "quote",
                "require_open_registration": True,
                "max_traffic_rank": 200000,
                "min_model_count": 50,
                "require_invoice": False,
                "min_domain_age_days": 90,
                "min_support_grade": "NONE",
                "max_min_topup_cny": 500.0,
                "max_price_hike_30d_pct": 30.0,
            },
        )

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            rfq_path = tmp_path / "rfq.json"
            rfq_path.write_text(json.dumps(rfq), encoding="utf-8")
            with patch("procurement.stages.stage0_rfq.load_snapshot_bundle", return_value=bundle):
                s0 = run_stage0(rfq_path, runs_dir=tmp_path / "runs", repo_root=tmp_path)
            run_dir = Path(s0["run_dir"])
            s1 = run_stage1(run_dir)

            self.assertEqual(s1["shortlist_count"], 1)
            self.assertEqual(s1["elimination_summary"]["closed_or_non_commercial"], 1)
            self.assertEqual(s1["elimination_summary"]["banned_channel_tag"], 1)
            self.assertEqual(s1["elimination_summary"]["scale_below_min"], 1)

            cand_doc = json.loads((run_dir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8"))
            self.assertEqual(cand_doc["candidates"][0]["domain"], "big-multi.example.com")
            self.assertEqual(
                cand_doc["candidates"][0]["selected_quotes"]["gemini-4-carbon"]["group_name"],
                "Aistudio-Gemini-2",
            )

            # Initialize Stage 2.5 standardized post-login deliverable pack
            s25_init = init_stage25_onboarding(run_dir, top_k=5)
            self.assertEqual(s25_init["total_candidates"], 1)
            self.assertEqual(s25_init["complete_count"], 0)
            self.assertEqual(s25_init["pre_login_only_count"], 1)

            # Strict verify must fail before login & screenshots
            with self.assertRaises(PermissionError):
                verify_stage25_deliverables(run_dir, strict=True)

            # Create fake PNG bytes for the 4 required post-login views
            shots_dir = run_dir / "stage-2.5" / "big-multi.example.com" / "shots"
            shot_updates = {}
            for spec in REQUIRED_POST_LOGIN_VIEWS:
                if not spec["required_for_delivery"]:
                    continue
                f = shots_dir / spec["filename"]
                f.write_bytes(b"\x89PNG\r\n\x1a\nFAKE_POST_LOGIN_SHOT_" + spec["view_id"].encode("ascii"))
                shot_updates[spec["view_id"]] = {
                    "status": "captured",
                    "page_url": f"https://big-multi.example.com/{spec['view_id']}",
                    "notes": "Verified post-login screenshot",
                }

            rec = record_post_login_evidence(
                run_dir,
                domain="big-multi.example.com",
                evidence={
                    "account": {
                        "status": "logged_in",
                        "account_handle_masked": "proc***@company.example",
                        "user_id": "10482",
                        "assigned_group": "default",
                        "email_verified": True,
                        "turnstile_human_verified": True,
                    },
                    "console_wallet": {
                        "balance_display": "$0.00",
                        "balance_cny_equiv": 0.0,
                        "topup_exchange_rate_cny_per_usd": 1.0,
                        "min_topup_cny": 10.0,
                        "pay_methods_observed": ["alipay", "wechat"],
                        "rate_verified_post_login": True,
                    },
                    "console_pricing": {
                        "visible_groups": ["default", "Aistudio-Gemini-2"],
                        "target_models_logged_in": [
                            {
                                "slug": "gemini-4-carbon",
                                "logged_in_verified": True,
                                "logged_in_group_name": "Aistudio-Gemini-2",
                                "logged_in_raw_model_name": "gemini-4-carbon",
                                "logged_in_input_cny": 3.54,
                                "logged_in_output_cny": 17.7,
                                "logged_in_cache_cny": 0.354,
                            }
                        ],
                    },
                    "console_tokens": {
                        "test_key_created": True,
                        "key_name": "proc-gemini-pilot",
                        "key_group": "Aistudio-Gemini-2",
                        "key_quota_limit": "$5",
                    },
                    "screenshots": shot_updates,
                },
            )
            self.assertEqual(rec["deliverable_status"], "DELIVERABLE_COMPLETE")
            self.assertEqual(rec["missing_requirements"], [])

            # Strict verify now passes!
            v_ok = verify_stage25_deliverables(run_dir, strict=True)
            self.assertTrue(v_ok["all_complete"])
            self.assertTrue(v_ok["secret_leak_check"]["passed"])

            # Stage 4 embeds Stage 2.5 post-login deliverable status
            s4 = run_stage4_portfolio(run_dir)
            self.assertTrue(s4["post_login_deliverable_summary"]["all_complete"])
            decision_md = (run_dir / "stage-4" / "decision-pack.md").read_text(encoding="utf-8")
            self.assertIn("登录后实景标准化交付核验（Stage 2.5）", decision_md)
            self.assertIn("DELIVERABLE_COMPLETE", decision_md)


if __name__ == "__main__":
    unittest.main()

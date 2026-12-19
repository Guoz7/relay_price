"""Contract tests for the enterprise v2 decoupled ingestor & schema."""
from __future__ import annotations

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import ingest_d1 as ING  # noqa: E402


class V2IngestContractTests(unittest.TestCase):
    def test_schema_migrates_and_delta_hash_skips_unchanged_quotes(self):
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "test_d1.sqlite"
            now_iso = "2026-12-07T10:00:00Z"
            q1 = [
                ("alpha.test", "claude-sonnet-5-5", "standard", "default", 1.0, "token", 2.09, 10.4, 0.1043, None, 13.31, 90, 0, 0),
                ("alpha.test", "deepseek-v4-1-flash", "standard", "default", 1.0, "token", 0.5, 2.0, 0.05, None, 2.79, 98, 0, 0),
            ]
            p_hash = ING._quote_hash(q1)
            st_row = (
                "alpha.test", "AlphaRelay", 74.0, "B", 1, "active", 0, None,
                100.0, 520, 890, "llllllllllll", 15000, 420, 100, 35.0, 85.0, 1.0,
                "L0", None, None, None, 2, 1, 0, 1, 0,
                1, 100, 13.31, 2.09, 10.4, None, None, None, 2.79, 0.5, 2.0,
                "100,90,95,80,85,100,95", p_hash, now_iso, now_iso,
            )
            det_row = (
                "alpha.test", "¥1=$1", '["openai"]', '[]',
                '[{"name":"default","ratio":1,"selectable":true,"caveats":[],"desc":""}]',
                '[{"key":"stability","label":"接口稳定","score":100,"known":true,"note":""}]',
                '{}', "https://alpha.test", None,
            )
            dataset = {
                "generated_at": now_iso,
                "elapsed_sec": 0.1,
                "stations": [st_row],
                "station_details": [det_row],
                "models": [
                    ("claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 0, 20.0, 100.0, 2.0, 1, 13.31, 13.31, "alpha.test", "alpha.test", now_iso),
                ],
                "quotes_by_dom": {"alpha.test": q1},
                "quotes_count": len(q1),
                "health": [("alpha.test", "2026-12-07", 4, 4, 520, 890, "[]")],
                "price_history": [("alpha.test", "claude-sonnet-5-5", "2026-12-07", 2.09, None)],
                "changes": [("alpha.test", "AlphaRelay", "claude-sonnet-5-5", "claude-sonnet-5-5", "down", 3.0, 2.09, -30.3, now_iso)],
                "verifications": [],
            }
            first = ING.sync_to_sqlite(db_path, dataset)
            self.assertEqual(first["changed_stations"], 1)
            self.assertEqual(first["unchanged_stations"], 0)
            self.assertEqual(first["quotes_written"], 2)
            # Second run with identical price_hash must write ZERO quotes!
            second = ING.sync_to_sqlite(db_path, dataset)
            self.assertEqual(second["changed_stations"], 0)
            self.assertEqual(second["unchanged_stations"], 1)
            self.assertEqual(second["quotes_written"], 0)
            # Verify covering index query plan avoids table lookups on quotes
            self.assertTrue(any("USING COVERING INDEX" in line for line in second["hot_query_plan"]), second["hot_query_plan"])
            # Verify rows persisted cleanly
            con = sqlite3.connect(str(db_path))
            self.assertEqual(con.execute("SELECT COUNT(*) FROM quotes").fetchone()[0], 2)
            con.close()

    def test_full_sync_prunes_stale_quotes_stations_and_zeroes_dropped_models(self):
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "test_prune.sqlite"
            now_iso = "2026-12-07T10:00:00Z"
            q1 = [
                ("alpha.test", "claude-sonnet-5-5", "standard", "default", 1.0, "token", 2.09, 10.4, 0.1043, None, 13.31, 90, 0, 0),
            ]
            q2 = [
                ("ghost.test", "old-model", "standard", "default", 1.0, "token", 1.0, 2.0, None, None, 5.0, 50, 0, 1),
            ]
            st_alpha = (
                "alpha.test", "AlphaRelay", 74.0, "B", 1, "active", 0, None,
                100.0, 520, 890, "llllllllllll", 15000, 420, 100, 35.0, 85.0, 1.0,
                "L0", None, None, None, 1, 1, 0, 1, 0,
                1, 100, 13.31, 2.09, 10.4, None, None, None, None, None, None,
                "100,90,95,80,85,100,95", ING._quote_hash(q1), now_iso, now_iso,
            )
            st_ghost = (
                "ghost.test", "GhostRelay", 40.0, "C", 0, "active", 0, None,
                80.0, 900, 1200, "llllllllllll", None, None, 80, None, None, None,
                "L0", None, None, None, 1, 1, 0, 0, 0,
                0, None, None, None, None, None, None, None, None, None, None,
                "50,50,50,50,50,50,50", ING._quote_hash(q2), now_iso, now_iso,
            )
            det_alpha = ("alpha.test", None, "[]", "[]", "[]", "[]", "{}", None, None)
            det_ghost = ("ghost.test", None, "[]", "[]", "[]", "[]", "{}", None, None)

            ds1 = {
                "generated_at": now_iso,
                "is_full": True,
                "stations": [st_alpha, st_ghost],
                "station_details": [det_alpha, det_ghost],
                "models": [
                    ("claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 0, 20.0, 100.0, 2.0, 1, 13.31, 13.31, "alpha.test", "alpha.test", now_iso),
                    ("old-model", "old-model", "Old Model", "other", 0, 99, 10.0, 20.0, None, 1, 5.0, 5.0, "ghost.test", "ghost.test", now_iso),
                ],
                "quotes_by_dom": {"alpha.test": q1, "ghost.test": q2},
                "health": [],
                "price_history": [],
                "changes": [],
                "verifications": [],
            }
            ING.sync_to_sqlite(db_path, ds1)

            # Next full run: alpha turns gateway-only (empty price_hash), ghost & old-model disappear!
            st_alpha_gw = (
                "alpha.test", "AlphaRelay", 0.0, "C", 0, "gateway", 0, "网关站",
                None, None, None, "............", 15000, 420, 100, None, None, None,
                "L0", None, None, None, 0, 0, 0, 0, 0,
                0, None, None, None, None, None, None, None, None, None, None,
                "50,50,50,50,50,50,50", "", "2026-12-08T10:00:00Z", "2026-12-08T10:00:00Z",
            )
            ds2 = {
                "generated_at": "2026-12-08T10:00:00Z",
                "is_full": True,
                "stations": [st_alpha_gw],
                "station_details": [det_alpha],
                "models": [
                    ("claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude", 1, 0, 20.0, 100.0, 2.0, 0, None, None, None, None, "2026-12-08T10:00:00Z"),
                ],
                "quotes_by_dom": {},
                "health": [],
                "price_history": [],
                "changes": [],
                "verifications": [],
            }
            res2 = ING.sync_to_sqlite(db_path, ds2)
            self.assertEqual(res2["pruned_stations"], 1)
            self.assertEqual(res2["zeroed_models"], 1)
            con = sqlite3.connect(str(db_path))
            self.assertEqual(con.execute("SELECT COUNT(*) FROM stations").fetchone()[0], 1)
            self.assertEqual(con.execute("SELECT COUNT(*) FROM quotes").fetchone()[0], 0)
            self.assertEqual(con.execute("SELECT station_count FROM models WHERE slug='old-model'").fetchone()[0], 0)
            con.close()

    def test_missing_output_price_preserved_as_none_and_zero_preserved(self):
        from datetime import datetime, timezone
        from unittest import mock

        import pricing as P
        import pricing_math as PM

        now_dt = datetime.now(timezone.utc)

        model = "deepseek-v4.1-flash"
        quotes = [
            P.Quote(
                domain="missing-out.test",
                model=model,
                canonical=model,
                family="deepseek",
                kind="token",
                group="default",
                group_ratio=1.0,
                group_desc=None,
                input_cny=1.0,
                output_cny=None,
                cache_cny=None,
            ),
            P.Quote(
                domain="zero-out.test",
                model=model,
                canonical=model,
                family="deepseek",
                kind="token",
                group="default",
                group_ratio=1.0,
                group_desc=None,
                input_cny=1.0,
                output_cny=0.0,
                cache_cny=None,
            ),
        ]
        stations = {
            "missing-out.test": {
                "name": "MissingOut",
                "status": "active",
                "groups": [{"name": "default", "ratio": 1.0, "selectable": True}],
                "ctags": [],
                "fetched_at": now_dt,
            },
            "zero-out.test": {
                "name": "ZeroOut",
                "status": "active",
                "groups": [{"name": "default", "ratio": 1.0, "selectable": True}],
                "ctags": [],
                "fetched_at": now_dt,
            },
        }
        with (
            mock.patch.object(ING.B, "load_snapshots", return_value=(quotes, stations)),
            mock.patch.object(ING.B, "load_json", return_value={}),
            mock.patch.object(ING.CT, "load_contacts", return_value={}),
            mock.patch.object(ING.probes, "load_probe_summary", return_value={}),
            mock.patch.object(ING.V, "load_latest", return_value={}),
            mock.patch.object(ING.MS, "load_model_specs", return_value={}),
            mock.patch.object(ING.MB, "load_model_benchmarks", return_value={}),
            mock.patch.object(ING.B, "merge_mirrors", side_effect=lambda qs, st, it: qs),
            mock.patch.object(ING.B, "load_closed_stations", return_value={}),
            mock.patch.object(ING.B, "load_run_stats", return_value={}),
            mock.patch.object(ING, "_load_ledger_readonly", return_value=ING.TS.empty_ledger()),
        ):
            dataset = ING.build_relational_dataset({"usd_cny_rate": 6.67})

        missing_rows = dataset["quotes_by_dom"]["missing-out.test"]
        self.assertEqual(len(missing_rows), 1)
        # Tuple indices: 6=input_cny, 7=output_cny, 8=cache_cny, 10=monthly_cny
        self.assertEqual(missing_rows[0][6], 1.0)
        self.assertIsNone(missing_rows[0][7])
        expected_missing_monthly = round(PM.monthly_estimate_cny(1.0, None, None), 2)
        self.assertEqual(missing_rows[0][10], expected_missing_monthly)

        zero_rows = dataset["quotes_by_dom"]["zero-out.test"]
        self.assertEqual(len(zero_rows), 1)
        self.assertEqual(zero_rows[0][6], 1.0)
        self.assertEqual(zero_rows[0][7], 0.0)
        expected_zero_monthly = round(PM.monthly_estimate_cny(1.0, 0.0, None), 2)
        self.assertEqual(zero_rows[0][10], expected_zero_monthly)

    def test_paid_welfare_quote_not_marked_is_free(self):
        """Paid welfare/test quotes (welfare=True, free=False) must keep is_free=0; only free=True sets is_free=1."""
        from datetime import datetime, timezone
        from unittest import mock
        import pricing as P

        now_dt = datetime(2026, 12, 19, 12, 0, tzinfo=timezone.utc)
        quotes = [
            P.Quote(
                domain="welfare.test",
                model="deepseek-v4.1-flash",
                canonical="deepseek-v4.1-flash",
                family="deepseek",
                kind="token",
                lane="welfare",
                group="国模福利组",
                group_ratio=0.03,
                group_desc="引流",
                input_usd=0.03,
                output_usd=0.12,
                cache_usd=0.0006,
                input_cny=0.03,
                output_cny=0.12,
                cache_cny=0.0006,
                free=False,
                welfare=True,
            ),
            P.Quote(
                domain="welfare.test",
                model="deepseek-v4.1-flash-free",
                canonical="deepseek-v4.1-flash",
                family="deepseek",
                kind="token",
                lane="welfare",
                group="free",
                group_ratio=0.0,
                group_desc="免费",
                input_usd=0.0,
                output_usd=0.0,
                cache_usd=0.0,
                input_cny=0.0,
                output_cny=0.0,
                cache_cny=0.0,
                free=True,
                welfare=True,
            ),
        ]
        stations = {
            "welfare.test": {
                "name": "WelfareTest",
                "status": "active",
                "groups": [
                    {"name": "国模福利组", "ratio": 0.03, "selectable": True},
                    {"name": "free", "ratio": 0.0, "selectable": True},
                ],
                "ctags": [],
                "fetched_at": now_dt,
            },
        }
        with (
            mock.patch.object(ING.B, "load_snapshots", return_value=(quotes, stations)),
            mock.patch.object(ING.B, "load_json", return_value={}),
            mock.patch.object(ING.CT, "load_contacts", return_value={}),
            mock.patch.object(ING.probes, "load_probe_summary", return_value={}),
            mock.patch.object(ING.V, "load_latest", return_value={}),
            mock.patch.object(ING.MS, "load_model_specs", return_value={}),
            mock.patch.object(ING.MB, "load_model_benchmarks", return_value={}),
            mock.patch.object(ING.B, "merge_mirrors", side_effect=lambda qs, st, it: qs),
            mock.patch.object(ING.B, "load_closed_stations", return_value={}),
            mock.patch.object(ING.B, "load_run_stats", return_value={}),
            mock.patch.object(ING, "_load_ledger_readonly", return_value=ING.TS.empty_ledger()),
        ):
            dataset = ING.build_relational_dataset({"usd_cny_rate": 6.67})

        by_grp = {row[3]: row for row in dataset["quotes_by_dom"]["welfare.test"]}
        # Tuple index 12 is is_free
        self.assertEqual(by_grp["国模福利组"][12], 0)
        self.assertEqual(by_grp["free"][12], 1)


if __name__ == "__main__":
    unittest.main()

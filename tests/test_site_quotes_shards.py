"""Offline unit tests for Sprint #17 deterministic 32-shard per-station quote snapshots."""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = ROOT / "v2" / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import build_snapshots as BS  # noqa: E402


EXPECTED_FNV_VECTORS = {
    "b.apiyi.com": (0xD512345A, "site-quotes-1a.json"),
    "aiapi.world": (0x657C0F57, "site-quotes-17.json"),
    "aiproapi.com": (0x18704FA9, "site-quotes-09.json"),
    "go.sbgpt.site": (0xC8AEAA04, "site-quotes-04.json"),
    "agentied.top": (0x0F688249, "site-quotes-09.json"),
}


def _seed_test_db(db_path: Path, extra_models: int = 520) -> None:
    con = sqlite3.connect(str(db_path))
    try:
        for mig in sorted(BS.MIGRATIONS_DIR.glob("*.sql")):
            con.executescript(mig.read_text(encoding="utf-8-sig"))

        now = "2026-12-21T08:00:00Z"
        con.execute(
            "INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)",
            ("data_version", "test-s17", now),
        )
        con.execute(
            "INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)",
            ("last_ingest_at", now, now),
        )

        # Stations: 2 indexed active stations + 1 closed unindexed station
        stations = [
            (
                "b.apiyi.com", "Apiyi", 88.5, "A", 1, "active", 0, None,
                99.6, 420, 780, "oooooooooooo", 12000, 500, 98, 45.0, 80.0, 1.0,
                "L2+", 65.0, 480, 0.85, extra_models + 2, 3, 1, 1, 1, 1, 90,
                12.5, 2.0, 10.0, 24.0, 4.0, 16.0, 3.5, 0.5, 2.0,
                "95,90,92,88,86,94,91", "hash1", now, now,
            ),
            (
                "agentied.top", "Agentied", 92.0, "A", 1, "active", 0, None,
                99.9, 310, 620, "oooooooooooo", 8000, 600, 99, 50.0, 85.0, 1.0,
                "L4+", 78.0, 350, 0.92, 2, 1, 0, 1, 0, 1, 95,
                15.0, 2.5, 12.5, None, None, None, 2.8, 0.4, 1.6,
                "98,95,96,92,90,97,96", "hash2", now, now,
            ),
            (
                "closed.invalid", "ClosedStation", 10.0, "D", 0, "closed", 0, None,
                0.0, None, None, "............", None, None, 0, None, None, None,
                "L0", None, None, None, 1, 1, 0, 0, 0, 0, None,
                None, None, None, None, None, None, None, None, None,
                "50,50,50,50,50,50,50", "hash3", now, now,
            ),
        ]
        con.executemany(
            """
            INSERT INTO stations (
                domain, name, score, grade, stage, status, is_flagged, flag_reason,
                uptime_30d, median_ms, p90_ms, hb_strip, traffic_rank, domain_age_days,
                stability_score, off_pct, cheaper_pct, topup_price, verif_level,
                verif_tps, verif_ttft_ms, verif_cache_rate, model_count, group_count,
                has_free, has_web_chat, has_caveat_groups, has_anthropic, cache_coverage,
                claude_mon, claude_in, claude_out, gpt_mon, gpt_in, gpt_out,
                ds_mon, ds_in, ds_out, dims_compact, price_hash, fetched_at, updated_at
            ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )
            """,
            stations,
        )

        models = [
            (
                "claude-sonnet-5-5", "claude-sonnet-5-5", "Claude Sonnet 5.5", "claude",
                1, 1, 20.0, 100.0, 2.0, 500, 18.0, 12.5, "b.apiyi.com", "agentied.top", now,
            ),
            (
                "deepseek-v4.1-flash", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek",
                1, 2, 2.0, 8.0, 0.2, 480, 4.0, 2.8, "agentied.top", "agentied.top", now,
            ),
        ]
        for i in range(extra_models):
            slug = f"extra-model-{i:04d}"
            # Higher station_count for smaller i so we can assert deterministic cap retention
            models.append(
                (
                    slug, slug, f"Extra Model {i:04d}", "other",
                    0, 999, 1.0, 4.0, 0.1, extra_models - i, 10.0, 5.0, "b.apiyi.com", "b.apiyi.com", now,
                )
            )
        con.executemany(
            """
            INSERT INTO models (
                slug, canonical, display_name, family, is_flagship, flagship_order,
                official_in_cny, official_out_cny, official_cache_cny, station_count,
                median_monthly_cny, cheapest_monthly_cny, cheapest_domain, recommended_domain, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            models,
        )

        quotes = [
            # Flagship rows on b.apiyi.com (standard + caveat + anomaly)
            ("b.apiyi.com", "claude-sonnet-5-5", "standard", "official", 1.23456, "token", 2.12346, 10.65432, 0.21234, None, 12.556, 37.24, 0, 0),
            ("b.apiyi.com", "claude-sonnet-5-5", "caveat", "reverse", 0.5, "token", 1.0, 5.0, 0.1, None, 6.25, 68.75, 0, 0),
            ("b.apiyi.com", "claude-sonnet-5-5", "welfare", "free-tier", 0.0, "call", None, None, None, 0.0, None, 100.0, 1, 0),
            ("b.apiyi.com", "claude-sonnet-5-5", "standard", "anomaly-grp", 1.0, "token", 0.001, 0.001, None, None, 0.01, 99.9, 0, 1),
            ("b.apiyi.com", "deepseek-v4.1-flash", "standard", "default", 1.0, "token", 0.5, 2.0, 0.05, None, 3.5, 50.0, 0, 0),
            # Agentied rows
            ("agentied.top", "claude-sonnet-5-5", "standard", "default", 1.0, "token", 2.5, 12.5, 0.25, None, 15.0, 25.0, 0, 0),
            ("agentied.top", "deepseek-v4.1-flash", "standard", "default", 1.0, "token", 0.4, 1.6, 0.04, None, 2.8, 60.0, 0, 0),
            # Closed station row (must NOT appear in shards because closed.invalid is not in domain_to_idx)
            ("closed.invalid", "claude-sonnet-5-5", "standard", "default", 1.0, "token", 1.0, 5.0, None, None, 8.0, 60.0, 0, 0),
        ]
        for i in range(extra_models):
            quotes.append(
                (
                    "b.apiyi.com", f"extra-model-{i:04d}", "standard", "default", 1.0,
                    "token", 0.5, 2.0, 0.05, None, round(5.0 + i * 0.01, 2), 40.0, 0, 0,
                )
            )
        con.executemany(
            """
            INSERT INTO quotes (
                station_domain, model_slug, lane, group_name, group_ratio, kind,
                input_cny, output_cny, cache_cny, call_cny, monthly_cny, savings_pct, is_free, is_anomaly
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            quotes,
        )
        con.commit()
    finally:
        con.close()


class SiteQuotesShardTests(unittest.TestCase):
    def test_fnv1a32_and_shard_name_vectors(self) -> None:
        self.assertEqual(BS._fnv1a32(""), 0x811C9DC5)
        for dom, (expected_hash, expected_shard) in EXPECTED_FNV_VECTORS.items():
            self.assertEqual(BS._fnv1a32(dom), expected_hash, f"FNV-1a mismatch for {dom}")
            self.assertEqual(BS.site_quotes_shard_name(dom), expected_shard, f"Shard mismatch for {dom}")
            # Normalization: case + surrounding whitespace
            self.assertEqual(BS.site_quotes_shard_name(f"  {dom.upper()} \n"), expected_shard)

        # UTF-8 multi-byte determinism
        self.assertEqual(BS._fnv1a32("中转.example"), BS._fnv1a32("中转.example"))
        self.assertRegex(BS.site_quotes_shard_name("中转.example"), r"^site-quotes-[0-1][0-9a-f]\.json$")

    def test_build_snapshots_writes_32_shards_with_cap_and_exact_schema(self) -> None:
        with tempfile.TemporaryDirectory(prefix="rp_s17_test_") as td:
            td_path = Path(td)
            db_path = td_path / "source.sqlite"
            ad_slots_path = td_path / "ad_slots.json"
            out_dir = td_path / "out_snap"
            out_dir.mkdir(parents=True, exist_ok=True)

            # Seed stale shard to ensure cleanup removes it
            stale_shard = out_dir / "site-quotes-stale.json"
            stale_shard.write_text('{"stale":true}', encoding="utf-8")

            ad_slots_path.write_text(
                json.dumps(
                    [
                        {"id": 1, "placement": "hero_spotlight", "title": "Slot 1", "target_url": "https://a.test"},
                        {"id": 2, "placement": "sidebar_card", "title": "Slot 2", "target_url": "https://b.test"},
                    ]
                ),
                encoding="utf-8",
            )
            _seed_test_db(db_path, extra_models=520)

            args = argparse.Namespace(
                db_path=db_path,
                ad_slots=ad_slots_path,
                out_dir=out_dir,
                min_stations=1,
                min_models=1,
                max_file_mb=20.0,
                skip_procurement=True,
            )
            BS.build_snapshots(args)

            self.assertFalse(stale_shard.exists())

            # All 32 shards must exist with valid schema & shard hex id
            for idx in range(32):
                hex_id = f"{idx:02x}"
                shard_path = out_dir / f"site-quotes-{hex_id}.json"
                self.assertTrue(shard_path.is_file(), f"Missing shard {shard_path.name}")
                doc = json.loads(shard_path.read_text(encoding="utf-8"))
                self.assertEqual(doc["schema"], 1)
                self.assertEqual(doc["shard"], hex_id)
                self.assertIsInstance(doc["byDomain"], dict)

            models_doc = json.loads((out_dir / "models.json").read_text(encoding="utf-8"))
            models_rows = models_doc["rows"]
            slug_by_idx = [row[0] for row in models_rows]

            # Verify b.apiyi.com shard placement, 500-row cap, ordering, anomaly exclusion, tuple schema
            apiyi_shard = json.loads((out_dir / BS.site_quotes_shard_name("b.apiyi.com")).read_text(encoding="utf-8"))
            self.assertIn("b.apiyi.com", apiyi_shard["byDomain"])
            apiyi_rows = apiyi_shard["byDomain"]["b.apiyi.com"]
            self.assertEqual(len(apiyi_rows), BS.MAX_QUOTES_PER_STATION)

            # Flagship rows come first, anomaly excluded
            groups_first_4 = [(slug_by_idx[r[0]], r[1], r[3], r[4], r[11]) for r in apiyi_rows[:4]]
            self.assertNotIn("anomaly-grp", [r[1] for r in apiyi_rows])
            self.assertEqual(
                groups_first_4,
                [
                    ("claude-sonnet-5-5", "free-tier", 2, 1, 1),   # COALESCE(None, 0.0, None) = 0.0
                    ("claude-sonnet-5-5", "reverse", 1, 0, 0),     # monthly 6.25
                    ("claude-sonnet-5-5", "official", 0, 0, 0),    # monthly 12.56
                    ("deepseek-v4.1-flash", "default", 0, 0, 0),   # flagship_order 2
                ],
            )

            # Verify exact 12-element tuple rounding and explicit 0.0 group_ratio preservation
            free_tuple = apiyi_rows[0]
            self.assertEqual(len(free_tuple), 12)
            self.assertEqual(free_tuple[2], 0.0)   # preserve explicit 0.0 ratio for 0x charity groups
            self.assertEqual(free_tuple[8], 0.0)   # call_cny
            self.assertEqual(free_tuple[11], 1)    # is_free

            official_tuple = apiyi_rows[2]
            self.assertEqual(official_tuple[2], 1.2346)
            self.assertEqual(official_tuple[5], 2.1235)
            self.assertEqual(official_tuple[6], 10.6543)
            self.assertEqual(official_tuple[7], 0.2123)
            self.assertEqual(official_tuple[9], 12.56)
            self.assertEqual(official_tuple[10], 37.2)
            self.assertEqual(official_tuple[11], 0)

            # Non-flagship tail retains highest station_count models (0..495) and drops 496..519
            kept_slugs = {slug_by_idx[r[0]] for r in apiyi_rows}
            self.assertIn("extra-model-0000", kept_slugs)
            self.assertIn("extra-model-0495", kept_slugs)
            self.assertNotIn("extra-model-0496", kept_slugs)

            # Verify agentied.top landed in its deterministic shard
            ag_shard = json.loads((out_dir / BS.site_quotes_shard_name("agentied.top")).read_text(encoding="utf-8"))
            self.assertEqual(len(ag_shard["byDomain"]["agentied.top"]), 2)

            # Closed unindexed station must NOT appear in any shard
            closed_shard = json.loads((out_dir / BS.site_quotes_shard_name("closed.invalid")).read_text(encoding="utf-8"))
            self.assertNotIn("closed.invalid", closed_shard["byDomain"])


if __name__ == "__main__":
    unittest.main()

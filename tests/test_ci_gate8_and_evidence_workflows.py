"""Regression tests for ALGO_VERSION Gate-8 suppression & V2 evidence snapshot CI wiring."""
from __future__ import annotations

import gzip
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build as B  # noqa: E402
import diff_gate as DG  # noqa: E402
import pricing as P  # noqa: E402


class AlgoVersionGate8Tests(unittest.TestCase):
    def test_algo_version_bumped_for_usd_fx_normalization(self):
        self.assertGreaterEqual(P.ALGO_VERSION, 9)

    def test_update_history_suppresses_diff_across_algo_bump_and_passes_gate8(self):
        """When cached previous history snapshot has algo=8 and current build has algo=9,
        update_history() must not log algorithm-fix repricings (e.g. 6.69x RixAPI FX jump)
        into changes.json, so Gate 8 Circuit Breaker #3 does not false-trip."""
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            hist_dir = data_dir / "history"
            hist_dir.mkdir(parents=True)

            # Previous run snapshot written under algo=8 with ¥1.0 top-up on 30 flagship quotes
            prev_q = {}
            cur_quotes = []
            for i in range(30):
                dom = f"rix{i:02d}.test"
                prev_q[f"{dom}|claude-sonnet-5-5|standard"] = [
                    "token", 3.0, 15.0, None, 3.0, 15.0, None, "default",
                ]
                cur_quotes.append(
                    P.Quote(
                        domain=dom,
                        model="claude-sonnet-5-5",
                        canonical="claude-sonnet-5-5",
                        family="claude",
                        group="default",
                        group_ratio=1.0,
                        group_desc="",
                        lane="standard",
                        kind="token",
                        input_cny=20.07,
                        output_cny=100.35,
                        call_cny=None,
                        input_usd=3.0,
                        output_usd=15.0,
                        call_usd=None,
                    )
                )

            with gzip.open(hist_dir / "20261210T073000.json.gz", "wt", encoding="utf-8") as fh:
                json.dump(
                    {"run_at": "2026-12-10T07:30:00+00:00", "algo": P.ALGO_VERSION - 1, "q": prev_q},
                    fh,
                    ensure_ascii=False,
                )
            (data_dir / "last-run.json").write_text(
                json.dumps({"run_at": "2026-12-10T08:30:00+00:00"}),
                encoding="utf-8",
            )
            (data_dir / "changes.json").write_text("[]", encoding="utf-8")

            now = datetime(2026, 12, 10, 8, 30, 0, tzinfo=timezone.utc)
            with mock.patch.object(B, "DATA", data_dir), mock.patch.object(B, "HIST", hist_dir):
                log = B.update_history(cur_quotes, {}, now)

            self.assertEqual(log, [])
            cur_snap = json.loads(
                gzip.open(hist_dir / "20261210T083000.json.gz", "rt", encoding="utf-8").read()
            )
            self.assertEqual(cur_snap["algo"], P.ALGO_VERSION)

            rep = DG.run_diff_gate(cur_state={}, base_state=None, changes=log)
            self.assertTrue(rep["passed"])
            self.assertEqual(rep["stats"]["flagship_repriced"], 0)


class CiWorkflowEvidenceAndCacheTests(unittest.TestCase):
    def _read(self, name: str) -> str:
        txt = (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")
        self.assertNotIn("\t", txt, f"{name} must not contain tabs")
        return txt

    def test_both_workflows_build_7gate_evidence_after_snapshots_and_before_web_build(self):
        for wf in ("hourly-hot-refresh.yml", "daily-refresh.yml"):
            txt = self._read(wf)
            self.assertIn("python v2/scripts/build_snapshots.py", txt, wf)
            self.assertIn("python v2/scripts/build_model_evidence.py", txt, wf)
            self.assertIn("test -s v2/apps/web/public/_internal_snap/evidence-stations.json", txt, wf)
            self.assertLess(
                txt.index("python v2/scripts/build_snapshots.py"),
                txt.index("python v2/scripts/build_model_evidence.py"),
                f"{wf}: build_model_evidence.py must run after build_snapshots.py",
            )
            self.assertLess(
                txt.index("python v2/scripts/build_model_evidence.py"),
                txt.index("python tools/build_procurement_catalog.py --compile-only"),
                f"{wf}: build_procurement_catalog.py must run after build_model_evidence.py",
            )
            self.assertIn("test -s v2/apps/web/public/_internal_snap/procurement-catalog.json", txt, wf)
            self.assertLess(
                txt.index("python tools/build_procurement_catalog.py --compile-only"),
                txt.index("npm run build:web"),
                f"{wf}: build_procurement_catalog.py must run before npm run build:web",
            )

    def test_procurement_catalog_includes_qwen4_max_and_is_ci_safe(self):
        import build_procurement_catalog as BPC

        ids = {t["id"] for t in BPC.TRACK_DEFS}
        self.assertIn("qwen4-max", ids, "qwen4-max must be registered in procurement TRACK_DEFS")
        q4 = next(t for t in BPC.TRACK_DEFS if t["id"] == "qwen4-max")
        self.assertEqual(q4["category"], "text")
        self.assertEqual(q4["modelSlug"], "qwen4-max")
        self.assertIsNotNone(q4["pattern"])
        self.assertTrue(q4["pattern"].search("qwen4-max"))
        self.assertTrue(q4["pattern"].search("qwen-4-max"))
        self.assertFalse(q4["exclude"].search("qwen4-max"))
        self.assertTrue(q4["exclude"].search("qwen4-max-uncensored"))

    def test_hourly_and_daily_share_unified_snapshot_cache_prefix_and_guard_cold_cache(self):
        hourly = self._read("hourly-hot-refresh.yml")
        daily = self._read("daily-refresh.yml")

        # Hourly must NOT prioritize snapshots-hot- ahead of snapshots- (which starves it of 6h full refreshes)
        self.assertIn("key: snapshots-hot-${{ github.run_id }}", hourly)
        hourly_lf = hourly.replace("\r\n", "\n")
        self.assertNotIn("restore-keys: |\n            snapshots-hot-", hourly_lf)
        self.assertIn("restore-keys: |\n            snapshots-\n", hourly_lf)

        # Hourly must verify data/raw completeness before running --top 150
        self.assertIn("Verify rolling data/raw cache completeness before hourly refresh", hourly)
        self.assertLess(
            hourly.index("Verify rolling data/raw cache completeness before hourly refresh"),
            hourly.index("python tools/refresh.py fetch --top 150"),
        )

        # Daily separates rank-cache into its own cache so hourly runs do not clobber or bloat it
        self.assertIn("key: snapshots-daily-${{ github.run_id }}", daily)
        self.assertIn("key: rank-cache-${{ github.run_id }}", daily)
        self.assertIn("path: data/rank-cache", daily)

    def test_psl_and_intel_drop_bare_shared_host_suffixes(self):
        import psl

        self.assertTrue(psl.is_bare_suffix("cloudns.org"))
        self.assertTrue(psl.is_bare_suffix("pages.dev"))
        self.assertFalse(psl.is_bare_suffix("ai.facai.cloudns.org"))
        cleaned = psl.sanitize_intel({
            "cloudns.org": {"root": "cloudns.org", "tranco_rank": 124236},
            "ai.facai.cloudns.org": {"root": "facai.cloudns.org", "tranco_rank": 124236},
        })
        self.assertNotIn("cloudns.org", cleaned)
        self.assertIn("ai.facai.cloudns.org", cleaned)
        self.assertIsNone(cleaned["ai.facai.cloudns.org"]["tranco_rank"])
        intel_src = (ROOT / "tools" / "intel.py").read_text(encoding="utf-8")
        self.assertIn("psl.is_bare_suffix", intel_src)


if __name__ == "__main__":
    unittest.main()

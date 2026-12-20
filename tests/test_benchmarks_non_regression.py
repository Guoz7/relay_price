"""Offline unit tests for the model-benchmarks non-regression guard."""

import copy
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import model_benchmarks as MB  # noqa: E402


def _make_doc(
    *,
    tag: str = "old",
    total_models: int = 120,
    aa_scored: int = 97,
    aa_open: int = 47,
    aa_open_count: int | None = None,
    vals_scored: int = 38,
    or_perf: int = 80,
    swebench: int = 62,
    aider: int = 48,
    score_bump: float = 0.0,
    open_flags: bool = True,
    weekly_bump: int = 0,
    vals_rank_bump: int = 0,
) -> dict:
    models: dict[str, dict] = {}
    for i in range(total_models):
        key = f"model-{i:03d}"
        ent: dict = {"display": f"Model {i:03d}"}
        if i < aa_scored:
            ent["aa"] = {
                "intelligence_index": round(60.0 - i * 0.2 + score_bump, 1),
                "rank": i + 1,
                "total_ranked": aa_scored,
                "open_weights": bool(open_flags and i < aa_open),
            }
        if i < vals_scored:
            ent["vals"] = {
                "score": round(80.0 - i * 0.3, 1),
                "rank": i + 1 + vals_rank_bump,
                "total_ranked": vals_scored,
            }
        if i < or_perf:
            ent["openrouter"] = {
                "p50_throughput_tps": round(300.0 + i * 2.0 + weekly_bump, 1),
                "p50_latency_ms": 200 + i,
                "p50_requests": 1_000_000 + i,
                "weekly_rank": i + 1 + weekly_bump,
            }
        if i < swebench:
            ent["swebench_verified"] = {
                "resolved": round(80.0 - i * 0.1, 1),
                "rank": i + 1,
                "total_ranked": swebench,
            }
        if i < aider:
            ent["aider"] = {
                "pass_rate": round(90.0 - i * 0.2, 1),
                "rank": i + 1,
                "total_ranked": aider,
            }
        models[key] = ent

    counts = {
        "total_models": total_models,
        "aa_scored": aa_scored,
        "aa_open_weights": aa_open if aa_open_count is None else aa_open_count,
        "vals_scored": vals_scored,
        "or_perf": or_perf,
        "or_spend_ranked": 80,
        "livebench": 28,
        "swebench_verified": swebench,
        "aider_polyglot": aider,
    }
    leaderboards = {
        "aa_top": [
            {"key": f"model-{i:03d}", "score": round(60.0 - i * 0.2 + score_bump, 1), "rank": i + 1}
            for i in range(min(30, aa_scored))
        ],
        "aa_open_top": [
            {"key": f"model-{i:03d}", "score": round(60.0 - i * 0.2 + score_bump, 1), "rank": i + 1}
            for i in range(min(15, aa_open if open_flags else max(0, (aa_open_count or 0))))
        ],
        "or_speed_top": [
            {"key": f"model-{i:03d}", "tps": round(300.0 + i * 2.0 + weekly_bump, 1), "rank": i + 1}
            for i in range(min(15, or_perf))
        ],
        "swebench_top": [
            {"key": f"model-{i:03d}", "resolved": round(80.0 - i * 0.1, 1), "rank": i + 1}
            for i in range(min(15, swebench))
        ],
        "aider_top": [
            {"key": f"model-{i:03d}", "pass_rate": round(90.0 - i * 0.2, 1), "rank": i + 1}
            for i in range(min(15, aider))
        ],
    }
    return {
        "updated_at": f"2026-11-29T12:00:00+00:00#{tag}",
        "sources": {},
        "counts": counts,
        "leaderboards": leaderboards,
        "aliases": {},
        "models": models,
    }


def _open_weight_keys(doc: dict) -> list[str]:
    return sorted(
        k
        for k, ent in doc["models"].items()
        if isinstance(ent.get("aa"), dict) and ent["aa"].get("open_weights")
    )


class GuardAgainstRegressionTests(unittest.TestCase):
    def test_healthy_incremental_update_passes_through(self):
        prev = _make_doc(tag="prev")
        new = _make_doc(
            tag="new",
            total_models=122,
            aa_scored=99,
            aa_open=48,
            vals_scored=40,
            or_perf=82,
            swebench=64,
            aider=49,
            score_bump=0.5,
        )
        snapshot = copy.deepcopy(new)

        out, warnings = MB.guard_against_regression(new, prev)

        self.assertEqual(out, new)
        self.assertNotIn("degraded_sources", out)
        self.assertEqual(warnings, [])
        self.assertEqual(new, snapshot)
        self.assertEqual(out["counts"]["aa_open_weights"], 48)
        self.assertEqual(out["updated_at"], new["updated_at"])

    def test_aa_open_weights_cliff_restores_previous_open_flags(self):
        prev = _make_doc(tag="prev")
        new = _make_doc(
            tag="new",
            aa_open=0,
            aa_open_count=0,
            open_flags=False,
            score_bump=5.0,
            weekly_bump=7,
            vals_rank_bump=0,
        )
        new_snapshot = copy.deepcopy(new)

        with redirect_stderr(io.StringIO()) as err:
            out, warnings = MB.guard_against_regression(new, prev)

        self.assertEqual(out["counts"]["aa_open_weights"], 47)
        self.assertEqual(len(_open_weight_keys(out)), 47)
        self.assertIn("degraded_sources", out)
        self.assertIn("aa_open_weights", out["degraded_sources"])
        self.assertEqual(out["leaderboards"]["aa_open_top"], prev["leaderboards"]["aa_open_top"])
        # Freshly refreshed AA scores and unrelated OpenRouter fields survive.
        self.assertEqual(
            out["models"]["model-000"]["aa"]["intelligence_index"],
            new["models"]["model-000"]["aa"]["intelligence_index"],
        )
        self.assertTrue(out["models"]["model-046"]["aa"]["open_weights"])
        self.assertFalse(out["models"]["model-047"]["aa"].get("open_weights", False))
        self.assertEqual(out["models"]["model-000"]["openrouter"]["weekly_rank"], 8)
        self.assertEqual(out["counts"]["aa_scored"], 97)
        self.assertTrue(any("aa_open_weights" in w for w in warnings))
        self.assertIn("aa_open_weights", err.getvalue())
        # Input document was not mutated.
        self.assertEqual(new, new_snapshot)

    def test_aa_scored_and_open_weights_cliff_restores_full_aa_slice(self):
        prev = _make_doc(tag="prev")
        new = _make_doc(
            tag="new",
            aa_scored=40,
            aa_open=0,
            aa_open_count=0,
            open_flags=False,
            score_bump=99.0,
            weekly_bump=3,
        )

        with redirect_stderr(io.StringIO()):
            out, warnings = MB.guard_against_regression(new, prev)

        self.assertEqual(out["counts"]["aa_scored"], 97)
        self.assertEqual(out["counts"]["aa_open_weights"], 47)
        self.assertEqual(out["degraded_sources"], ["aa_open_weights", "aa_scored"])
        self.assertEqual(out["leaderboards"]["aa_top"], prev["leaderboards"]["aa_top"])
        self.assertEqual(out["leaderboards"]["aa_open_top"], prev["leaderboards"]["aa_open_top"])
        # Old AA records restored for models lost in the partial AA parse.
        for key in ("model-000", "model-039", "model-080", "model-096"):
            self.assertEqual(out["models"][key]["aa"], prev["models"][key]["aa"])
        self.assertEqual(len(_open_weight_keys(out)), 47)
        # Other normally refreshed source fields are preserved.
        self.assertEqual(out["models"]["model-000"]["openrouter"]["weekly_rank"], 4)
        self.assertEqual(out["counts"]["or_perf"], 80)
        self.assertEqual(len(warnings), 2)
        self.assertTrue(any("aa_scored" in w for w in warnings))

    def test_total_models_cliff_rolls_back_entire_document(self):
        prev = _make_doc(tag="prev", total_models=120, aa_scored=97)
        new = _make_doc(
            tag="new",
            total_models=80,
            aa_scored=80,
            aa_open=40,
            vals_scored=38,
            or_perf=80,
            swebench=62,
            aider=48,
        )
        new_snapshot = copy.deepcopy(new)

        with redirect_stderr(io.StringIO()) as err:
            out, warnings = MB.guard_against_regression(new, prev)

        self.assertEqual(out, prev)
        self.assertEqual(out["counts"]["total_models"], 120)
        self.assertEqual(out["updated_at"], prev["updated_at"])
        self.assertEqual(warnings and len(warnings), 1)
        self.assertIn("total_models", warnings[0])
        self.assertIn("total_models", err.getvalue())
        self.assertEqual(new, new_snapshot)

    def test_single_source_degradation_keeps_other_fresh_sources(self):
        prev = _make_doc(tag="prev")
        new = _make_doc(
            tag="new",
            total_models=121,
            aa_scored=98,
            aa_open=48,
            vals_scored=10,
            or_perf=84,
            swebench=64,
            aider=49,
            score_bump=2.0,
            weekly_bump=4,
            vals_rank_bump=50,
        )

        with redirect_stderr(io.StringIO()):
            out, warnings = MB.guard_against_regression(new, prev)

        self.assertEqual(out["degraded_sources"], ["vals_scored"])
        self.assertEqual(out["counts"]["vals_scored"], 38)
        self.assertEqual(
            out["models"]["model-005"]["vals"],
            prev["models"]["model-005"]["vals"],
        )
        self.assertEqual(
            out["models"]["model-030"]["vals"],
            prev["models"]["model-030"]["vals"],
        )
        # Freshly refreshed sources remain untouched.
        self.assertEqual(out["counts"]["total_models"], 121)
        self.assertEqual(out["counts"]["aa_scored"], 98)
        self.assertEqual(out["counts"]["aa_open_weights"], 48)
        self.assertEqual(out["counts"]["or_perf"], 84)
        self.assertEqual(out["counts"]["swebench_verified"], 64)
        self.assertEqual(out["counts"]["aider_polyglot"], 49)
        self.assertEqual(
            out["models"]["model-000"]["aa"]["intelligence_index"],
            new["models"]["model-000"]["aa"]["intelligence_index"],
        )
        self.assertEqual(out["models"]["model-000"]["openrouter"]["weekly_rank"], 5)
        self.assertEqual(out["models"]["model-000"]["swebench_verified"], new["models"]["model-000"]["swebench_verified"])
        self.assertEqual(out["models"]["model-000"]["aider"], new["models"]["model-000"]["aider"])
        self.assertEqual(len(warnings), 1)

    def test_or_perf_degradation_preserves_other_openrouter_fields(self):
        prev = _make_doc(tag="prev")
        new = _make_doc(tag="new", or_perf=20, weekly_bump=9)

        with redirect_stderr(io.StringIO()):
            out, warnings = MB.guard_against_regression(new, prev)

        self.assertEqual(out["degraded_sources"], ["or_perf"])
        self.assertEqual(out["counts"]["or_perf"], 80)
        self.assertEqual(out["models"]["model-050"]["openrouter"]["p50_latency_ms"], 250)
        self.assertEqual(out["models"]["model-050"]["openrouter"]["p50_throughput_tps"], 400.0)
        self.assertEqual(out["models"]["model-050"]["openrouter"]["p50_requests"], 1_000_050)
        # Non-perf OpenRouter fields refreshed in this run are kept.
        self.assertEqual(out["models"]["model-000"]["openrouter"]["weekly_rank"], 10)
        self.assertEqual(out["leaderboards"]["or_speed_top"], prev["leaderboards"]["or_speed_top"])
        self.assertEqual(len(warnings), 1)

    def test_first_run_without_previous_doc_passes_through(self):
        new = _make_doc(tag="new")
        snapshot = copy.deepcopy(new)

        for prev_doc in (None, {}, {"counts": {}}):
            with self.subTest(prev_doc=prev_doc):
                out, warnings = MB.guard_against_regression(new, prev_doc)
                self.assertEqual(out, new)
                self.assertNotIn("degraded_sources", out)
                self.assertEqual(warnings, [])
        self.assertEqual(new, snapshot)

    def test_cli_force_overwrite_skips_guard(self):
        prev = _make_doc(tag="prev")
        with tempfile.TemporaryDirectory(prefix="rc-bench-guard-") as tmp:
            out_path = Path(tmp) / "model-benchmarks.json"
            out_path.write_text(json.dumps(prev, ensure_ascii=False), encoding="utf-8")
            with mock.patch.object(MB, "OUT", out_path), mock.patch.object(MB, "_fetch_text", return_value=""), mock.patch.object(
                MB, "_fetch_latest_livebench", return_value=(None, None, "")
            ):
                with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
                    MB.main([])
                guarded = json.loads(out_path.read_text(encoding="utf-8"))
                self.assertEqual(guarded["counts"]["total_models"], 120)
                self.assertNotIn("degraded_sources", guarded)

                with redirect_stderr(io.StringIO()) as err_force, redirect_stdout(io.StringIO()):
                    MB.main(["--force-overwrite"])
                forced = json.loads(out_path.read_text(encoding="utf-8"))
                self.assertEqual(forced["counts"]["total_models"], 0)
                self.assertNotIn("degraded_sources", forced)
                self.assertIn("force-overwrite", err_force.getvalue())


if __name__ == "__main__":
    unittest.main()

"""Unit & integration tests for tools/model_benchmarks.py and leaderboard UI integration."""
import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import model_benchmarks as MB  # noqa: E402
import model_showcase as MSH  # noqa: E402
import model_specs as MS  # noqa: E402
import verify_dist as VD  # noqa: E402

NOW = datetime(2026, 11, 29, 12, tzinfo=timezone.utc)


def _wrap_next_f(payload_obj: dict | list, prefix: str = "") -> str:
    raw = json.dumps(payload_obj, ensure_ascii=False)
    body = prefix + raw
    escaped = json.dumps(body, ensure_ascii=False)[1:-1]
    return f'<script>self.__next_f.push([1,"{escaped}"])</script>'


class ModelBenchmarksTests(unittest.TestCase):
    def test_normalization_and_alias_lookup(self):
        self.assertEqual(MB.strip_aa_variant("Claude Fable 5.2 (Max, Default Fallback)"), ("Claude Fable 5.2", "Max"))
        self.assertEqual(MB.strip_aa_variant("GPT-6.2 Astra (Xhigh)"), ("GPT-6.2 Astra", "Xhigh"))
        self.assertEqual(MB.normalize_base_key("anthropic/claude-opus-5.5-20260921"), "claude-opus-5-5")
        self.assertEqual(MB.normalize_base_key("deepseek/deepseek-v4.1-flash-20261017"), "deepseek-v4.1-flash")
        self.assertEqual(MB.normalize_base_key("claude-opus-4-8-xhigh-effort"), "claude-opus-4-8")

        doc = {
            "aliases": {"deepseek-v4.1-flash-20261017": "deepseek-v4.1-flash", "claude-opus-5.5": "claude-opus-5-5"},
            "models": {
                "claude-opus-5-5": {"aa": {"intelligence_index": 59.1, "rank": 5}},
                "deepseek-v4.1-flash": {"openrouter": {"weekly_rank": 1, "token_share_min_pct": 30.77}},
            },
        }
        self.assertEqual(MB.lookup_benchmark("claude-opus-5-5", doc)["aa"]["intelligence_index"], 59.1)
        self.assertEqual(MB.lookup_benchmark("claude-opus-5.5", doc)["aa"]["rank"], 5)
        self.assertEqual(MB.lookup_benchmark("claude-opus-5-5-thinking", doc)["aa"]["rank"], 5)
        self.assertEqual(MB.lookup_benchmark("deepseek-v4.1-flash-1017", doc)["openrouter"]["weekly_rank"], 1)
        self.assertIsNone(MB.lookup_benchmark("totally-unknown-model", doc))

    def test_parse_sources_and_build_doc_dense_ranks(self):
        or_payload = {
            "dehydratedAt": 1,
            "state": {
                "data": [
                    {
                        "date": "2026-11-28 00:00:00",
                        "model_permaslug": "deepseek/deepseek-v4.1-flash-20261017",
                        "total_prompt_tokens": 90_000_000_000_000,
                        "total_completion_tokens": 620_000_000_000,
                        "count": 1117786517,
                        "change": 0.431,
                    }
                ]
            },
            "queryKey": ["rankings", "models", {"view": "week"}],
        }
        or_task_payload = {
            "dehydratedAt": 1,
            "state": {
                "data": {
                    "spend": {
                        "tasks": [
                            {
                                "tag": "software.implementation",
                                "spendShareOfTotal": 0.20,
                                "models": [
                                    {"model": "anthropic/claude-opus-5.5-20260921", "share": 0.25},
                                    {"model": "deepseek/deepseek-v4.1-flash-20261017", "share": 0.10},
                                ],
                            }
                        ]
                    },
                    "tokens": {
                        "tasks": [
                            {
                                "tag": "software.implementation",
                                "spendShareOfTotal": 0.50,
                                "models": [{"model": "deepseek/deepseek-v4.1-flash-20261017", "share": 0.60}],
                            }
                        ]
                    },
                }
            },
            "queryKey": ["rankings", "taskSpend"],
        }
        or_perf_payload = {
            "dehydratedAt": 1,
            "state": {
                "data": [
                    {
                        "id": "deepseek/deepseek-v4.1-flash-20261017",
                        "request_count": 173124107,
                        "p50_latency": 248,
                        "p50_throughput": 567,
                    }
                ]
            },
            "queryKey": ["rankings", "performance"],
        }
        or_bench_payload = {
            "dehydratedAt": 1,
            "state": {
                "data": {
                    "aaData": {
                        "intelligenceIndex": [
                            {"openrouter_slug": "anthropic/claude-opus-5.5", "aa_name": "Claude Opus 5.5 (Max)", "score": 59.1},
                            {"openrouter_slug": "openai/gpt-6.2-astra", "aa_name": "GPT-6.2 Astra (Max)", "score": 62.2},
                        ]
                    },
                    "valsIndex": {"models": [{"permaslug": "anthropic/claude-opus-5.5-20260921", "vals_model_label": "Claude Opus 5.5", "score": 68.7}]},
                }
            },
            "queryKey": ["rankings", "benchmarks"],
        }
        or_html = "".join(
            _wrap_next_f(p) for p in (or_payload, or_task_payload, or_perf_payload, or_bench_payload)
        )
        or_data = MB.parse_openrouter_rankings(or_html)
        self.assertEqual(len(or_data["models_week"]), 1)
        self.assertEqual(len(or_data["performance"]), 1)

        aa_arr = [
            {
                "name": "GPT-6.2 Astra (Max)",
                "modelCreatorName": "OpenAI",
                "intelligenceIndex": 62.2,
                "omniscience": 61.0,
                "outputSpeed": 40.3,
                "timeToFirstToken": 188.0,
                "scores": {"frontiercode-2-0": 0.72, "gpqa-diamond": 0.89},
            },
            {
                "name": "GPT-6.2 Astra (High)",
                "modelCreatorName": "OpenAI",
                "intelligenceIndex": 60.3,
                "outputSpeed": 41.0,
                "timeToFirstToken": 26.7,
                "scores": {},
            },
        ]
        aa_html = _wrap_next_f(aa_arr)
        aa_parsed = MB.parse_artificial_analysis(aa_html)
        self.assertEqual(len(aa_parsed), 2)

        lb_csv = "model,code_generation,math_comp\nclaude-opus-4-8-xhigh-effort,80.0,90.0\n"
        lb_rows = MB.parse_livebench_csv(lb_csv, {"Coding": ["code_generation"], "Mathematics": ["math_comp"]}, version="2026-06-25")
        self.assertEqual(lb_rows[0]["avg"], 85.0)
        self.assertEqual(lb_rows[0]["key"], "claude-opus-4-8")

        doc = MB.build_benchmark_doc(or_data, aa_parsed, lb_rows, now=NOW)
        # Rank uniqueness check (#1 = 62.2, #2 = 59.1 backfilled from OR aaData)
        self.assertEqual(doc["models"]["gpt-6.2-astra"]["aa"]["rank"], 1)
        self.assertEqual(doc["models"]["claude-opus-5-5"]["aa"]["rank"], 2)
        self.assertEqual(doc["models"]["gpt-6.2-astra"]["aa"]["ttft_s"], 26.7)
        self.assertEqual(doc["models"]["claude-opus-5-5"]["openrouter"]["spend_share_min_pct"], 5.0)
        self.assertEqual(doc["models"]["deepseek-v4.1-flash"]["openrouter"]["token_share_min_pct"], 30.0)
        self.assertEqual(doc["models"]["deepseek-v4.1-flash"]["openrouter"]["p50_throughput_tps"], 567.0)
        self.assertEqual(doc["models"]["claude-opus-4-8"]["livebench"]["avg"], 85.0)

        # Render UI components and verify zero banned jargon & clean HTML links
        panel = MSH.authority_panel(doc["models"]["gpt-6.2-astra"], "2026-11-29")
        self.assertIn("Artificial Analysis 智力指数", panel)
        self.assertIn("62.2", panel)
        self.assertEqual(VD.jargon_hits(panel), [])

        lb_sec = MSH.leaderboard_section(
            doc, {"gpt-6.2-astra": {"slug": "gpt-6.2-astra"}, "claude-opus-5-5": {"slug": "claude-opus-5-5"}}
        )
        self.assertIn("Artificial Analysis 综合实力榜", lb_sec)
        self.assertIn('/model/gpt-6.2-astra/', lb_sec)
        self.assertIn('/model/claude-opus-5-5/', lb_sec)
        self.assertNotIn("<h2", lb_sec)
        self.assertEqual(VD.jargon_hits(lb_sec), [])

    def test_openrouter_model_specs_normalization(self):
        raw = {
            "data": [
                {
                    "id": "inclusionai/lingsante-3.1-air-vl",
                    "context_length": 131072,
                    "top_provider": {"max_completion_tokens": 32768},
                    "pricing": {"prompt": "0.0000004", "completion": "0.0000012"},
                    "architecture": {"input_modalities": ["text", "image"]},
                    "supported_parameters": ["tools", "reasoning"],
                },
                {
                    "id": "openrouter/free-route:free",
                    "context_length": 32768,
                    "pricing": {"prompt": "0", "completion": "0"},
                },
            ]
        }
        norm = MS.normalize_openrouter(raw)
        self.assertIn("lingsante-3.1-air-vl", norm)
        sp = norm["lingsante-3.1-air-vl"]
        self.assertEqual(sp["in_usd"], 0.4)
        self.assertEqual(sp["out_usd"], 1.2)
        self.assertEqual(sp["context"], 131072)
        self.assertTrue(sp["vision"])
        self.assertTrue(sp["tool_call"])
        self.assertTrue(sp["reasoning"])
        # `:free` zero pricing should not claim official USD 0 list price
        self.assertIsNone(norm["free-route"]["in_usd"])


if __name__ == "__main__":
    unittest.main()

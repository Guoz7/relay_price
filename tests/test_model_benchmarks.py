"""Unit & integration tests for tools/model_benchmarks.py and leaderboard UI integration."""
import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import shutil
import tempfile
import build as B  # noqa: E402
import leaderboard_page  # noqa: E402
import model_benchmarks as MB  # noqa: E402
import model_showcase as MSH  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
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

    def test_swebench_aider_provider_share_and_leaderboard_page(self):
        # Claude flipped-tier normalization deduplicates claude-4-5-opus -> claude-opus-4-5
        self.assertEqual(MB.normalize_base_key("claude-4-5-opus"), "claude-opus-4-5")
        self.assertEqual(MB.normalize_base_key("claude-4-sonnet-20250514"), "claude-sonnet-4")

        swe_raw = {
            "leaderboards": [
                {
                    "name": "Verified",
                    "results": [
                        {"name": "Agent A", "resolved": 79.2, "date": "2025-12-05", "tags": ["Model: claude-opus-4-5"]},
                        {"name": "Agent B", "resolved": 76.8, "date": "2026-02-17", "tags": ["Model: claude-4-5-opus"]},
                        {"name": "Ensemble", "resolved": 85.0, "date": "2026-02-01", "tags": ["Model: claude-opus-4-5", "Model: gpt-5"]},
                    ],
                }
            ]
        }
        swe = MB.parse_swebench_json(swe_raw)
        self.assertEqual(len(swe["verified"]), 1)
        self.assertEqual(swe["verified"][0]["key"], "claude-opus-4-5")
        self.assertEqual(swe["verified"][0]["resolved"], 79.2)

        aider_yml = (
            "- dirname: 2025-08-23--gpt5\n  model: gpt-5 (high)\n  pass_rate_2: 88.0\n"
            "- dirname: 2025-06-27--combo\n  model: o3 (high) + gpt-4.1\n  pass_rate_2: 78.2\n"
        )
        aider = MB.parse_aider_polyglot(aider_yml)
        self.assertEqual(len(aider), 1)
        self.assertEqual(aider[0]["key"], "gpt-5")
        self.assertEqual(aider[0]["pass_rate"], 88.0)

        doc = MB.load_model_benchmarks(ROOT / "data")
        self.assertGreaterEqual(doc["counts"]["aa_open_weights"], 10)
        self.assertGreaterEqual(doc["counts"]["swebench_verified"], 10)
        self.assertGreaterEqual(doc["counts"]["aider_polyglot"], 10)
        self.assertTrue(doc["market_share"]["providers_spend"])
        self.assertTrue(doc["market_share"]["providers_tokens"])

        # DeepSeek V4.1 Flash detail authority panel must show compact strip + folded table with P50 speed
        ds_panel = MSH.authority_panel(MB.lookup_benchmark("deepseek-v4.1-flash", doc), "2026-11-29")
        self.assertIn('class="ms-auth-strip"', ds_panel)
        self.assertIn('<details class="ms-auth-fold">', ds_panel)
        self.assertIn("OpenRouter 实测速度", ds_panel)
        self.assertIn("tok/s", ds_panel)
        self.assertEqual(VD.jargon_hits(ds_panel), [])
        # Regression: Aider entry with date but no variant must render cleanly without KeyError
        no_var_panel = MSH.authority_panel({"aider": {"pass_rate": 72.5, "rank": 5, "total_ranked": 48, "date": "2025-07-01"}}, "2026-11-29")
        self.assertIn("Aider Polyglot 编程榜", no_var_panel)
        self.assertIn("2025-07-01", no_var_panel)

        # Compact tabbed homepage leaderboard section
        lb_home = MSH.leaderboard_section(doc, {"claude-opus-5-5": {"slug": "claude-opus-5-5", "n": 50}})
        self.assertIn("data-lbtab-root", lb_home)
        self.assertIn('data-lbtab="aa"', lb_home)
        self.assertIn('data-lbtab="spend"', lb_home)
        self.assertIn('<details class="lb-fold">', lb_home)
        self.assertEqual(VD.jargon_hits(lb_home), [])

        # Build /leaderboard/ unified master table + folded drawers and verify HTML integrity & zero jargon
        cfg = B.load_json(ROOT / "config.json", {})
        q = P.Quote(
            domain="demo.test", model="claude-opus-5-5", canonical="claude-opus-5-5",
            family="claude", kind="token", group="default", group_ratio=1.0, group_desc="",
            input_cny=1.2, output_cny=6.0, lane="standard", score=70.0,
        )
        mps = {
            "claude-opus-5-5": {"slug": "claude-opus-5-5", "rows": [q], "n": 50, "family": "claude", "rec": q, "cheap": q, "lastmod": NOW},
        }
        tmp = Path(tempfile.mkdtemp(prefix="rc-lb-"))
        old = B.DIST
        B.DIST = tmp
        try:
            site = B.Site(cfg, NOW, "t1")
            leaderboard_page.build_leaderboard(site, doc, mps, cfg, {"money": B.money})
            site.flush()
            html = (tmp / "leaderboard" / "index.html").read_text(encoding="utf-8")
            for marker in ('id="lb-hub"', 'data-lb-view="all"', 'data-lb-view="market"', 'data-lb-view="coding"', '<tr class="sub" hidden><td class="v-all v-market v-coding"', 'id="fold-vendors"', 'id="fold-apps"', 'id="fold-method"'):
                self.assertIn(marker, html)
            self.assertIn('/model/claude-opus-5-5/', html)
            self.assertIn('href="/leaderboard/"', html)
            self.assertEqual(VD.jargon_hits(html), [])
            for tag in VD.TAGS:
                self.assertEqual(html.count(f"<{tag} ") + html.count(f"<{tag}>"), html.count(f"</{tag}>"), tag)
        finally:
            B.DIST = old
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()

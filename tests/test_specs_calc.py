import json
import re
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import build as B  # noqa: E402
import calc_page  # noqa: E402
import en_page  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
import scoring as S  # noqa: E402


class DummySite:
    def __init__(self, cfg):
        self.cfg = cfg
        self.now = datetime(2026, 11, 27, 0, 0, tzinfo=timezone.utc)
        self.base = cfg["base_url"]
        self.name = cfg["site_name"]
        self.pages = {}

    def page(self, path, title, desc, body, **kwargs):
        self.pages[path] = {"title": title, "desc": desc, "body": body, "kwargs": kwargs}


class ModelSpecsAndPagesTests(unittest.TestCase):
    def test_normalize_models_dev_prefers_first_party_and_parses_flags(self):
        raw = {
            "thirdparty": {
                "models": {
                    "claude-sonnet-5-5": {
                        "cost": {"input": 9.9, "output": 29.9},
                        "limit": {"context": 200000, "output": 64000},
                    }
                }
            },
            "anthropic": {
                "models": {
                    "claude-sonnet-5-5": {
                        "cost": {"input": 2.0, "output": 10.0, "cache_read": 0.1, "context_over_200k": {"input": 4.0}},
                        "limit": {"context": 1000000, "output": 128000},
                        "reasoning": True,
                        "tool_call": True,
                        "modalities": {"input": ["text", "image"]},
                    }
                }
            },
        }
        res = MS.normalize_models_dev(raw)
        sp = res["claude-sonnet-5-5"]
        self.assertEqual(sp["provider"], "anthropic")
        self.assertEqual(sp["in_usd"], 2.0)
        self.assertEqual(sp["out_usd"], 10.0)
        self.assertEqual(sp["cache_usd"], 0.1)
        self.assertEqual(sp["context"], 1000000)
        self.assertTrue(sp["reasoning"])
        self.assertTrue(sp["tool_call"])
        self.assertTrue(sp["vision"])
        self.assertTrue(sp["long_tier"])

    def test_normalize_litellm_and_merge_specs(self):
        ll = MS.normalize_litellm({
            "sample_spec": {"input_cost_per_token": 1},
            "gpt-6-astra": {
                "litellm_provider": "openai",
                "input_cost_per_token": 10e-6,
                "output_cost_per_token": 50e-6,
                "cache_read_input_token_cost": 1e-6,
                "max_input_tokens": 1050000,
                "max_output_tokens": 128000,
                "supports_function_calling": True,
                "input_cost_per_token_above_200k_tokens": 20e-6,
            },
        })
        self.assertEqual(ll["gpt-6-astra"]["in_usd"], 10.0)
        self.assertEqual(ll["gpt-6-astra"]["out_usd"], 50.0)
        self.assertTrue(ll["gpt-6-astra"]["long_tier"])

        md = {"gpt-6-astra": {"provider": "openai", "source": "models.dev", "in_usd": 10.0, "out_usd": None, "cache_usd": None, "context": 1050000, "max_output": None, "reasoning": True, "tool_call": False, "vision": True, "long_tier": False}}
        merged = MS.merge_specs(md, ll, {"gpt-6-astra"})
        self.assertEqual(merged["gpt-6-astra"]["out_usd"], 50.0)
        self.assertEqual(merged["gpt-6-astra"]["cache_usd"], 1.0)
        self.assertTrue(merged["gpt-6-astra"]["reasoning"])
        self.assertTrue(merged["gpt-6-astra"]["tool_call"])
        self.assertTrue(merged["gpt-6-astra"]["long_tier"])

    def test_fmt_ctx(self):
        self.assertEqual(MS.fmt_ctx(1_000_000), "1M")
        self.assertEqual(MS.fmt_ctx(1_050_000), "1.1M")
        self.assertEqual(MS.fmt_ctx(200_000), "200K")
        self.assertEqual(MS.fmt_ctx(None), "")

    def test_reverse_english_group_name_caught_as_caveat(self):
        self.assertIn("自称逆向/反代", P.extract_caveats("ClaudeCodeReverse", ""))
        self.assertIn("自称逆向/反代", P.extract_caveats("CodexReverse", ""))
        self.assertEqual(P.extract_caveats("default", "通用分组"), [])
        self.assertEqual(P.extract_caveats("universal", "official route"), [])

    def test_spec_bar_discount_ratio_and_badges(self):
        cfg = {"usd_cny_rate": 7.25, "mix_input_weight": 3, "mix_output_weight": 1}
        sp = {"in_usd": 2.0, "out_usd": 10.0, "cache_usd": 0.1, "context": 1_000_000, "max_output": 128_000,
              "reasoning": True, "tool_call": True, "vision": True, "long_tier": True}
        q = P.Quote(
            domain="a.example", model="claude-sonnet-5-5", canonical="claude-sonnet-5-5", family="claude",
            kind="token", group="default", group_ratio=1.0, group_desc=None,
            input_cny=5.8, output_cny=29.0, cache_cny=0.29, lane="standard",
        )
        html = B._spec_bar(sp, q, cfg)
        self.assertIn("1M 上下文", html)
        self.assertIn("深度思考", html)
        self.assertIn("超长上下文加价", html)
        self.assertIn("约官网 40%（4.0折）", html)
        self.assertIn("/calc/", html)

    def test_build_calc_and_en_pages(self):
        cfg = {"site_name": "API 比价雷达", "base_url": "https://agentied.work", "usd_cny_rate": 7.25, "stale_days": 7, "mix_input_weight": 3, "mix_output_weight": 1}
        site = DummySite(cfg)
        now = site.now

        def make_st(dom, name, raw_sc):
            dims = [S.Dim("stability", raw_sc, ""), S.Dim("longevity", 80, ""), S.Dim("transparency", 90, ""),
                    S.Dim("reputation", 70, ""), S.Dim("latency", 90, "")]
            return {"display_name": name, "fetched_at": now, "score": S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)}

        stations = {"a.test": make_st("a.test", "StationA", 90), "b.test": make_st("b.test", "StationB", 85)}
        q1 = P.Quote(domain="a.test", model="claude-sonnet-5-5", canonical="claude-sonnet-5-5", family="claude",
                     kind="token", group="default", group_ratio=1.0, group_desc=None,
                     input_cny=5.0, output_cny=25.0, cache_cny=0.5, score=74.0, raw_score=80.0, lane="standard", endpoints=["anthropic"])
        q2 = P.Quote(domain="b.test", model="claude-sonnet-5-5", canonical="claude-sonnet-5-5", family="claude",
                     kind="token", group="pro", group_ratio=1.0, group_desc=None,
                     input_cny=6.0, output_cny=30.0, cache_cny=0.6, score=72.0, raw_score=76.0, lane="standard", endpoints=["anthropic"])
        model_pages = {"claude-sonnet-5-5": {"slug": "claude-sonnet-5-5", "rows": [q1, q2], "n": 2, "rec": q1, "cheap": q1}}
        specs = {"claude-sonnet-5-5": {"in_usd": 2.0, "out_usd": 10.0, "cache_usd": 0.1, "context": 1_000_000, "long_tier": False}}
        helpers = {
            "money": B.money, "grade_badge": B.grade_badge, "rank_key": B.rank_key,
            "is_reliable_rec": B.is_reliable_rec, "is_stale": B.is_stale,
        }
        with tempfile.TemporaryDirectory() as td:
            dist = Path(td)
            calc_page.build_calc(site, model_pages, stations, specs, helpers, dist)
            en_page.build_en(site, model_pages, stations, specs, 59, helpers)
            self.assertFalse((dist / "data").exists())
            inline = re.search(r'<script type="application/json" id="calc-data">(.*?)</script>', site.pages["/calc/"]["body"], re.S)
            self.assertIsNotNone(inline)
            data = json.loads(inline.group(1))
            self.assertEqual(len(data["models"]), 1)
            self.assertEqual([p["dom"] for p in data["models"][0]["picks"]], ["a.test", "b.test"])
            self.assertIn("/calc/", site.pages)
            self.assertIn("/en/", site.pages)
            self.assertEqual(site.pages["/en/"]["kwargs"].get("lang"), "en")
            self.assertIn("StationA", site.pages["/en/"]["body"])
            body = site.pages["/calc/"]["body"]
            self.assertIn('id="c-table"', body)
            self.assertIn('title="\'+esc(p.name)+\' · \'+esc(p.dom)+\'"', body)
            scripts = [m for m in re.findall(r"<script(?![^>]*(?:ld\+json|application/json))[^>]*>(.*?)</script>", body, re.S) if m.strip()]
            self.assertTrue(scripts)
            js_path = dist / "calc_inline.js"
            js_path.write_text("\n".join(scripts), encoding="utf-8")
            r = subprocess.run(["node", "--check", str(js_path)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_first_party_strict_policy_blocks_resellers_and_keeps_metadata(self):
        md = {
            "deepseek-v4.1-flash": {"provider": "above", "source": "models.dev", "in_usd": 0.165, "out_usd": 0.66, "cache_usd": 0.0033, "context": 262144, "reasoning": True},
            "glm-5.3": {"provider": "302ai", "source": "models.dev", "in_usd": 1.4, "out_usd": 4.4, "cache_usd": 0.26, "context": 200000},
            "kimi-k3": {"provider": "alibaba", "source": "models.dev", "in_usd": 3.0, "out_usd": 15.0, "context": 1000000},
            "gpt-image-2": {"provider": "poe", "source": "models.dev", "in_usd": 5.05, "out_usd": 30.3, "context": 8000, "vision": True},
            "gpt-image-2.6-flare": {"provider": "openai", "source": "models.dev", "in_usd": 5.0, "out_usd": None, "vision": True},
        }
        ll = {"gpt-image-2.6-sunburst": {"provider": "openai", "source": "litellm", "in_usd": 5.0, "context": 8000}}
        extra = {"claude-opus-5-5": {"provider": "openrouter", "source": "openrouter", "in_usd": 9.9, "out_usd": 49.9, "context": 1000000}}
        merged = MS.merge_specs(md, ll, extra=extra)
        for k in ("deepseek-v4.1-flash", "glm-5.3", "kimi-k3", "gpt-image-2", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "claude-opus-5-5"):
            self.assertIsNone(merged[k]["in_usd"], msg=k)
            self.assertIsNone(merged[k].get("in_cny"), msg=k)
            self.assertFalse(merged[k].get("price_verified"), msg=k)
        # Non-price technical capabilities preserved
        self.assertEqual(merged["deepseek-v4.1-flash"]["context"], 262144)
        self.assertTrue(merged["deepseek-v4.1-flash"]["reasoning"])
        self.assertTrue(merged["gpt-image-2"]["vision"])

    def test_native_cny_official_prices_and_aliases(self):
        import consumer as CM

        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "official.json"
            p.write_text(json.dumps({
                "models": {
                    "deepseek-v4.1-flash": {
                        "provider": "deepseek", "vendor_label": "DeepSeek 官网", "currency": "CNY",
                        "in_cny": 1.0, "out_cny": 4.0, "cache_cny": 0.02,
                        "in_usd": 0.15, "out_usd": 0.6, "cache_usd": 0.003,
                        "pricing_note": "空闲时段 ¥1/¥4；高峰 ¥2/¥8",
                        "aliases": ["deepseek-flash", "deepseek-v4-flash", "deepseek-chat"],
                    }
                }
            }), encoding="utf-8")
            official = MS.load_official_prices(p)

        md = {"deepseek-v4.1-flash": {"provider": "vancine", "source": "models.dev", "in_usd": 0.24, "out_usd": 0.96, "context": 131072}}
        merged = MS.merge_specs(md, {}, official=official)
        for alias in ("deepseek-v4.1-flash", "deepseek-flash", "deepseek-v4-flash", "deepseek-chat"):
            sp = merged[alias]
            self.assertEqual(MS.official_cny(sp, 6.67), (1.0, 4.0, 0.02))
            lane = CM.official_lane(sp, 6.67)
            self.assertAlmostEqual(lane["chat"], 1.75, places=6)
            self.assertAlmostEqual(lane["cache"], 0.02, places=6)

        bar_html = B._spec_bar(merged["deepseek-v4.1-flash"], None, {"usd_cny_rate": 6.67})
        self.assertIn("官网直连价", bar_html)
        self.assertIn("DeepSeek 官网", bar_html)
        self.assertIn("高峰 ¥2/¥8", bar_html)

    def test_canonical_dot_dash_and_preview_alias_inheritance(self):
        md = {
            "claude-opus-5-5": {"provider": "anthropic", "source": "models.dev", "in_usd": 4.0, "out_usd": 20.0, "cache_usd": 0.2},
            "claude-opus-5.5": {"provider": "hubris", "source": "models.dev", "in_usd": 6.117, "out_usd": 30.58},
            "gpt-6.2-astra": {"provider": "openai", "source": "models.dev", "in_usd": 8.0, "out_usd": 40.0, "cache_usd": 0.4},
            "gpt-6-2-astra": {"provider": "kenari", "source": "models.dev", "in_usd": 9.14, "out_usd": 45.71},
            "gemini-3.1-pro-preview": {"provider": "google", "source": "models.dev", "in_usd": 2.0, "out_usd": 12.0, "cache_usd": 0.2},
            "gemini-3.1-pro": {"provider": "poe", "source": "models.dev", "in_usd": 2.0202, "out_usd": 12.1212},
        }
        merged = MS.merge_specs(md, {})
        self.assertEqual(merged["claude-opus-5.5"]["in_usd"], 4.0)
        self.assertEqual(merged["claude-opus-5.5"]["provider"], "anthropic")
        self.assertEqual(merged["gpt-6-2-astra"]["in_usd"], 8.0)
        self.assertEqual(merged["gpt-6-2-astra"]["provider"], "openai")
        self.assertEqual(merged["gemini-3.1-pro"]["in_usd"], 2.0)
        self.assertEqual(merged["gemini-3.1-pro"]["provider"], "google")


if __name__ == "__main__":
    unittest.main()

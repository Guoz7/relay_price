"""Tests for consumer-friendly visual model advantage dashboard (tools/model_showcase.py)."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build as B  # noqa: E402
import model_showcase as MSH  # noqa: E402
import pricing as P  # noqa: E402
import scoring as S  # noqa: E402
import verify_dist as VD  # noqa: E402

NOW = datetime(2026, 11, 28, 12, tzinfo=timezone.utc)


def _quote(dom: str, model: str, in_cny: float, out_cny: float, cache_cny: float | None = None,
           *, kind: str = "token", call_cny: float | None = None) -> P.Quote:
    return P.Quote(
        domain=dom, model=model, canonical=model, family=P.classify_family(model),
        kind=kind, group="default", group_ratio=1.0, group_desc="常规分组",
        input_usd=(in_cny / 7.25 if kind == "token" else None),
        output_usd=(out_cny / 7.25 if kind == "token" else None),
        cache_usd=(cache_cny / 7.25 if cache_cny is not None else None),
        call_usd=(call_cny / 7.25 if call_cny is not None else None),
        input_cny=(in_cny if kind == "token" else None),
        output_cny=(out_cny if kind == "token" else None),
        cache_cny=cache_cny,
        call_cny=call_cny,
        lane="standard",
        score=70.0,
        price_score=65.0,
    )


def _station(dom: str, name: str) -> dict:
    return {
        "display_name": name,
        "fetched_at": NOW,
        "parsed": 100,
        "http_status": 200,
        "topup_price": 1.0,
        "score": S.StationScore(
            total=70.0, stage=1,
            dims={k: S.Dim(k, 85.0, "ok") for k in S.DIM_ORDER},
            raw_total=70.0, linear_total=70.0,
        ),
    }


class ModelShowcaseUnitTests(unittest.TestCase):
    def test_real_task_costs_and_formatter(self):
        c = MSH.real_task_costs(0.60, 3.00, 0.06)
        self.assertAlmostEqual(c["chat100"], 0.15 * 0.60 + 0.03 * 3.00, places=6)
        self.assertAlmostEqual(c["doc10k"], 0.02 * 0.60 + 0.006 * 3.00, places=6)
        self.assertAlmostEqual(c["code1h"], 0.35 * 0.06 + 0.10 * 0.60 + 0.05 * 3.00, places=6)

        no_cache = MSH.real_task_costs(0.60, 3.00, None)
        self.assertAlmostEqual(no_cache["code1h"], 0.45 * 0.60 + 0.05 * 3.00, places=6)

        self.assertEqual(MSH.fmt_task_cny(None), "—")
        self.assertEqual(MSH.fmt_task_cny(0.0), "¥0")
        self.assertEqual(MSH.fmt_task_cny(0.002), "不到 1 分")
        self.assertEqual(MSH.fmt_task_cny(0.036), "约 3.6 分")
        self.assertEqual(MSH.fmt_task_cny(0.18), "¥0.18")
        self.assertEqual(MSH.fmt_task_cny(21.84), "¥21.8")

    def test_value_score_monotonic(self):
        cheap = MSH.compute_value_score(0.15, 0.60)
        mid = MSH.compute_value_score(1.20, 6.00)
        exp = MSH.compute_value_score(10.0, 50.0)
        self.assertGreater(cheap, mid)
        self.assertGreater(mid, exp)
        self.assertTrue(20 <= exp <= 99 and 20 <= cheap <= 99)

    def test_svgs_have_accessibility_and_zero_external_urls(self):
        scores = {"code": 96, "reason": 89, "write": 95, "longdoc": 90, "value": 82}
        svgs = [
            MSH.brand_icon_svg("claude"),
            MSH.brand_icon_svg("media", is_media=True),
            MSH.mini_bars_svg(scores, "Claude Sonnet 5.5"),
            MSH.cost_compare_svg(0.18, 4.35, "聊 100 轮"),
            MSH.model_radar_svg(scores, "Claude Sonnet 5.5"),
        ]
        for s in svgs:
            self.assertIn("<svg", s)
            self.assertNotIn("http://", s)
            self.assertNotIn("https://", s)
        for chart in svgs[2:]:
            self.assertIn('role="img"', chart)
            self.assertIn("<title>", chart)
        self.assertEqual(MSH.cost_compare_svg(None, 4.35), "")

    def test_home_showcase_empty_returns_empty(self):
        cfg = {"usd_cny_rate": 7.25}
        self.assertEqual(MSH.home_showcase({}, {}, cfg, B.FLAGSHIP_MODELS), "")

    def test_home_and_model_page_integration(self):
        cfg = B.load_json(ROOT / "config.json", {})
        specs = B.MS.load_model_specs(B.DATA)
        st = _station("demo.test", "演示站")
        stations = {"demo.test": st}
        model_pages = {}
        sample_prices = {
            "claude-sonnet-5-5": (0.60, 3.00, 0.06),
            "claude-opus-5-5": (1.20, 6.00, 0.12),
            "gpt-6-astra": (0.77, 3.86, 0.08),
            "gpt-6.1-sol": (0.16, 0.80, 0.02),
            "deepseek-v4.1-flash": (0.14, 0.56, 0.01),
            "gemini-4-carbon": (0.50, 2.50, 0.05),
        }
        for canon, (ic, oc, cc) in sample_prices.items():
            q = _quote("demo.test", canon, ic, oc, cc)
            model_pages[canon] = {
                "slug": P.slugify(canon), "rows": [q], "n": 120,
                "family": P.classify_family(canon), "rec": q, "cheap": q,
                "median_in": ic * 1.5, "indexed": True, "lastmod": NOW,
            }
        # Also include a media model & a non-curated fallback model
        q_img = _quote("demo.test", "gpt-image-2", 0, 0, kind="call", call_cny=0.024)
        model_pages["gpt-image-2"] = {
            "slug": "gpt-image-2", "rows": [q_img], "n": 50,
            "family": "image", "rec": q_img, "cheap": q_img,
            "median_in": None, "indexed": True, "lastmod": NOW,
        }
        q_qwen = _quote("demo.test", "qwen3-coder-plus", 0.30, 1.20, 0.03)
        model_pages["qwen3-coder-plus"] = {
            "slug": "qwen3-coder-plus", "rows": [q_qwen], "n": 40,
            "family": "qwen", "rec": q_qwen, "cheap": q_qwen,
            "median_in": 0.40, "indexed": True, "lastmod": NOW,
        }

        tmp = Path(tempfile.mkdtemp(prefix="rc-msh-"))
        old = B.DIST
        B.DIST = tmp
        try:
            site = B.Site(cfg, NOW, "t1")
            B.build_model_pages(site, model_pages, stations, cfg, specs)
            B.build_home(site, cfg, model_pages, stations, {}, [], {}, [], specs=specs)
            site.flush()

            home = (tmp / "index.html").read_text(encoding="utf-8")
            self.assertIn('id="sec-showcase"', home)
            self.assertIn('id="model-showcase"', home)
            self.assertEqual(home.count('class="ms-card '), 6)
            self.assertEqual(home.count('data-ms-tab='), 6)
            self.assertEqual(VD.jargon_hits(home), [])
            # Every <h2> on homepage lives strictly inside .sec-head
            self.assertEqual(home.count("<h2"), home.count('<header class="sec-head"'))

            sonnet = (tmp / "model" / "claude-sonnet-5-5" / "index.html").read_text(encoding="utf-8")
            self.assertIn('class="ms-hero tone-claude"', sonnet)
            self.assertIn('class="ch ms-radar"', sonnet)
            self.assertIn("普通人花费换算", sonnet)
            self.assertIn("¥0.18", sonnet)  # 0.15*0.60 + 0.03*3.00 = 0.18
            self.assertIn("最适合拿来做", sonnet)
            self.assertIn("避坑提醒", sonnet)
            self.assertEqual(VD.jargon_hits(sonnet), [])

            img_html = (tmp / "model" / "gpt-image-2" / "index.html").read_text(encoding="utf-8")
            self.assertIn('class="ms-hero tone-media"', img_html)
            self.assertNotIn('class="ch ms-radar"', img_html)
            self.assertIn("批量做 100 次", img_html)
            self.assertIn("¥2.40", img_html)

            qwen_html = (tmp / "model" / "qwen3-coder-plus" / "index.html").read_text(encoding="utf-8")
            self.assertIn('class="ch ms-radar"', qwen_html)
            self.assertIn("按所属系列与公开规格估算", qwen_html)

            for f in tmp.rglob("*.html"):
                txt = f.read_text(encoding="utf-8")
                for tag in VD.TAGS:
                    self.assertEqual(txt.count(f"<{tag} ") + txt.count(f"<{tag}>"), txt.count(f"</{tag}>"), f"{f.name}: {tag}")
        finally:
            B.DIST = old
            shutil.rmtree(tmp, ignore_errors=True)

    def test_app_js_and_css_btn_hidden(self):
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        self.assertIn(".btn[hidden]{display:none}", css)
        self.assertIn(".ms-card[hidden]{display:none}", css)
        if shutil.which("node"):
            r = subprocess.run(["node", "--check", str(ROOT / "assets" / "app.js")], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, msg=r.stderr)


if __name__ == "__main__":
    unittest.main()

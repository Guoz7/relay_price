"""Automated architecture & UI/data contract regression guards.

Prevents drift across PricingMath (Python vs JS), honest uptime telemetry, Stage 0 edge pages,
single-source DataBus fetchers, unified CompareStore/quote_table hooks, and CI push race guards.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build as B  # noqa: E402
import pricing as P  # noqa: E402
import pricing_math as PM  # noqa: E402
import scoring as S  # noqa: E402
import ui_cells as UC  # noqa: E402

NODE = shutil.which("node")
NOW = datetime(2026, 12, 7, tzinfo=timezone.utc)


class PricingMathParityTests(unittest.TestCase):
    def test_python_formulas_are_exact(self):
        # aiberm.com claude-sonnet-5-5: in=2.09, out=10.40, cache=0.1043
        self.assertAlmostEqual(PM.blend_chat(2.09, 10.40), (3 * 2.09 + 10.40) / 4.0, places=6)
        self.assertAlmostEqual(PM.blend_cache(2.09, 10.40, 0.1043), 0.7 * 0.1043 + 0.2 * 2.09 + 0.1 * 10.40, places=6)
        # 50 rounds/day (3.6M in, 0.9M out), 50% cache hit
        exp_mon = 3.6 * (0.5 * 2.09 + 0.5 * 0.1043) + 0.9 * 10.40
        self.assertAlmostEqual(PM.monthly_estimate_cny(2.09, 10.40, 0.1043), exp_mon, places=6)
        self.assertIsNone(PM.blend_cache(2.09, 10.40, None, allow_fallback=False))
        self.assertAlmostEqual(PM.blend_cache(2.09, 10.40, None, allow_fallback=True), 0.7 * 0.209 + 0.2 * 2.09 + 0.1 * 10.40, places=6)

    def test_python_and_js_rc_pricing_match_exactly(self):
        if not NODE:
            self.skipTest("node not installed")
        js_src = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        m = re.search(r"var RCPricing\s*=\s*(\{.*?\n  \});", js_src, re.S)
        self.assertIsNotNone(m, "RCPricing block missing in assets/app.js")
        cases = [
            (2.09, 10.40, 0.1043, 50, 50),
            (0.80, 3.20, None, 50, 50),
            (13.34, 66.70, 1.334, 100, 70),
            (1.0, 4.0, 0.0, 20, 0),
        ]
        script = (
            f"const RCPricing = {m.group(1)};\n"
            f"const cases = {json.dumps(cases)};\n"
            "const out = cases.map(([i,o,c,r,cp]) => ({\n"
            "  chat: RCPricing.blendChat(i, o),\n"
            "  cache: RCPricing.blendCache(i, o, c),\n"
            "  mon: RCPricing.monthlyEstimate(i, o, c, r, cp),\n"
            "}));\n"
            "console.log(JSON.stringify(out));\n"
        )
        res = subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True)
        js_vals = json.loads(res.stdout)
        for (pi, po, pc, rds, cp), jv in zip(cases, js_vals):
            self.assertAlmostEqual(PM.blend_chat(pi, po), jv["chat"], places=6)
            self.assertAlmostEqual(PM.blend_cache(pi, po, pc), jv["cache"], places=6)
            self.assertAlmostEqual(PM.monthly_estimate_cny(pi, po, pc, rounds=rds, cache_pct=cp), jv["mon"], places=6)


class ArchitectureContractGuardTests(unittest.TestCase):
    def test_no_fake_100_uptime_fallback_anywhere(self):
        build_src = (ROOT / "tools" / "build.py").read_text(encoding="utf-8")
        app_src = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        self.assertNotIn("if up is not None else 100", build_src, "build.py must never fabricate 100% uptime when up is None")
        self.assertNotIn("Math.round(r.up) : 100", app_src, "app.js must never fabricate 100% uptime when r.up is null")
        # Verify UICells health_cell outputs honest em-dash & 累积中
        hc = UC.health_cell("example.test", "." * 12, up_pct=None, up7=None, ms=None, is_l2=False)
        self.assertIn(">—<", hc)
        self.assertIn("累积中", hc)
        self.assertNotIn("100%", hc)

    def test_no_mismatched_rc_theme_key_and_stage0_edge_aligned(self):
        for rel in ("functions/site/[[slug]].js", "tools/build.py", "assets/app.js"):
            txt = (ROOT / rel).read_text(encoding="utf-8")
            self.assertNotIn("rc_theme", txt, f"{rel} still uses broken rc_theme key instead of theme")
        s0 = (ROOT / "functions" / "site" / "[[slug]].js").read_text(encoding="utf-8")
        self.assertNotIn("靠谱吗？", s0, "Stage 0 edge renderer still has legacy '靠谱吗？' heading")
        self.assertIn('id="vault-btn"', s0, "Stage 0 edge renderer missing #vault-btn in global header")
        self.assertIn("data-live-rev-mount", s0, "Stage 0 edge renderer missing live reviews mount")
        if NODE:
            r = subprocess.run([NODE, "--check", str(ROOT / "functions" / "site" / "[[slug]].js")], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_single_index_fetchers_and_stations_hydration_contract(self):
        app_src = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        self.assertEqual(app_src.count('fetch("/station-index.json")'), 1, "app.js must have exactly 1 /station-index.json fetcher")
        self.assertEqual(app_src.count('fetch("/search-index.json")'), 1, "app.js must have exactly 1 /search-index.json fetcher")
        self.assertIn("window.RCData", app_src)
        self.assertIn("window.RCPricing", app_src)
        self.assertIn("window.RCStationsHydrateAll", app_src)
        self.assertIn('data-f="\' + escH(r.fc || "")', app_src, "/stations/ JS hydration must emit data-f for facet filtering")
        self.assertNotIn("7:2:1 综合折合", app_src.split("blendChat")[0])
        self.assertIn("对话 3:1 综合折合", app_src)
        self.assertIn("编程缓存 7:2:1 折合", app_src)
        if NODE:
            r = subprocess.run([NODE, "--check", str(ROOT / "assets" / "app.js")], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_quote_table_emits_unified_station_and_action_primitives(self):
        pricing = {
            "data": [{"model_name": "claude-sonnet-5-5", "quota_type": 0, "model_ratio": 1.5, "completion_ratio": 5, "cache_ratio": 0.1, "enable_groups": ["default"]}],
            "group_ratio": {"default": 0.5},
        }
        qs, meta = P.normalize_station("alpha.test", pricing, {"price": 1.0})
        dims = [S.Dim(k, 75.0, "ok") for k in S.DIM_ORDER]
        sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)
        st = dict(meta, display_name="Alpha", score=sc, fetched_at=NOW, groups=[{"name": "default", "ratio": 0.5, "selectable": True, "caveats": []}])

        class _Site:
            cfg = {"usd_cny_rate": 6.67}
            now = NOW

        mdl_html = B.quote_table(_Site(), qs, {"alpha.test": st}, show_model=False, show_station=True, table_id="m")
        for tok in ('data-mkt-open="pop"', 'data-mkt-open="term"', 'data-mkt-cmp="alpha.test"', 'data-vault-add="alpha.test"', 'data-rev-dom="alpha.test"', "qt-mon"):
            self.assertIn(tok, mdl_html, f"model quote_table missing {tok}")

        site_html = B.quote_table(_Site(), qs, {"alpha.test": st}, show_model=True, show_station=False, table_id="s")
        self.assertIn('data-mkt-open="term"', site_html)
        self.assertIn('data-mkt-open="price"', site_html)

    def test_edge_api_envelopes_and_workflow_rebase_guards(self):
        for rel in ("functions/api/reviews.js", "functions/api/merchant.js"):
            txt = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIn('searchParams.get("host")', txt, f"{rel} should accept host alias alongside domain")
            self.assertIn("enabled:", txt, f"{rel} should expose unified enabled field alongside kv_enabled")
            if NODE:
                r = subprocess.run([NODE, "--check", str(ROOT / rel)], capture_output=True, text=True)
                self.assertEqual(r.returncode, 0, msg=r.stderr)
        for wf in ("daily-refresh.yml", "daily-shots.yml", "v2-probes.yml"):
            txt = (ROOT / ".github" / "workflows" / wf).read_text(encoding="utf-8")
            self.assertIn("git pull --rebase --autostash", txt, f"{wf} missing rebase guard before git push")


if __name__ == "__main__":
    unittest.main()

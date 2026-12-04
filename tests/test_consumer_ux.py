"""Consumer-first UX: monthly cost helper, dual-mode wizard, decluttered nav, homepage order, /start/ guide, audit gate5."""
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import audit_data as AD  # noqa: E402
import build as B  # noqa: E402
import model_showcase as MSH  # noqa: E402
import pricing as P  # noqa: E402
import scoring as S  # noqa: E402
import start_page as SP  # noqa: E402
import trust_trial_pages as TTP  # noqa: E402
import verify_dist as VD  # noqa: E402

NOW = datetime(2026, 11, 30, tzinfo=timezone.utc)
OLD_NAV_URLS = ("/scenes/", "/calc/", "/verify/", "/trial/", "/trust/", "/stations/", "/compare/", "/models/",
                "/leaderboard/", "/changes/", "/about/", "/submit/", "/en/")


class _DummySite:
    def __init__(self, cfg=None):
        self.cfg = cfg or {"site_name": "API 比价雷达", "base_url": "https://agentied.work", "usd_cny_rate": 6.67}
        self.now = NOW
        self.name = self.cfg.get("site_name", "API 比价雷达")
        self.pages = {}

    def url(self, path):
        return "https://agentied.work" + path

    def page(self, path, title, desc, body, **kwargs):
        self.pages[path] = {"title": title, "desc": desc, "body": body, "kwargs": kwargs}


def _balanced(test, html, tags=("table", "thead", "tbody", "tr", "form", "pre", "details", "section", "ol")):
    for t in tags:
        test.assertEqual(len(re.findall(rf"<{t}[\s>]", html)), html.count(f"</{t}>"), t)


def _mk_station(dom, *, sc_val=70.0, web=True, no_email=False, off=25.0, model="claude-sonnet-5-5"):
    pricing = {
        "data": [{
            "model_name": model, "quota_type": 0, "model_ratio": 1.5, "completion_ratio": 5, "cache_ratio": 0.1,
            "enable_groups": ["default"], "supported_endpoint_types": ["anthropic", "openai"],
        }],
        "group_ratio": {"default": 0.5},
        "usable_group": {"default": "常规"},
    }
    status = {"system_name": dom, "price": 1.0, "email_verification": not no_email, "checkin_enabled": no_email,
              "web_playground": web}
    qs, meta = P.normalize_station(dom, pricing, status)
    dims = [S.Dim(k, sc_val, "ok") for k in S.DIM_ORDER]
    sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=20)
    st = dict(meta, display_name=dom, score=sc, fetched_at=NOW, consecutive_failures=0,
              cm={"off_pct": off, "cheaper_pct": 80.0}, parsed=1)
    return st, qs


def _fixture():
    s_a, q_a = _mk_station("alpha.com", sc_val=90.0, web=True)
    s_b, q_b = _mk_station("beta.net", sc_val=75.0, web=False, no_email=True)
    s_c, q_c = _mk_station("gamma.org", sc_val=72.0, web=False, model="deepseek-v4.1-flash")
    stations = {"alpha.com": s_a, "beta.net": s_b, "gamma.org": s_c}
    by_station = {"alpha.com": q_a, "beta.net": q_b, "gamma.org": q_c}
    intel = {d: {"domain_age_days": 500} for d in stations}
    return stations, by_station, intel


class MonthlyCostTests(unittest.TestCase):
    def test_profiles_math_and_missing_prices(self):
        self.assertAlmostEqual(MSH.monthly_cost("chat", 1.0, 2.0), 1.35 + 0.27 * 2.0)
        self.assertAlmostEqual(MSH.monthly_cost("chat", 1.0, 2.0, level=3.0), (1.35 + 0.54) * 3)
        self.assertAlmostEqual(MSH.monthly_cost("translate", 1.0, 1.0), 3.6)
        # code: cache tokens billed at cache price when known, else folded into input (never guessed)
        self.assertAlmostEqual(MSH.monthly_cost("code", 3.0, 15.0, 0.3), 2.2 * 3 + 1.1 * 15 + 7.7 * 0.3)
        self.assertAlmostEqual(MSH.monthly_cost("code", 3.0, 15.0), 9.9 * 3 + 1.1 * 15)
        self.assertAlmostEqual(MSH.monthly_cost("media", call_cny=0.2), 6.0)
        self.assertIsNone(MSH.monthly_cost("media", 1.0, 2.0))
        self.assertIsNone(MSH.monthly_cost("chat", None, 2.0))
        self.assertIsNone(MSH.monthly_cost("nope", 1.0, 1.0))

    def test_official_plan_follows_config_rate_and_formatters(self):
        self.assertEqual(MSH.official_plan_cny({"usd_cny_rate": 6.67}), 133)
        self.assertEqual(MSH.official_plan_cny({"usd_cny_rate": 7.0, "official_plan_usd_month": 20}), 140)
        self.assertEqual(MSH.fmt_month_cny(None), "—")
        self.assertEqual(MSH.fmt_month_cny(0.004), "不到 1 分")
        self.assertEqual(MSH.fmt_month_cny(3.456), "¥3.46")
        self.assertEqual(MSH.fmt_month_cny(42.34), "¥42.3")
        self.assertEqual(MSH.fmt_month_cny(420.4), "¥420")
        self.assertEqual(MSH.plan_share_txt(13.3, 133), "约官方会员的 10%")
        self.assertEqual(MSH.plan_share_txt(0.5, 133), "不到官方会员的 1%")


class WizardDualModeTests(unittest.TestCase):
    def setUp(self):
        self.stations, self.by_station, self.intel = _fixture()
        self.wiz = TTP.build_wizard_payload(self.stations, self.by_station, self.intel, {}, {"usd_cny_rate": 6.67})

    def test_consumer_default_and_dev_scenes_intact(self):
        sc = {s["id"]: s for s in self.wiz["scenes"]}
        self.assertEqual(self.wiz["scenes"][0]["id"], "u-chat")
        self.assertEqual(self.wiz["scenes"][0]["mode"], "user")
        for sid in ("u-chat", "u-pdf", "u-translate", "u-media", "u-free"):
            self.assertEqual(sc[sid]["mode"], "user")
        for sid in ("claude-code", "codex-gpt", "cursor-cherry", "deepseek", "gemini-media"):
            self.assertEqual(sc[sid]["mode"], "dev")
        self.assertIn("stable", self.wiz["picks"]["claude-code"])
        self.assertEqual(self.wiz["plan"], 133)
        self.assertEqual(sc["u-translate"]["setups"][0], "immersive")
        self.assertEqual(sc["claude-code"]["setups"], ["cli"])
        # "0 元先免费试" ranks trial-friendly stations regardless of the selected goal
        free = self.wiz["picks"]["u-free"]
        self.assertEqual([p["d"] for p in free["stable"]], [p["d"] for p in free["value"]])
        self.assertEqual(free["stable"][0]["d"], "beta.net")

    def test_monthly_estimate_uses_picks_own_real_quote(self):
        p0 = self.wiz["picks"]["u-chat"]["stable"][0]
        q = next(x for x in self.by_station[p0["d"]] if x.canonical == p0["mdl"] and x.lane == "standard")
        exp = MSH.monthly_cost("chat", q.input_cny, q.output_cny, q.cache_cny)
        self.assertAlmostEqual(p0["mon"], round(exp, 4))
        self.assertTrue(p0["web"])
        self.assertIn(p0["mdl"], ("claude-sonnet-5-5", "deepseek-v4.1-flash"))

    def test_render_ssr_consumer_first(self):
        html = TTP.render_home_wizard(self.wiz)
        self.assertIn('data-wiz-mode="user"', html)
        self.assertIn("我是普通用户", html)
        self.assertRegex(html, r'data-wiz-row="user">')
        self.assertRegex(html, r'data-wiz-row="dev" hidden>')
        self.assertIn('data-wiz-sc="u-pdf"', html)
        self.assertIn("写代码 / Agent", html)
        self.assertIn('data-wiz-lv="heavy"', html)
        self.assertIn('data-wiz-setup="cherry"', html)
        self.assertIn('data-wiz-setup="web"', html)
        self.assertIn("/月", html)
        self.assertIn("约官方会员的", html)
        self.assertIn("以官网为准", html)
        self.assertIn("先小额充值", html)
        self.assertNotIn("export ANTHROPIC_BASE_URL", html.split('id="wiz-data"')[0])
        self.assertEqual(VD.jargon_hits(html), [])
        _balanced(self, html)

    def test_setup_panels(self):
        sc = {s["id"]: s for s in self.wiz["scenes"]}
        prim = {"d": "alpha.com", "grp": "default", "mdl": "deepseek-v4.1-flash", "web": False}
        cherry = TTP.wiz_setup_html("cherry", sc["u-chat"], prim)
        self.assertIn("https://alpha.com", cherry)
        self.assertIn("https://alpha.com/v1", cherry)
        self.assertIn('data-wiz-cp="deepseek-v4.1-flash"', cherry)
        imm = TTP.wiz_setup_html("immersive", sc["u-translate"], prim)
        self.assertIn("https://alpha.com/v1/chat/completions", imm)
        cli = TTP.wiz_setup_html("cli", sc["claude-code"], prim)
        self.assertIn('id="wiz-code"', cli)
        self.assertIn("ANTHROPIC_BASE_URL", cli)
        self.assertNotIn("web", TTP.wiz_setups_for(sc["u-chat"], prim))
        self.assertEqual(TTP.wiz_setups_for(sc["u-chat"], dict(prim, web=True))[0], "web")


class NavHomeStartTests(unittest.TestCase):
    def test_nav_primary_links_and_dropdown_keep_every_old_url(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        site = B.Site(cfg, NOW, "t1")
        site.page("/x/", "X", "d", "<p>x</p>")
        doc = site._pending[-1][1]
        nav = doc[doc.index('<nav class="nav">'):doc.index("</nav>", doc.index('<nav class="nav">'))]
        primary = nav[:nav.index('<details class="nav-more">')]
        self.assertLessEqual(primary.count("<a "), 7)
        self.assertIn('href="/start/"', primary)
        for u in OLD_NAV_URLS:
            self.assertIn(f'href="{u}"', nav)
        self.assertIn('<a href="/compare/">对比</a>', nav)
        self.assertEqual(nav.count("<details"), nav.count("</details>"))
        foot = doc[doc.index('<footer'):]
        self.assertIn('href="/start/"', foot)
        self.assertIn('href="/submit/"', foot)

    def _model_pages(self, stations, by_station):
        mp = {}
        for canon in ("claude-sonnet-5-5", "deepseek-v4.1-flash"):
            rows = [q for qs in by_station.values() for q in qs if q.canonical == canon and q.lane == "standard"]
            mp[canon] = {"slug": canon, "rows": rows, "n": len(rows), "family": P.classify_family(canon),
                         "rec": rows[0], "cheap": rows[0], "median_in": rows[0].input_cny, "indexed": True, "lastmod": NOW}
        return mp

    def test_home_hero_and_consumer_first_section_order(self):
        stations, by_station, intel = _fixture()
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        cfg["usd_cny_rate"] = 6.67
        site = _DummySite(cfg)
        mp = self._model_pages(stations, by_station)
        B.build_home(site, cfg, mp, stations, {}, [], {}, [], specs={}, by_station=by_station, intel=intel, verif_map={})
        body = site.pages["/"]["body"]
        self.assertIn("不用每月 ¥133 买会员", body)
        self.assertIn('data-wiz-mode="user"', body)
        self.assertIn('data-wiz-mode="dev"', body)
        self.assertIn('data-wiz-sc="u-pdf"', body)
        self.assertIn('href="/start/"', body)
        self.assertIn('href="/verify/"', body)
        self.assertNotIn('id="q2"', body)
        r = mp["deepseek-v4.1-flash"]["rec"]
        self.assertIn(MSH.fmt_month_cny(MSH.monthly_cost("chat", r.input_cny, r.output_cny, r.cache_cny)), body)
        order = [body.index(f'id="{k}"') for k in ("sec-wizard", "sec-showcase", "sec-top", "sec-advanced", "sec-matrix", "sec-hot", "sec-changes")]
        self.assertEqual(order, sorted(order))
        _balanced(self, body)

    def test_start_page_live_numbers_no_jargon(self):
        stations, by_station, _ = _fixture()
        site = _DummySite()
        mp = self._model_pages(stations, by_station)
        SP.build_start(site, mp, 3)
        pg = site.pages["/start/"]
        body = pg["body"]
        self.assertIn('id="start-app"', body)
        self.assertIn("¥133", body)
        r = mp["claude-sonnet-5-5"]["rec"]
        self.assertIn(MSH.fmt_month_cny(MSH.monthly_cost("pdf", r.input_cny, r.output_cny, r.cache_cny)), body)
        self.assertNotIn("gpt-5.4", body)  # missing model is omitted, never guessed
        self.assertIn("Cherry Studio", body)
        self.assertIn("沉浸式翻译", body)
        self.assertIn("首充不超过 ¥10", body)
        self.assertEqual(pg["kwargs"]["priority"], 0.8)
        self.assertEqual(pg["kwargs"]["ld"][0]["@type"], "FAQPage")
        self.assertEqual(VD.jargon_hits(body), [])
        _balanced(self, body)


class AuditGate5Tests(unittest.TestCase):
    def test_gate5_reads_live_picks_shape(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "data" / "verifications").mkdir(parents=True)
            (root / "dist").mkdir()
            (root / "data" / "verifications" / "latest.json").write_text(
                json.dumps({"stations": {"evil.test": {"verdict": "fake"}}}), encoding="utf-8")

            def home(dom):
                doc = {"scenes": [], "picks": {"u-chat": {"stable": [{"d": dom}]}}}
                (root / "dist" / "index.html").write_text(
                    f'<html><script type="application/json" id="wiz-data">{json.dumps(doc)}</script></html>', encoding="utf-8")

            home("evil.test")
            g = AD.audit_gate5_verification_anti_spoof(root)
            self.assertEqual(g["metrics"]["wiz_leaks"], ["evil.test"])
            self.assertTrue(g["hard_fails"])
            home("good.test")
            g = AD.audit_gate5_verification_anti_spoof(root)
            self.assertEqual(g["hard_fails"], [])


class CommunityContactTests(unittest.TestCase):
    QQ = "132871458"

    def _cfg(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        cfg["usd_cny_rate"] = 6.67
        return cfg

    def test_config_is_single_source_and_graceful_fallback(self):
        import community as CMTY
        cfg = self._cfg()
        self.assertEqual(CMTY.qq_group(cfg), self.QQ)
        self.assertIn(f'data-copy-text="{self.QQ}"', CMTY.foot_line(cfg))
        for bad in ({}, {"community_qq_group": ""}, {"community_qq_group": "abc<script>"}):
            self.assertEqual(CMTY.foot_line(bad), "")
            self.assertEqual(CMTY.card(bad, "t", "x"), "")
            self.assertEqual(CMTY.inline(bad), "")

    def test_renders_in_footer_home_start_submit_about(self):
        import submit_page
        cfg = self._cfg()
        site = B.Site(cfg, NOW, "t1")
        site.page("/x/", "X", "d", "<p>x</p>")
        foot = site._pending[-1][1].split("<footer", 1)[1]
        self.assertIn(self.QQ, foot)
        self.assertIn("data-copy-text", foot)

        stations, by_station, intel = _fixture()
        mp = NavHomeStartTests._model_pages(None, stations, by_station)
        ds = _DummySite(cfg)
        B.build_home(ds, cfg, mp, stations, {}, [], {}, [], specs={}, by_station=by_station, intel=intel, verif_map={})
        home = ds.pages["/"]["body"]
        self.assertIn('class="community-card"', home)
        self.assertLess(home.index('class="community-card"'), home.index('id="sec-advanced"'))
        self.assertLess(home.index('id="sec-top"'), home.index('class="community-card"'))
        SP.build_start(ds, mp, 3)
        self.assertIn(f"加入交流群 {self.QQ}", ds.pages["/start/"]["body"])
        submit_page.build_submit(ds, cfg, 3)
        self.assertIn(f"QQ 交流群 <code>{self.QQ}</code>", ds.pages["/submit/"]["body"])
        B.build_about(ds, cfg)
        self.assertIn(self.QQ, ds.pages["/about/"]["body"])
        for p in ("/", "/start/", "/submit/", "/about/"):
            _balanced(self, ds.pages[p]["body"])

    def test_app_js_copy_text_handler(self):
        js = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        self.assertIn('querySelectorAll("button[data-copy-text]")', js)
        self.assertIn('copyText(b.getAttribute("data-copy-text")', js)
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        self.assertIn("[data-wiz-row][hidden]", css)
        self.assertIn(".community-card{", css)


class DesignSystemV2Tests(unittest.TestCase):
    def test_icons_are_balanced_and_mask_urls_survive_minify(self):
        import icons as IC
        for name in IC.PATHS:
            svg = IC.icon(name)
            self.assertEqual(svg.count("<svg"), svg.count("</svg>"))
            self.assertIn('aria-hidden="true"', svg)
            self.assertIn('stroke="currentColor"', svg)
        self.assertEqual(IC.icon("nope"), "")
        bm = IC.brand_mark()
        self.assertEqual(bm.count("<svg"), bm.count("</svg>"))
        for name in ("copy", "check", "globe", "monitor", "languages", "terminal"):
            u = IC.css_mask_url(name)
            self.assertNotIn(";", u)
            self.assertNotIn(",", u.split("svg+xml,", 1)[1])
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        mini = B.minify_css(css)
        self.assertIn(IC.css_mask_url("check"), mini)
        self.assertEqual(mini.count("{"), mini.count("}"))

    def test_header_brand_nav_current_and_hero_spotlight(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        site = B.Site(cfg, NOW, "t1")
        site.page("/trial/", "T", "d", "<p>x</p>")
        doc = site._pending[-1][1]
        self.assertIn('<svg class="logo"', doc)
        self.assertNotIn("◎", doc)
        self.assertIn('<a href="/trial/" aria-current="page">试水</a>', doc)

        stations, by_station, intel = _fixture()
        mp = NavHomeStartTests._model_pages(None, stations, by_station)
        ds = _DummySite(cfg)
        B.build_home(ds, cfg, mp, stations, {}, [], {}, [], specs={}, by_station=by_station, intel=intel, verif_map={})
        body = ds.pages["/"]["body"]
        self.assertIn('class="wiz-box wiz-hero-box"', body)
        self.assertIn('data-wiz-mode="user"', body)
        self.assertIn('data-wiz-sc="u-pdf"', body)
        self.assertIn('class="wiz-share"', body)
        self.assertIn('class="cc-ico"', body)
        self.assertNotIn('id="q2-go"', body)
        _balanced(self, body, tags=("table", "thead", "tbody", "tr", "form", "pre", "details", "section", "svg"))
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        v2 = css[css.index("v2 design system"):]
        self.assertIn("backdrop-filter:blur(14px) saturate(160%)", v2)
        self.assertIn(".tool-card,.tool-card.ok,.tool-card.info{flex-direction:row;align-items:flex-start;gap:12px;border:1px solid var(--line)", v2)
        js = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        self.assertIn('getElementById("q2-go")', js)
        self.assertIn('classList.toggle("is-copied", ok)', js)

    def test_submit_table_wrapped_for_mobile(self):
        import submit_page
        ds = _DummySite(json.loads((ROOT / "config.json").read_text(encoding="utf-8")))
        submit_page.build_submit(ds, ds.cfg, 3)
        body = ds.pages["/submit/"]["body"]
        self.assertIn('<div class="tbl-wrap"><table class="plain">', body)
        self.assertNotRegex(body, r'(?<!<div class="tbl-wrap">)<table class="plain">')


class FrontendTests(unittest.TestCase):
    def test_app_js_syntax_and_wizard_hooks(self):
        js = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        for hook in ("data-wiz-mode", "data-wiz-lv", "data-wiz-setup", "data-wiz-cp", "data-wiz-jump", "details.nav-more"):
            self.assertIn(hook, js)
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        r = subprocess.run([node, "--check", str(ROOT / "assets" / "app.js")], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_css_tool_strip_four_columns_and_nav_menu(self):
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        self.assertIn(".tool-strip{grid-template-columns:repeat(4,minmax(0,1fr))}", css)
        self.assertIn(".nav-menu{", css)
        self.assertIn(".wiz-mon{", css)


if __name__ == "__main__":
    unittest.main()

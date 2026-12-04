"""Tests for activity/charity/free-token/sponsor feed (tools/deals_feed.py), homepage strip, /submit/#sponsor, audits & JS/CSS."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import audit_data as AD  # noqa: E402
import build as B  # noqa: E402
import deals_feed as DF  # noqa: E402
import pricing as P  # noqa: E402
import scoring as S  # noqa: E402
import submit_page as SP  # noqa: E402
import verify_dist as VD  # noqa: E402

NOW = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)


def _mk_station(
    dom: str,
    *,
    display_name: str | None = None,
    system_name: str | None = None,
    score_v: float = 72.0,
    fails: int = 0,
    free_models: tuple[str, ...] = (),
    zero_group: bool = False,
    charity_group: str = "",
    checkin: bool = False,
    new_user_usd: float = 0.0,
    no_email: bool = False,
    anns=None,
):
    data_rows = [
        {
            "model_name": "claude-sonnet-5-5",
            "quota_type": 0,
            "model_ratio": 1.5,
            "completion_ratio": 5,
            "enable_groups": ["default"],
            "supported_endpoint_types": ["anthropic", "openai"],
        }
    ]
    for fm in free_models:
        data_rows.append({
            "model_name": fm,
            "quota_type": 0,
            "model_ratio": 0.0,
            "completion_ratio": 1.0,
            "enable_groups": ["default"],
            "supported_endpoint_types": ["openai"],
        })
    g_ratio = {"default": 1.0}
    u_grp = {"default": "常规按量"}
    if zero_group:
        g_ratio["free-tier"] = 0.0
        u_grp["free-tier"] = "0倍率免费分组"
    if charity_group:
        g_ratio[charity_group] = 0.0
        u_grp[charity_group] = "公益福利免费线路"
    pr = {"data": data_rows, "group_ratio": g_ratio, "usable_group": u_grp}
    status = {
        "system_name": system_name or display_name or dom,
        "price": 1.0,
        "checkin_enabled": checkin,
        "email_verification": not no_email,
        "web_playground": True,
    }
    if new_user_usd > 0:
        status["quota_for_new_user"] = int(new_user_usd * 500000)
        status["quota_per_unit"] = 500000
    if anns:
        status["announcements"] = anns
    qs, meta = P.normalize_station(dom, pr, status)
    dims = [S.Dim(k, score_v, "ok") for k in S.DIM_ORDER]
    sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=20)
    sc.total = score_v
    st = dict(
        meta,
        display_name=display_name or dom,
        system_name=system_name or display_name or dom,
        score=sc,
        fetched_at=NOW,
        consecutive_failures=fails,
        parsed=len(qs),
    )
    return st, qs


class DealsFeedCoreTests(unittest.TestCase):
    def test_promo_positive_and_negative_regex_filtering(self):
        self.assertTrue(DF.is_promo_text("双十二抽奖活动", "充值满赠 20%，限时福利"))
        self.assertTrue(DF.is_promo_text("限时 36折 优惠", "Claude 常规分组降价"))
        self.assertTrue(DF.is_promo_text("Top-up offer", "15% bonus credit for new users"))
        # Negative-intent notices MUST be rejected even if they contain positive words
        self.assertFalse(DF.is_promo_text("暂停新用户注册", "免费用户暂时无法注册"))
        self.assertFalse(DF.is_promo_text("系统维护公告", "限时免费分组停服维护"))
        self.assertFalse(DF.is_promo_text("价格上调通知", "部分特惠线路涨价"))
        self.assertFalse(DF.is_promo_text("首发优惠即将结束", "明天起恢复原价，基础倍率翻倍"))
        self.assertFalse(DF.is_promo_text("Half-price discount is about to end", "We will resume the original price tonight"))
        self.assertFalse(DF.is_promo_text("常规更新", "优化了后台界面排版"))

    def test_charity_detection_chat_priority_and_aligned_tabs(self):
        # Charity station by name
        s_ch, q_ch = _mk_station(
            "laomo.xyz", display_name="老魔公益站", score_v=69.0, checkin=True, no_email=True,
        )
        # Charity station by selectable group
        s_cg, q_cg = _mk_station(
            "welfare.ai", display_name="Welfare Hub", score_v=68.0, charity_group="公益免费组",
        )
        # High-score verified station whose ONLY free models are mj utilities -> MUST be deprioritized
        s_mj, q_mj = _mk_station(
            "mjonly.ai", display_name="MJOnly", score_v=74.0,
            free_models=("mj inpaint", "mj custom zoom", "bge-reranker-v2-m3"),
        )
        # Lower-score station with real chat flagship free model + mj utility -> MUST rank ahead of MJOnly & list chat model first
        s_chat, q_chat = _mk_station(
            "chatfree.ai", display_name="ChatFree", score_v=66.0,
            free_models=("mj inpaint", "deepseek-v4.1-flash-free", "gemini-3.8-flash:free"),
            checkin=True, new_user_usd=1.5, no_email=True,
            anns=[{"date": "2026-12-02", "title": "年末抽奖满赠活动", "excerpt": "充值 36折 联系 ops@chatfree.ai 密钥 sk-secret1234567890abcd 支持 OpenAI Responses"}],
        )
        # Fake & downgraded & failing & low-score stations MUST be excluded even if named 公益站
        s_fake, q_fake = _mk_station(
            "fake-charity.test", display_name="造假公益站", score_v=85.0,
            free_models=("gpt-6-free",), checkin=True,
            anns=[{"date": "2026-12-02", "title": "公益免费白嫖活动", "excerpt": "免费送额度"}],
        )
        s_down, q_down = _mk_station("downgraded.test", display_name="降智公益站", score_v=80.0, free_models=("claude-free",), checkin=True)
        s_low, q_low = _mk_station("lowscore.test", display_name="低分公益站", score_v=42.0, free_models=("deepseek-free",), checkin=True)
        s_fail, q_fail = _mk_station("failing.test", display_name="失联公益站", score_v=70.0, fails=3, free_models=("deepseek-free",), checkin=True)

        stations = {
            "laomo.xyz": s_ch, "welfare.ai": s_cg, "mjonly.ai": s_mj, "chatfree.ai": s_chat,
            "fake-charity.test": s_fake, "downgraded.test": s_down, "lowscore.test": s_low, "failing.test": s_fail,
        }
        by_station = {
            "laomo.xyz": q_ch, "welfare.ai": q_cg, "mjonly.ai": q_mj, "chatfree.ai": q_chat,
            "fake-charity.test": q_fake, "downgraded.test": q_down, "lowscore.test": q_low, "failing.test": q_fail,
        }
        verif_map = {
            "mjonly.ai": {"verdict": "authentic"},
            "chatfree.ai": {"verdict": "authentic"},
            "fake-charity.test": {"verdict": "fake"},
            "downgraded.test": {"verdict": "downgraded"},
        }
        changes = [
            {"run_at": (NOW - timedelta(days=2)).isoformat(), "type": "down", "domain": "chatfree.ai",
             "model": "claude-sonnet-5-5", "old": ["token", 10.0, 50.0, None], "new": ["token", 6.0, 30.0, None]},
            {"run_at": (NOW - timedelta(days=1)).isoformat(), "type": "down", "domain": "fake-charity.test",
             "model": "deepseek-v4.1-flash", "old": ["token", 2.0, 4.0, None], "new": ["token", 1.0, 2.0, None]},
        ]

        doc = DF.build_deals_feed(stations, by_station, changes, verif_map=verif_map, now=NOW)
        self.assertEqual(doc["schema_version"], 2)
        self.assertEqual(set(doc["counts"].keys()), {"all", "charity", "free", "promo"})
        doms = {it["domain"] for it in doc["items"]}
        for bad in ("fake-charity.test", "downgraded.test", "lowscore.test", "failing.test"):
            self.assertNotIn(bad, doms)

        # Charity tab has both laomo.xyz and welfare.ai
        charity_items = [it for it in doc["items"] if it["tab"] == "charity"]
        self.assertEqual({it["domain"] for it in charity_items}, {"laomo.xyz", "welfare.ai"})
        laomo_it = next(it for it in charity_items if it["domain"] == "laomo.xyz")
        self.assertEqual(laomo_it["tag"], "公益站点")
        self.assertIn("公益中转站", laomo_it["summary"])
        welf_it = next(it for it in charity_items if it["domain"] == "welfare.ai")
        self.assertIn("公益免费组", welf_it["summary"])

        # Chat-first free model ranking: chatfree.ai MUST appear ahead of mjonly.ai
        free_model_items = [it for it in doc["items"] if it["cat"] == "free"]
        free_doms = [it["domain"] for it in free_model_items]
        self.assertLess(free_doms.index("chatfree.ai"), free_doms.index("mjonly.ai"))
        chat_free_it = next(it for it in free_model_items if it["domain"] == "chatfree.ai")
        self.assertEqual(chat_free_it["tag"], "免费送Token")
        # deepseek & gemini are shown; obscure mj-inpaint utility is hidden from preview when chat models exist
        self.assertIn("deepseek-v4.1-flash-free", chat_free_it["summary"])
        self.assertIn("gemini-3.8-flash:free", chat_free_it["summary"])
        self.assertNotIn("mj-inpaint", chat_free_it["summary"])

        # Drop & promo both live under aligned tab="promo"
        chat_cats = {it["cat"]: it for it in doc["items"] if it["domain"] == "chatfree.ai"}
        self.assertEqual(chat_cats["promo"]["tab"], "promo")
        self.assertEqual(chat_cats["drop"]["tab"], "promo")
        self.assertEqual(chat_cats["checkin"]["tab"], "free")
        self.assertIn("新户送 $1.5 免费 Token 额度", chat_cats["checkin"]["summary"])

        # Hygiene
        raw = json.dumps(doc, ensure_ascii=False)
        for bad in ("sk-secret", "ops@chatfree.ai", "OpenAI Responses", "javascript:"):
            self.assertNotIn(bad, raw)

    def test_sponsors_anti_spoof_sanitization_and_strip_rendering(self):
        s_ok, q_ok = _mk_station("good.ai", display_name="公益好站", score_v=72.0, free_models=("deepseek-v4.1-flash-free",), checkin=True)
        cfg = {
            "community_qq_group": "132871458",
            "sponsors": [
                {"title": "造假赞助商", "desc": "不应展示", "href": "/site/spoof.test/", "domain": "spoof.test"},
                {"title": "降智赞助商", "desc": "外链也不应展示", "href": "https://downgraded.test/go"},
                {"title": "过期赞助商", "desc": "已过期", "href": "/site/good.ai/", "expires_at": "2026-11-01"},
                {"title": "XSS测试", "desc": "坏链接", "href": "javascript:alert(1)"},
                {"title": "合规算力伙伴", "desc": "稳定官转 · 支持小额试用 sk-secret1234567890abcd", "href": "/site/good.ai/", "tag": "赞助"},
            ],
        }
        verif_map = {
            "spoof.test": {"verdict": "fake"},
            "downgraded.test": {"verdict": "downgraded"},
            "good.ai": {"verdict": "authentic"},
        }
        doc = DF.build_deals_feed({"good.ai": s_ok}, {"good.ai": q_ok}, [], verif_map=verif_map, now=NOW, cfg=cfg)
        self.assertEqual(len(doc["sponsors"]), 1)
        sp = doc["sponsors"][0]
        self.assertEqual(sp["title"], "合规算力伙伴")
        self.assertEqual(sp["domain"], "good.ai")
        self.assertNotIn("sk-secret", sp["desc"])

        # Render strip WITH active sponsor
        html_active = DF.render_home_activity_strip(doc, cfg)
        self.assertNotIn("<h2", html_active)
        self.assertIn('class="act-strip"', html_active)
        for tab in ("charity", "free", "promo", "all"):
            self.assertIn(f'data-open-deals="{tab}"', html_active)
        self.assertIn("合规算力伙伴", html_active)
        self.assertIn("不影响评分与排序", html_active)
        self.assertIn('rel="sponsored"', html_active)
        self.assertEqual(VD.jargon_hits(html_active), [])

        # Render strip WITHOUT sponsor -> default ad-rental card + QQ copy
        doc_no_sp = dict(doc, sponsors=[])
        html_rent = DF.render_home_activity_strip(doc_no_sp, cfg)
        self.assertNotIn("<h2", html_rent)
        self.assertIn("广告位招租 · 虚位以待", html_rent)
        self.assertIn('href="/submit/#sponsor"', html_rent)
        self.assertIn('data-copy-text="132871458"', html_rent)


class DealsAuditVerifySubmitAndFrontendTests(unittest.TestCase):
    def test_verify_dist_and_gate5_catch_sponsor_and_item_leaks(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "data" / "verifications").mkdir(parents=True)
            (root / "dist").mkdir()
            (root / "data" / "verifications" / "latest.json").write_text(
                json.dumps({"stations": {"spoof.test": {"verdict": "fake"}, "badsp.test": {"verdict": "downgraded"}, "good.ai": {"verdict": "authentic"}}}),
                encoding="utf-8",
            )
            (root / "dist" / "index.html").write_text("<html></html>", encoding="utf-8")

            clean_doc = {
                "schema_version": 2, "version": "abcd1234", "counts": {"all": 1, "charity": 0, "free": 1, "promo": 0},
                "items": [{"id": "1", "cat": "free", "tab": "free", "tag": "免费送Token", "domain": "good.ai", "name": "Good",
                           "grade": "B", "score": 74.0, "verified": True, "date": "2026-12-02", "title": "免费模型", "summary": "含免费模型", "href": "/site/good.ai/"}],
                "sponsors": [{"id": "sp1", "tag": "赞助", "title": "合规伙伴", "desc": "公开透明", "href": "/site/good.ai/", "domain": "good.ai", "external": False}],
            }
            (root / "dist" / "deals-feed.json").write_text(json.dumps(clean_doc, ensure_ascii=False), encoding="utf-8")
            self.assertEqual(VD.check_deals_feed(root / "dist"), [])
            g5_ok = AD.audit_gate5_verification_anti_spoof(root)
            self.assertEqual(g5_ok["hard_fails"], [])
            self.assertEqual(g5_ok["metrics"]["deals_feed_leaks"], [])
            self.assertEqual(g5_ok["metrics"]["sponsor_leaks"], [])

            # Fake item + downgraded sponsor (inferred from https href) + unsafe sponsor href
            bad_doc = {
                "schema_version": 2, "version": "deadbeef", "counts": {"all": 1, "charity": 0, "free": 0, "promo": 1},
                "items": [{"id": "2", "cat": "promo", "tab": "promo", "tag": "近期活动", "domain": "spoof.test", "name": "Spoof",
                           "grade": "B", "score": 70.0, "verified": False, "date": "2026-12-02", "title": "sk-1234567890abcdef",
                           "summary": "a@b.co Turnstile", "href": "javascript:alert(1)"}],
                "sponsors": [
                    {"id": "sp2", "tag": "赞助", "title": "坏赞助", "desc": "test", "href": "https://badsp.test/promo"},
                    {"id": "sp3", "tag": "赞助", "title": "坏链", "desc": "test", "href": "http://insecure.test/"},
                ],
            }
            (root / "dist" / "deals-feed.json").write_text(json.dumps(bad_doc, ensure_ascii=False), encoding="utf-8")
            errs = " | ".join(VD.check_deals_feed(root / "dist"))
            self.assertIn("secret", errs)
            self.assertIn("email", errs)
            self.assertIn("jargon", errs)
            self.assertIn("unsafe href", errs)
            self.assertIn("unsafe sponsor href", errs)
            g5_bad = AD.audit_gate5_verification_anti_spoof(root)
            self.assertEqual(g5_bad["metrics"]["sponsor_leaks"], ["badsp.test"])
            self.assertEqual(g5_bad["metrics"]["deals_feed_leaks"], ["badsp.test", "spoof.test"])
            self.assertTrue(any("sponsors" in h for h in g5_bad["hard_fails"]))

    def test_submit_page_sponsor_section_and_home_strip_placement(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        site = B.Site(cfg, NOW, "v2", deals_ver="1a2b3c4d")
        SP.build_submit(site, cfg, 100)
        sub_doc = site._pending[-1][1]
        self.assertIn('<option value="广告位合作">广告位出租 / 品牌合作咨询</option>', sub_doc)
        self.assertIn('<h2 id="sponsor">六、广告位出租与合作说明</h2>', sub_doc)
        self.assertIn("首页活动窗右侧推广位", sub_doc)
        self.assertIn("全站活动消息窗置顶位", sub_doc)
        self.assertIn("绝不干涉评分与排序", sub_doc)
        self.assertIn("submit@agentied.work", sub_doc)
        self.assertIn("132871458", sub_doc)

        # Homepage build (Proto C + 2a) keeps first-fold free of commercial clutter by placing .act-strip in Zone 1 after hero/wizard
        s1, q1 = _mk_station("good.ai", display_name="老魔公益站", score_v=72.0, free_models=("deepseek-v4.1-flash-free",), checkin=True)
        B.build_home(site, cfg, {}, {"good.ai": s1}, {}, [], {}, [], by_station={"good.ai": q1})
        home_doc = site._pending[-1][1]
        self.assertIn('class="act-strip"', home_doc)
        self.assertLess(home_doc.index('id="sec-wizard"'), home_doc.index('class="hz-band hz-z1"'))
        self.assertLess(home_doc.index('class="hz-band hz-z1"'), home_doc.index('class="act-strip"'))
        self.assertEqual(home_doc.count("<svg"), home_doc.count("</svg>"))

    def test_header_bell_js_hooks_and_css_balance(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        site = B.Site(cfg, NOW, "v2", deals_ver="1a2b3c4d")
        site.page("/x/", "X", "d", "<p>x</p>")
        doc = site._pending[-1][1]
        self.assertIn('id="deals-btn"', doc)
        self.assertIn('data-ver="1a2b3c4d"', doc)
        self.assertIn('class="msg-dot" hidden', doc)
        self.assertIn('class="top-acts"', doc)

        js = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        for hook in ("deals-btn", "deals-panel", "/deals-feed.json", "deals_seen_ver", "data-dp-tab", "data-open-deals", "dp-sp", "deal-sub", "公益站", "免费送Token", "近期活动"):
            self.assertIn(hook, js)
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        for sel in (".top-acts{", ".msg-btn{", ".deals-panel[hidden]{display:none}", ".deal-tag.c-charity{", "-webkit-line-clamp:2", ".act-strip{", ".ad-slot{"):
            self.assertIn(sel, css)
        mini = B.minify_css(css)
        self.assertEqual(mini.count("{"), mini.count("}"))

        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        for rel in ("assets/app.js", "functions/site/[[slug]].js"):
            r = subprocess.run([node, "--check", str(ROOT / rel)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, msg=f"{rel}: {r.stderr}")


if __name__ == "__main__":
    unittest.main()

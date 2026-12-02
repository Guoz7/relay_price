"""Tests for site-wide click-to-open deals & freebies feed (tools/deals_feed.py), header bell, audits & JS/CSS."""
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
import verify_dist as VD  # noqa: E402

NOW = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)


def _mk_station(
    dom: str,
    *,
    score_v: float = 72.0,
    fails: int = 0,
    free_models: tuple[str, ...] = (),
    zero_group: bool = False,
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
        u_grp["free-tier"] = "免费公益分组"
    pr = {"data": data_rows, "group_ratio": g_ratio, "usable_group": u_grp}
    status = {
        "system_name": dom,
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
    st = dict(meta, display_name=dom, score=sc, fetched_at=NOW, consecutive_failures=fails, parsed=len(qs))
    return st, qs


class DealsFeedCoreTests(unittest.TestCase):
    def test_promo_positive_and_negative_regex_filtering(self):
        # Positive promos accepted
        self.assertTrue(DF.is_promo_text("双十二抽奖活动", "充值满赠 20%，限时福利"))
        self.assertTrue(DF.is_promo_text("限时 36折 优惠", "Claude 常规分组降价"))
        self.assertTrue(DF.is_promo_text("Top-up offer", "15% bonus credit for new users"))
        # Negative-intent notices MUST be rejected even if they contain positive words
        self.assertFalse(DF.is_promo_text("暂停新用户注册", "免费用户暂时无法注册"))
        self.assertFalse(DF.is_promo_text("系统维护公告", "限时免费分组停服维护"))
        self.assertFalse(DF.is_promo_text("价格上调通知", "部分特惠线路涨价"))
        self.assertFalse(DF.is_promo_text("常规更新", "优化了后台界面排版"))

    def test_four_buckets_anti_spoof_quality_and_hygiene(self):
        s_ok, q_ok = _mk_station(
            "good.ai", score_v=74.0, free_models=("deepseek-v4.1-flash-free", "gpt-5-mini-free"),
            checkin=True, new_user_usd=1.0, no_email=True,
            anns=[{"date": "2026-12-02", "title": "年末抽奖满赠活动", "excerpt": "充值 36折 联系 ops@good.ai 密钥 sk-secret1234567890abcd 支持 OpenAI Responses", "type": "success"}],
        )
        s_neg, q_neg = _mk_station(
            "paused.ai", score_v=72.0,
            anns=[{"date": "2026-12-02", "title": "暂停注册公告", "excerpt": "暂时关闭免费注册", "type": "warning"}],
        )
        s_fake, q_fake = _mk_station(
            "fake.test", score_v=85.0, free_models=("gpt-6-free",), checkin=True,
            anns=[{"date": "2026-12-02", "title": "超级白嫖活动", "excerpt": "免费送额度", "type": "success"}],
        )
        s_down, q_down = _mk_station("downgraded.test", score_v=80.0, free_models=("claude-free",), checkin=True)
        s_low, q_low = _mk_station("lowscore.test", score_v=42.0, free_models=("free-1",), checkin=True)
        s_fail, q_fail = _mk_station("failing.test", score_v=70.0, fails=3, free_models=("free-2",), checkin=True)
        s_zero, q_zero = _mk_station("zerogrp.ai", score_v=68.0, zero_group=True)

        stations = {
            "good.ai": s_ok, "paused.ai": s_neg, "fake.test": s_fake,
            "downgraded.test": s_down, "lowscore.test": s_low, "failing.test": s_fail, "zerogrp.ai": s_zero,
        }
        by_station = {
            "good.ai": q_ok, "paused.ai": q_neg, "fake.test": q_fake,
            "downgraded.test": q_down, "lowscore.test": q_low, "failing.test": q_fail, "zerogrp.ai": q_zero,
        }
        verif_map = {
            "good.ai": {"verdict": "authentic"},
            "fake.test": {"verdict": "fake"},
            "downgraded.test": {"verdict": "downgraded"},
        }
        changes = [
            # Valid 40% drop within 7 days -> INCLUDED
            {"run_at": (NOW - timedelta(days=2)).isoformat(), "type": "down", "domain": "good.ai",
             "model": "claude-sonnet-5-5", "old": ["token", 10.0, 50.0, None], "new": ["token", 6.0, 30.0, None]},
            # >95% glitch drop -> REJECTED
            {"run_at": (NOW - timedelta(days=1)).isoformat(), "type": "down", "domain": "paused.ai",
             "model": "gpt-6-astra", "old": ["token", 100.0, 300.0, None], "new": ["token", 1.0, 3.0, None]},
            # Older than 7 days -> REJECTED
            {"run_at": (NOW - timedelta(days=10)).isoformat(), "type": "down", "domain": "zerogrp.ai",
             "model": "gpt-5.4", "old": ["token", 10.0, 30.0, None], "new": ["token", 5.0, 15.0, None]},
            # Fake station drop -> EXCLUDED
            {"run_at": (NOW - timedelta(days=1)).isoformat(), "type": "down", "domain": "fake.test",
             "model": "deepseek-v4.1-flash", "old": ["token", 2.0, 4.0, None], "new": ["token", 1.0, 2.0, None]},
        ]

        doc = DF.build_deals_feed(stations, by_station, changes, verif_map=verif_map, now=NOW)
        self.assertEqual(doc["schema_version"], 1)
        self.assertEqual(len(doc["version"]), 8)
        doms = {it["domain"] for it in doc["items"]}
        for bad in ("fake.test", "downgraded.test", "lowscore.test", "failing.test"):
            self.assertNotIn(bad, doms)
        # paused.ai had negative promo ("暂停注册") and >95% drop glitch -> must not appear
        self.assertNotIn("paused.ai", doms)

        cats_good = {it["cat"]: it for it in doc["items"] if it["domain"] == "good.ai"}
        self.assertEqual(set(cats_good.keys()), {"promo", "free", "checkin", "drop"})
        self.assertEqual(cats_good["free"]["tab"], "free")
        self.assertEqual(cats_good["checkin"]["tab"], "free")
        self.assertEqual(cats_good["promo"]["tab"], "promo")
        self.assertEqual(cats_good["drop"]["tab"], "drop")
        self.assertIn("降价 40%", cats_good["drop"]["summary"])
        self.assertIn("deepseek-v4.1-flash-free", cats_good["free"]["summary"])
        self.assertIn("支持每日签到领额度", cats_good["checkin"]["summary"])
        self.assertIn("免邮箱秒注册", cats_good["checkin"]["summary"])
        self.assertTrue(cats_good["promo"]["verified"])
        # Hygiene: zero secret, zero email, zero jargon
        raw = json.dumps(doc, ensure_ascii=False)
        for bad in ("sk-secret", "ops@good.ai", "OpenAI Responses", "javascript:"):
            self.assertNotIn(bad, raw)
        self.assertEqual(doc["counts"]["all"], len(doc["items"]))
        self.assertEqual(doc["counts"]["free"], sum(1 for x in doc["items"] if x["tab"] == "free"))

        # Verify zero-ratio selectable group station included under free
        self.assertIn("zerogrp.ai", doms)


class DealsAuditVerifyAndHeaderTests(unittest.TestCase):
    def test_verify_dist_check_deals_feed_and_gate5_anti_spoof(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "data" / "verifications").mkdir(parents=True)
            (root / "dist").mkdir()
            (root / "data" / "verifications" / "latest.json").write_text(
                json.dumps({"stations": {"spoof.test": {"verdict": "fake"}, "good.ai": {"verdict": "authentic"}}}),
                encoding="utf-8",
            )
            (root / "dist" / "index.html").write_text("<html></html>", encoding="utf-8")

            # Clean deals-feed.json passes both check_deals_feed and Gate 5
            clean_doc = {
                "schema_version": 1, "version": "abcd1234", "counts": {"all": 1, "free": 1, "promo": 0, "drop": 0},
                "items": [{"id": "1", "cat": "free", "tab": "free", "tag": "免费模型", "domain": "good.ai", "name": "Good",
                           "grade": "B", "score": 74.0, "verified": True, "date": "2026-12-02", "title": "免费模型", "summary": "含免费模型", "href": "/site/good.ai/"}],
            }
            (root / "dist" / "deals-feed.json").write_text(json.dumps(clean_doc, ensure_ascii=False), encoding="utf-8")
            self.assertEqual(VD.check_deals_feed(root / "dist"), [])
            g5_ok = AD.audit_gate5_verification_anti_spoof(root)
            self.assertEqual(g5_ok["hard_fails"], [])
            self.assertEqual(g5_ok["metrics"]["deals_feed_leaks"], [])

            # Leaking fake station into deals-feed.json trips Gate 5; unsafe href / secret / jargon trips check_deals_feed
            bad_doc = {
                "schema_version": 1, "version": "deadbeef", "counts": {"all": 1, "free": 0, "promo": 1, "drop": 0},
                "items": [{"id": "2", "cat": "promo", "tab": "promo", "tag": "站内活动", "domain": "spoof.test", "name": "Spoof",
                           "grade": "B", "score": 70.0, "verified": False, "date": "2026-12-02", "title": "sk-1234567890abcdef",
                           "summary": "a@b.co Turnstile", "href": "javascript:alert(1)"}],
            }
            (root / "dist" / "deals-feed.json").write_text(json.dumps(bad_doc, ensure_ascii=False), encoding="utf-8")
            errs = " | ".join(VD.check_deals_feed(root / "dist"))
            self.assertIn("secret", errs)
            self.assertIn("email", errs)
            self.assertIn("jargon", errs)
            self.assertIn("unsafe href", errs)
            g5_bad = AD.audit_gate5_verification_anti_spoof(root)
            self.assertEqual(g5_bad["metrics"]["deals_feed_leaks"], ["spoof.test"])
            self.assertTrue(any("deals-feed.json" in h for h in g5_bad["hard_fails"]))

    def test_header_bell_stage0_js_and_css(self):
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        site = B.Site(cfg, NOW, "v2", deals_ver="1a2b3c4d")
        site.page("/x/", "X", "d", "<p>x</p>")
        doc = site._pending[-1][1]
        self.assertIn('id="deals-btn"', doc)
        self.assertIn('data-ver="1a2b3c4d"', doc)
        self.assertIn('class="msg-dot" hidden', doc)
        self.assertIn('class="top-acts"', doc)
        self.assertEqual(doc.count("<svg"), doc.count("</svg>"))

        js = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        for hook in ("deals-btn", "deals-panel", "/deals-feed.json", "deals_seen_ver", "data-dp-tab"):
            self.assertIn(hook, js)
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        for sel in (".top-acts{", ".msg-btn{", ".deals-panel[hidden]{display:none}", ".deal-it{"):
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

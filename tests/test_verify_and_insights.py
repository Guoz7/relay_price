import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import build as B  # noqa: E402
import pricing as P  # noqa: E402
import scoring as S  # noqa: E402
import station_insights as SI  # noqa: E402
import verify_model as VM  # noqa: E402
import verify_page as VP  # noqa: E402


def _deep(*args, **kwargs) -> str:
    """Section 03 trust card + Section 04 raw evidence cards, joined (replaces the retired 4-card bento)."""
    return "".join(B.station_deep_dive(*args, **kwargs))


class DummySite:
    def __init__(self):
        self.cfg = {"site_name": "API 比价雷达", "base_url": "https://agentied.work"}
        self.now = datetime(2026, 11, 27, 0, 0, tzinfo=timezone.utc)
        self.pages = {}

    def page(self, path, title, desc, body, **kwargs):
        self.pages[path] = {"title": title, "desc": desc, "body": body, "kwargs": kwargs}


class VerifyAndInsightsTests(unittest.TestCase):
    def test_verify_model_helpers(self):
        self.assertEqual(VM.normalize_base_url("api.example.com/v1/messages/"), "https://api.example.com")
        self.assertEqual(VM.normalize_base_url("https://relay.test/v1"), "https://relay.test")
        self.assertEqual(VM.detect_protocol("claude-sonnet-5-5"), "anthropic")
        self.assertEqual(VM.detect_protocol("gpt-6-astra"), "openai-response")
        self.assertEqual(VM.detect_protocol("deepseek-v4.1-flash"), "openai")
        self.assertTrue(VM.model_echo_matches("claude-sonnet-5-5", "claude-sonnet-5.5-20261001"))
        self.assertFalse(VM.model_echo_matches("claude-sonnet-5-5", "deepseek-v4-chat"))

    def test_verify_page_renders_cleanly(self):
        import re, subprocess
        site = DummySite()
        VP.build_verify(site)
        self.assertIn("/verify/", site.pages)
        body = site.pages["/verify/"]["body"]
        self.assertIn('id="verify-app"', body)
        self.assertIn("/api/verify", body)
        self.assertIn("verify_model.py", body)
        for tier in ("l1_auth", "l2_iq", "l3_deep"):
            self.assertIn(f'data-vtier="{tier}"', body)
        for label in ("L1 快速真伪", "L2 真伪 + 智商抽检", "L3 深度防降级", "推荐", "真伪特征分", "智商保真分"):
            self.assertIn(label, body)
        self.assertIn('id="v-gauges"', body)
        self.assertIn("--tier", body)
        self.assertIn("--reference-url", body)
        self.assertIn('id="v-seed"', body)
        for cid in VM.ALL_CHECKS:
            self.assertIn(f'value="{cid}"', body)
        scripts = re.findall(r"<script>(.*?)</script>", body, re.S)
        self.assertTrue(scripts)
        with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
            tf.write("\n".join(scripts))
            js_path = Path(tf.name)
        try:
            r = subprocess.run(["node", "--check", str(js_path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(r.returncode, 0, msg=r.stderr)
        finally:
            js_path.unlink(missing_ok=True)

    def test_price_stability_classification(self):
        changes = [
            {"domain": "steady.test", "type": "down", "run_at": "2026-11-20T00:00:00Z", "old": ["token", 2.0, 8.0, None, 2.0, 8.0, None, "default"], "new": ["token", 1.5, 6.0, None, 1.5, 6.0, None, "default"]},
            {"domain": "hike.test", "type": "up", "run_at": "2026-11-25T00:00:00Z", "old": ["token", 1.0, 4.0, None, 1.0, 4.0, None, "default"], "new": ["token", 1.8, 7.2, None, 1.8, 7.2, None, "default"]},
        ]
        m = SI.compute_price_stability(changes)
        self.assertEqual(m["steady.test"]["cls"], "ok")
        self.assertEqual(m["steady.test"]["downs"], 1)
        self.assertEqual(m["hike.test"]["cls"], "danger")
        self.assertEqual(m["hike.test"]["max_up_pct"], 80.0)

    def test_domain_age_formatting(self):
        short, long_s, cls = SI.fmt_domain_age(95)
        self.assertEqual(short, "95 天")
        self.assertIn("新站预警", long_s)
        self.assertEqual(cls, "warn")
        short2, _, cls2 = SI.fmt_domain_age(820)
        self.assertEqual(short2, "2.2 年")
        self.assertEqual(cls2, "ok")
        self.assertEqual(SI.fmt_domain_age(None)[0], "未知")

    def test_load_reviews_and_station_bento(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td)
            (p / "reviews.json").write_text(json.dumps({
                "reviews": [
                    {"domain": "demo.test", "rating": 5, "model": "claude-sonnet-5-5", "author": "alice", "date": "2026-11-26", "summary": "Thinking sig & cache pass."},
                ]
            }), encoding="utf-8")
            revs = SI.load_reviews(p)
            self.assertEqual(len(revs["demo.test"]), 1)

            dims = [S.Dim("stability", 90, ""), S.Dim("longevity", 80, ""), S.Dim("transparency", 90, ""),
                    S.Dim("reputation", 70, ""), S.Dim("latency", 90, "")]
            st = {"display_name": "Demo", "score": S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)}
            q = P.Quote(domain="demo.test", model="claude-sonnet-5-5", canonical="claude-sonnet-5-5", family="claude",
                        kind="token", group="default", group_ratio=1.0, group_desc=None)
            it = {"domain_age_days": 730, "domain_registered_at": "2024-11-27", "domain_expires_at": "2027-11-27",
                  "registrar": "Cloudflare", "tranco_rank": 120000, "sources": ["linux.do"]}
            html = _deep("demo.test", st, [q], it, {"attempts": 10, "successes": 10, "ms": [420]}, None, revs["demo.test"])
            self.assertIn("防暗涨记录", html)
            self.assertIn("Cloudflare", html)
            self.assertIn("Tranco #120,000", html)
            self.assertIn("/verify/?base_url=https%3A%2F%2Fdemo.test", html)
            self.assertIn("★ 5.0 / 5", html)
            self.assertIn("@alice", html)
            self.assertIn("模型真伪与降智抽检", html)
            self.assertIn("最高只给 B 级（74 分）", html)
            self.assertNotIn("Stage 1", html)
            self.assertEqual(html.count("<div"), html.count("</div>"))

    def test_probe_panel_and_bento_render_authenticity_iq_tiers(self):
        probe = {"window_days": 7, "total_samples": 30, "ok_samples": 30, "success_rate": 1.0, "avg_ttft_ms": 200.0,
                 "tool_call_pass_rate": 1.0, "cache_hit_rate": 1.0, "billing_drift_pct": 0.5, "passed_stage2": False,
                 "auth_samples": 8, "auth_pass_rate": 0.875, "iq_samples": 6, "iq_pass_rate": 0.5,
                 "context_samples": 0, "context_pass_rate": None, "tamper_accepted_count": 1, "verified_tier": "L0",
                 "downgrade_alert": True, "downgrade_reasons": ["近 24h 智商通过率 0%（低于 65%）"],
                 "last_probed_at": "2026-11-26T10:00:00+00:00", "daily": [["2026-11-26", 30, 30]]}
        dims = [S.Dim("stability", 95, ""), S.Dim("longevity", 95, ""), S.Dim("transparency", 95, ""),
                S.Dim("reputation", 95, ""), S.Dim("latency", 95, "")]
        sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=12, probe=probe)
        self.assertLessEqual(sc.total, S.STAGE2_FAIL_CAP)
        panel = B.probe_panel(sc)
        for txt in ("已验证档位", "真伪通过率", "智商抽检 / 长文多跳", "篡改签名被接受次数", "88%", "50% / —", "近 24h 降级告警"):
            self.assertIn(txt, panel)
        self.assertEqual(panel.count("<div"), panel.count("</div>"))
        html = _deep("demo.test", {"display_name": "Demo", "score": sc}, [], {}, {}, None, [])
        self.assertIn("模型真伪与降智抽检", html)
        self.assertIn("篡改被接受 1 次", html)
        self.assertEqual(html.count("<div"), html.count("</div>"))

    def test_about_page_explains_tiers_and_veto(self):
        site = DummySite()
        B.build_about(site, {})
        body = site.pages["/about/"]["body"]
        for txt in ("L0 · 未验证", "L1 · 快速真伪", "L2 · 真伪 + 智商抽检", "L3 · 深度防降级", "真伪特征分", "智商保真分",
                    "真伪/智商否决", "双窗口", "预算熔断", "Mulberry32"):
            self.assertIn(txt, body)
        for tag in ("table", "tr", "ul", "li", "p", "section"):
            self.assertEqual(body.count(f"<{tag}>") + body.count(f"<{tag} "), body.count(f"</{tag}>"), tag)


    # ---- stability score / volatility
    @staticmethod
    def _chg(dom, typ, old, new, run="2026-11-20T00:00:00Z", model="m1"):
        return {"domain": dom, "type": typ, "run_at": run, "model": model,
                "old": ["token", old, old * 4, None, old, old * 4, None, "default"],
                "new": ["token", new, new * 4, None, new, new * 4, None, "default"]}

    def test_classify_move_rounding_drop_and_hikes(self):
        self.assertEqual(SI.classify_move(self._chg("x", "up", 1.0, 1.01))[0], "rounding")
        self.assertEqual(SI.classify_move(self._chg("x", "down", 1.0, 0.995))[0], "rounding")
        self.assertEqual(SI.classify_move(self._chg("x", "down", 1.0, 0.7))[0], "drop")
        self.assertEqual(SI.classify_move(self._chg("x", "up", 1.0, 1.1))[0], "minor_hike")
        self.assertEqual(SI.classify_move(self._chg("x", "up", 1.0, 1.3))[0], "sharp_hike")
        self.assertEqual(SI.classify_move(self._chg("x", "up", 1.0, 1.6))[0], "extreme_hike")
        self.assertEqual(SI.classify_move({"type": "new"})[0], "other")
        self.assertEqual(SI.classify_move({"type": "up", "old": None, "new": None})[0], "minor_hike")

    def test_stability_score_bounds_and_determinism(self):
        self.assertEqual(SI.stability_score(minor_events=0, sharp_events=0, max_up_pct=0, hike_models=0), 100)
        worst = SI.stability_score(minor_events=50, sharp_events=50, max_up_pct=300, hike_models=99, outs=99, removed=999)
        self.assertGreaterEqual(worst, 0)
        self.assertLessEqual(worst, 100)
        a = SI.stability_score(minor_events=2, sharp_events=1, max_up_pct=25, hike_models=3)
        self.assertEqual(a, SI.stability_score(minor_events=2, sharp_events=1, max_up_pct=25, hike_models=3))
        self.assertLess(SI.stability_score(minor_events=0, sharp_events=1, max_up_pct=25, hike_models=1),
                        SI.stability_score(minor_events=1, sharp_events=0, max_up_pct=5, hike_models=1))

    def test_stability_benign_vs_hikes(self):
        m = SI.compute_price_stability([
            self._chg("round.test", "up", 1.0, 1.01),
            self._chg("round.test", "down", 1.0, 0.99, model="m2"),
            self._chg("drop.test", "down", 2.0, 1.0),
            self._chg("minor.test", "up", 1.0, 1.1),
            self._chg("freq.test", "up", 1.0, 1.1, run="2026-11-01T00:00:00Z"),
            self._chg("freq.test", "up", 1.0, 1.1, run="2026-11-08T00:00:00Z"),
            self._chg("freq.test", "up", 1.0, 1.1, run="2026-11-15T00:00:00Z"),
            self._chg("freq.test", "up", 1.0, 1.25, run="2026-11-22T00:00:00Z"),
        ])
        r = m["round.test"]
        self.assertEqual((r["stability_score"], r["cls"], r["rounding"], r["hike_events"]), (100, "ok", 2, 0))
        self.assertEqual(r["label"], "价格平稳 · 仅微调")
        self.assertIsNone(r["last_up_at"])
        self.assertIn("舍入微调", r["volatility_summary"])
        d = m["drop.test"]
        self.assertEqual((d["stability_score"], d["cls"], d["label"]), (100, "ok", "平稳 · 近期降价"))
        self.assertTrue(d["volatility_summary"].startswith("近 30 天无涨价"))
        mi = m["minor.test"]
        self.assertEqual((mi["cls"], mi["label"], mi["hike_events"]), ("warn", "近期小幅上调", 1))
        self.assertEqual(mi["stability_score"], 94)
        f = m["freq.test"]
        self.assertEqual((f["hike_events"], f["sharp_events"], f["minor_hikes"], f["sharp_hikes"]), (4, 1, 3, 1))
        self.assertEqual(f["stability_score"], 61)
        self.assertEqual((f["cls"], f["label"]), ("danger", "高频暗涨预警"))
        self.assertEqual(f["last_up_at"], "2026-11-22T00:00:00Z")
        self.assertIn("4 次涨价调整", f["volatility_summary"])
        self.assertEqual(SI.stability_band(100), "ok")
        self.assertEqual(SI.stability_band(70), "warn")
        self.assertEqual(SI.stability_band(10), "danger")
        self.assertEqual(SI.stability_band(None), "")

    def test_hikes_in_same_run_count_as_one_event(self):
        m = SI.compute_price_stability([self._chg("bulk.test", "up", 1.0, 1.1, model=f"m{i}") for i in range(12)])
        b = m["bulk.test"]
        self.assertEqual((b["ups"], b["hike_events"], b["hike_models"]), (12, 1, 12))
        self.assertEqual(b["stability_score"], 86)

    # ---- domain longevity / expiry
    def test_longevity_pct_and_expiry_risk(self):
        self.assertEqual(SI.longevity_pct(0), 0)
        self.assertEqual(SI.longevity_pct(365), 33)
        self.assertEqual(SI.longevity_pct(5000), 100)
        self.assertIsNone(SI.longevity_pct(None))
        self.assertIsNone(SI.longevity_pct(-1))
        self.assertIsNone(SI.longevity_pct(True))
        now = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc)
        self.assertEqual(SI.expiry_risk("2026-12-27", now), {"days_left": 30, "level": "soon"})
        self.assertEqual(SI.expiry_risk("2027-01-26T00:00:00Z", now)["level"], "soon")
        self.assertEqual(SI.expiry_risk("2027-01-27", now)["level"], "ok")
        self.assertEqual(SI.expiry_risk("2026-11-01", now), {"days_left": -26, "level": "expired"})
        self.assertIsNone(SI.expiry_risk("未知", now))
        self.assertIsNone(SI.expiry_risk(None, now))
        self.assertIsNone(SI.expiry_risk("2027-01-01", None))

    # ---- reviews
    def test_review_signals_and_summary(self):
        revs = [
            {"rating": 5, "signals": ["verified", "扣费一致", "bogus"]},
            {"rating": "4", "signals": "暗涨预警：出现未通知暗涨价或分组倍率突变"},
            {"rating": 9, "signals": ["VERIFY", "429"]},
        ]
        self.assertEqual(SI.review_signals(revs[0]), ["verified", "billing_match"])
        self.assertEqual(SI.review_signals(revs[1]), ["price_hike"])
        self.assertEqual(SI.review_signals(revs[2]), ["verified", "rate_limit"])
        self.assertEqual(SI.review_signals({}), [])
        self.assertIsNone(SI.review_rating(revs[2]))
        s = SI.review_summary(revs)
        self.assertEqual((s["count"], s["rated"], s["avg"], s["pct"]), (3, 2, 4.5, 90))
        self.assertEqual([x[0] for x in s["signals"]], ["verified", "billing_match", "price_hike", "rate_limit"])
        self.assertEqual(dict((k, n) for k, _l, _c, n in s["signals"])["verified"], 2)
        self.assertEqual(SI.review_summary([])["avg"], None)

    def test_reviews_json_and_issue_template_consistent(self):
        root = Path(__file__).resolve().parent.parent
        doc = json.loads((root / "data" / "reviews.json").read_text(encoding="utf-8"))
        self.assertIsInstance(doc["reviews"], list)
        self.assertEqual(set(doc["signal_keys"]), set(SI.REVIEW_SIGNALS))
        tpl = (root / ".github" / "ISSUE_TEMPLATE" / "station-review.yml").read_text(encoding="utf-8")
        labels = [ln.split("label:", 1)[1].strip() for ln in tpl.splitlines() if ln.strip().startswith("- label:")]
        self.assertEqual(len(labels), 5)
        keys = [SI.review_signals({"signals": [lb]}) for lb in labels]
        self.assertEqual(sorted(k[0] for k in keys), sorted(SI.REVIEW_SIGNALS))

    # ---- rendered bento & rank table
    def _station(self, dom="demo.test"):
        dims = [S.Dim("stability", 90, ""), S.Dim("longevity", 80, ""), S.Dim("transparency", 90, ""),
                S.Dim("reputation", 70, ""), S.Dim("latency", 90, "")]
        return {"display_name": "Demo", "score": S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10),
                "topup_price": 1.0, "parsed": 3, "fetched_at": datetime(2026, 11, 26, tzinfo=timezone.utc)}

    def test_bento_stability_expiry_and_review_signals(self):
        st = self._station()
        stab = SI.compute_price_stability([self._chg("demo.test", "up", 1.0, 1.8, run="2026-11-25T00:00:00Z")])["demo.test"]
        it = {"domain_age_days": 400, "domain_expires_at": "2026-12-20", "sources": []}
        revs = [{"domain": "demo.test", "rating": 4, "author": "bob", "date": "2026-11-20", "model": "gpt-6-astra",
                 "summary": "ok", "signals": ["verified", "price_hike"]}]
        now = datetime(2026, 11, 27, tzinfo=timezone.utc)
        html = _deep("demo.test", st, [], it, {}, stab, revs, now=now)
        self.assertIn(f'<b class="danger">{stab["stability_score"]}</b>', html)
        self.assertIn('class="meter danger"', html)
        self.assertIn("近期有大幅涨价", html)
        self.assertIn("急涨 ×1", html)
        self.assertIn("最近涨价</dt><dd>2026-11-25", html)
        self.assertIn("23 天后到期", html)
        self.assertIn('aria-valuenow="37"', html)
        self.assertIn("3 年+", html)
        self.assertIn('class="stars" style="--p:80%"', html)
        self.assertIn("验真通过 ×1", html)
        self.assertIn("暗涨预警 ×1", html)
        self.assertIn("★ 4.0 / 5", html)
        self.assertIn("template=station-review.yml", html)
        expired = _deep("demo.test", st, [], {"domain_expires_at": "2026-01-01"}, {}, None, [], now=now)
        self.assertIn("域名已过期", expired)
        self.assertIn('<b class="ok">100</b>', expired)
        self.assertIn("暂无站内实评", expired)
        self.assertNotIn("天后到期", _deep("demo.test", st, [], {"domain_expires_at": "bad"}, {}, None, [], now=now))
        self.assertNotIn("天后到期", _deep("demo.test", st, [], it, {}, None, []))

    def test_station_rank_table_stability_and_sort_hints(self):
        stations = {"a.test": self._station("a.test"), "b.test": self._station("b.test")}
        stab = SI.compute_price_stability([self._chg("a.test", "up", 1.0, 1.8)])
        html = B.station_rank_table(stations, {}, datetime(2026, 11, 27, tzinfo=timezone.utc),
                                    intel={"a.test": {"domain_age_days": 800}}, stability_map=stab)
        self.assertIn('table class="qt sortable rank"', html)
        for head in ("站点 · 模型数 · 评论", "小白评分", "旗舰实付价", "稳定性", "缓存率", "热度规模"):
            self.assertIn(f'<button type="button">{head}</button>', html)
        self.assertIn("近期涨价", html)
        self.assertIn("★ ", html)
        self.assertIn("款模型", html)
        self.assertNotIn(">防暗涨<", html)
        self.assertNotIn("30日价格", html)
        self.assertEqual(html.count("<tr>"), html.count("</tr>"))

    # ---- V3 scoring + inline SVG chart integration
    def test_price_stability_daily_impulses(self):
        chg = [self._chg("x.test", "up", 1.0, 2.4, run="2026-11-26T01:00:00Z", model="a"),
               self._chg("x.test", "up", 1.0, 1.1, run="2026-11-26T05:00:00Z", model="b"),
               self._chg("x.test", "down", 2.0, 1.5, run="2026-11-20T00:00:00Z"),
               self._chg("x.test", "up", 1.0, 1.01, run="2026-11-18T00:00:00Z")]
        m = SI.compute_price_stability(chg)["x.test"]
        self.assertEqual(m["impulses"], [["2026-11-20", 0.0, -25.0], ["2026-11-26", 140.0, 0.0]])
        self.assertEqual(SI.default_stability()["impulses"], [])

    def _seven_station(self, **over):
        vals = {k: 80.0 for k in S.DIM_ORDER}
        vals.update(over)
        sc = S.station_score([S.Dim(k, v, f"ev-{k}") for k, v in vals.items()], S.DEFAULT_STATION_WEIGHTS, attempts=10)
        return {"display_name": "Demo", "score": sc, "topup_price": 1.0, "parsed": 3,
                "fetched_at": datetime(2026, 11, 26, tzinfo=timezone.utc)}

    def test_score_panel_radar_percentile_and_weak_link(self):
        import re
        import xml.etree.ElementTree as ET
        st = self._seven_station(price_stability=60, reputation=100)
        others = [self._seven_station(reputation=r)["score"] for r in (20, 40)]
        S.assign_percentiles([st["score"], *others])
        html = B.score_panel(st, {"station_weights": S.DEFAULT_STATION_WEIGHTS}, {k: 60.0 for k in S.DIM_ORDER})
        svgs = re.findall(r"<svg.*?</svg>", html, re.S)
        self.assertEqual(len(svgs), 1)
        ET.fromstring(svgs[0])
        self.assertIn('class="ch radar"', html)
        self.assertIn("超过全网", html)
        self.assertIn("证据完整度 100%", html)
        self.assertIn("短板拖累", html)
        self.assertIn('<li class="wl">', html)
        self.assertIn("还没人工实测，按规则压到", html)
        self.assertNotIn("Stage 1 封顶", html)
        for k in S.DIM_ORDER:
            self.assertIn(f"ev-{k}", html)
        self.assertEqual(html.count("<li"), html.count("</li>"))
        legacy = B.score_panel(self._station(), {})  # 5-dim station still renders (radar over 5 axes)
        self.assertIn('class="ch radar"', legacy)

    def test_bento_contains_impulse_chart(self):
        st = self._station()
        stab = SI.compute_price_stability([self._chg("demo.test", "up", 1.0, 1.8, run="2026-11-25T00:00:00Z")])["demo.test"]
        now = datetime(2026, 11, 27, tzinfo=timezone.utc)
        html = _deep("demo.test", st, [], {}, {}, stab, [], now=now)
        self.assertIn('class="ch imp"', html)
        self.assertIn('class="hk"', html)
        self.assertIn("无调价事件", _deep("demo.test", st, [], {}, {}, None, [], now=now))
        self.assertEqual(html.count("<div"), html.count("</div>"))

    def _q(self, dom, model, lane, inp, eps=None, cache=None, caveats=None, group="default"):
        return P.Quote(domain=dom, model=model, canonical=model, family=P.classify_family(model), kind="token",
                       group=group, group_ratio=1.0, group_desc=None, input_usd=inp, output_usd=inp * 5, input_cny=inp,
                       output_cny=inp * 5, cache_usd=cache, cache_cny=cache, lane=lane, endpoints=eps or [],
                       caveats=caveats or [])

    def test_purity_inputs_spread_protocol_and_cache(self):
        st = {"groups": [{"name": "default", "selectable": True, "caveats": [], "welfare": False},
                         {"name": "ClaudeCodeReverse", "selectable": True, "caveats": ["自称逆向/反代"], "welfare": False},
                         {"name": "free", "selectable": True, "caveats": [], "welfare": True}]}
        qs = [self._q("d.test", "claude-sonnet-5-5", "standard", 3.0, ["anthropic"], cache=0.3),
              self._q("d.test", "claude-sonnet-5-5", "promo", 0.5, ["anthropic"], caveats=["自称逆向/反代"]),
              self._q("d.test", "gpt-6-astra", "standard", 5.0, ["openai"]),
              self._q("d.test", "gpt-6-astra", "promo", 4.0, ["openai"])]
        pin = B.purity_inputs(st, qs, {})
        self.assertEqual((pin["groups_paid"], pin["groups_caveat"]), (2, 1))
        self.assertEqual((pin["dual_lane_models"], pin["extreme_spread_models"], pin["max_spread"]), (2, 1, 6.0))
        self.assertEqual((pin["claude_quotes"], pin["claude_native"], pin["gpt_quotes"], pin["gpt_responses"]), (1, 1, 1, 0))
        self.assertEqual((pin["cache_eligible"], pin["cache_disclosed"]), (2, 1))
        d = S.score_purity_protocol(**pin)
        self.assertTrue(0 < d.score < 80)
        self.assertIn("1/2 个双线型号价差超 4×", d.evidence)

    def test_station_dims_and_flagship_strip(self):
        import re
        import xml.etree.ElementTree as ET
        now = datetime(2026, 11, 27, tzinfo=timezone.utc)
        by_model = {"claude-sonnet-5-5": [self._q(f"s{i}.test", "claude-sonnet-5-5", "standard", 1.0 + i) for i in range(8)]
                    + [self._q("s0.test", "claude-sonnet-5-5", "promo", 0.3)]}
        specs = {"claude-sonnet-5-5": {"in_usd": 2.0}}
        mk = B.flagship_market(by_model, specs, {"usd_cny_rate": 7.25})
        self.assertEqual(mk["claude-sonnet-5-5"]["n"], 8)
        self.assertEqual(mk["claude-sonnet-5-5"]["official"], 14.5)
        rows = B.station_price_rows([q for q in by_model["claude-sonnet-5-5"] if q.domain == "s0.test"], mk)
        self.assertEqual((rows[0]["std"], rows[0]["alt"]), (1.0, 0.3))
        sec = B.price_strip_section(rows)
        ET.fromstring(re.search(r"<svg.*</svg>", sec, re.S).group(0))
        self.assertIn("旗舰模型价格定位", sec)
        self.assertEqual(B.price_strip_section([]), "")
        st = {"groups": [], "topup_price": 1.0, "parsed": 1}
        dims = B.station_dims("s0.test", st, by_model["claude-sonnet-5-5"][:1], {"domain_age_days": 400, "domain_expires_at": "2026-12-10"},
                              {"attempts": 3, "successes": 3, "ms": [500.0]}, None, {}, now)
        self.assertEqual([d.key for d in dims], list(S.DIM_ORDER))
        self.assertIn("13 天后到期", dims[1].evidence)

    def test_model_dist_chart_budget(self):
        std = [self._q(f"m{i}.test", "gpt-6-astra", "standard", 2.0 + i) for i in range(12)]
        alt = [self._q("m0.test", "gpt-6-astra", "promo", 0.8)]
        html = B.model_dist_chart("gpt-6-astra", std, alt, std[3], {"in_usd": 10.0}, {"usd_cny_rate": 7.25})
        self.assertIn('class="ch mdist"', html)
        self.assertLess(len(html.encode()), 2500)
        self.assertEqual(B.model_dist_chart("x", std[:2], [], None, None, {}), "")

    def test_rank_table_plain_columns_and_one_decimal_scores(self):
        stations = {"a.test": self._seven_station(), "b.test": self._station("b.test")}
        html = B.station_rank_table(stations, {}, datetime(2026, 11, 27, tzinfo=timezone.utc))
        self.assertNotIn('<button type="button">纯净</button>', html)
        self.assertIn('<button type="button">小白评分</button>', html)
        self.assertIn('<button type="button">旗舰实付价</button>', html)
        self.assertIn('<button type="button">缓存率</button>', html)
        self.assertIn('<button type="button">热度规模</button>', html)
        self.assertIn('未上架', html)
        self.assertEqual(html.count("<tr>"), html.count("</tr>"))
        # Compact Top-10 table keeps 1-decimal score + dimension tooltip
        compact = B.station_rank_table(stations, {}, datetime(2026, 11, 27, tzinfo=timezone.utc), compact=True)
        self.assertIn("分项：", compact)
        self.assertIn(f'<b>{stations["a.test"]["score"].total:.1f}</b>', compact)

    def test_about_documents_seven_dims_weak_link_and_soft_cap(self):
        site = DummySite()
        B.build_about(site, {})
        body = site.pages["/about/"]["body"]
        for txt in ("七维", "价稳", "纯净", "短板拖累", "平滑封顶", "λ·T·((T − x) / T)^1.5", "74 − 3·e^(−(h − 71)/3)",
                    "超过全网 N% 站点", "证据完整度", "eval_scoring.py", "续费跑道"):
            self.assertIn(txt, body)

    def test_app_js_passes_node_check(self):
        import subprocess
        root = Path(__file__).resolve().parent.parent
        for rel in ("assets/app.js", "functions/api/verify.js", "functions/site/[[slug]].js"):
            r = subprocess.run(["node", "--check", str(root / rel)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(r.returncode, 0, msg=f"{rel}: {r.stderr}")

    def test_stage0_index_and_dynamic_pages_function(self):
        import subprocess
        import tempfile
        root = Path(__file__).resolve().parent.parent
        fn_path = (root / "functions" / "site" / "[[slug]].js").as_uri()
        old_dist = B.DIST
        with tempfile.TemporaryDirectory() as td:
            B.DIST = Path(td)
            try:
                site = DummySite()
                site.asset_ver = "testver"
                site.name = "API 比价雷达"
                site.base = "https://agentied.work"
                closed = {
                    "sub2.example": {
                        "display_name": "Sub2 <Demo>",
                        "http_status": 404,
                        "system": "sub2api",
                        "gateway_ok": True,
                        "gateway_url": "https://api.sub2.example",
                        "last_attempt_at": datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc),
                    },
                    "waf.example": {
                        "display_name": "waf.example",
                        "http_status": 403,
                        "system": "waf-or-closed",
                        "gateway_ok": False,
                        "gateway_url": "https://waf.example",
                        "last_attempt_at": datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc),
                    },
                }
                B.build_closed_station_pages(site, closed)
                idx_file = Path(td) / "stage0-index.json"
                self.assertTrue(idx_file.exists())
                doc = json.loads(idx_file.read_text(encoding="utf-8"))
                self.assertEqual(doc["count"], 2)
                self.assertIn("sub2.example", doc["stations"])
                self.assertEqual(doc["stations"]["sub2.example"][2], "sub2api")

                harness = (
                    f"import fs from 'node:fs';\n"
                    f"import {{ onRequestGet }} from {json.dumps(fn_path)};\n"
                    f"const raw = fs.readFileSync({json.dumps(str(idx_file))}, 'utf8');\n"
                    f"const makeCtx = (slug, nextStatus) => ({{\n"
                    f"  request: new Request('https://agentied.work/site/' + slug + '/'),\n"
                    f"  params: {{ slug: [slug] }},\n"
                    f"  next: async () => new Response(nextStatus === 200 ? 'STATIC_OK' : 'NOT_FOUND', {{ status: nextStatus }}),\n"
                    f"  env: {{ ASSETS: {{ fetch: async () => new Response(raw, {{ status: 200 }}) }} }},\n"
                    f"}});\n"
                    f"const rStatic = await onRequestGet(makeCtx('sub2.example', 200));\n"
                    f"const rSub = await onRequestGet(makeCtx('sub2.example', 404));\n"
                    f"const rMiss = await onRequestGet(makeCtx('unknown.example', 404));\n"
                    f"console.log(JSON.stringify({{\n"
                    f"  staticStatus: rStatic.status, staticBody: await rStatic.text(),\n"
                    f"  subStatus: rSub.status, subBody: await rSub.text(),\n"
                    f"  missStatus: rMiss.status\n"
                    f"}}));\n"
                )
                r = subprocess.run(["node", "--input-type=module", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
                self.assertEqual(r.returncode, 0, msg=r.stderr)
                out = json.loads(r.stdout)
                self.assertEqual(out["staticStatus"], 200)
                self.assertEqual(out["staticBody"], "STATIC_OK")
                self.assertEqual(out["subStatus"], 200)
                self.assertIn("Sub2 &lt;Demo&gt;", out["subBody"])
                self.assertNotIn("Sub2 <Demo>", out["subBody"])
                self.assertIn("Stage 0 · 仅建档", out["subBody"])
                self.assertIn("Sub2API", out["subBody"])
                self.assertIn("/verify/?station=sub2.example#kv-section", out["subBody"])
                self.assertIn("/leaderboard/", out["subBody"])
                self.assertEqual(out["missStatus"], 404)
            finally:
                B.DIST = old_dist

    def test_model_groups_json_escapes_html_tags(self):
        q = self._q("html.test", "claude-opus-4-6", "standard", 1.0)
        q.all_groups = [
            {"group": "g1", "ratio": 1, "in_cny": 1.0, "out_cny": 2.0, "caveats": [],
             "desc": "<p>按次收费<em>详情</em></p><table><tr><td>x"},
            {"group": "g2", "ratio": 2, "in_cny": 2.0, "out_cny": 4.0, "caveats": [], "desc": "普通分组"},
        ]
        html = B._model_groups_json([q])
        self.assertNotIn("<table", html)
        self.assertNotIn("<p>", html)
        self.assertIn("按次收费 详情", html)
        ld = B.jsonld({"name": "<table>evil"})
        self.assertNotIn("<table>", ld)
        self.assertIn("\\u003ctable>", ld)

    def test_generic_software_names_fallback_to_domain(self):
        import adapters as AD
        for bad in ("Sub2API", "sub2api", "New API", "New-API", "One API", "Done Hub", "VoAPI", "Rix API", "API"):
            self.assertEqual(B.display_name(bad, "doufuapi.com"), "doufuapi.com", msg=bad)
        self.assertEqual(B.display_name("红薯叶", "hongshuye.com"), "红薯叶")
        res = AD.sub2api({
            "data": {
                "groups": [{"name": "default", "rate_multiplier": 1, "models": [
                    {"name": "gpt-6-astra", "pricing": {"billing_mode": "token", "input_price": 0.000001, "output_price": 0.000002}}
                ]}]
            }
        })
        self.assertIsNotNone(res)
        self.assertNotIn("system_name", res[1] or {})

    def test_stations_page_tabs_total_count_and_zero_jargon(self):
        import re
        import verify_dist as VD
        site = DummySite()
        st = self._seven_station()
        closed = {
            "302.ai": {"domain": "302.ai", "display_name": "302.ai", "http_status": 401, "gateway_ok": True,
                       "system": "api-gateway", "gateway_url": "https://api.302.ai",
                       "last_attempt_at": datetime(2026, 11, 29, tzinfo=timezone.utc)},
        }
        B.build_indexes(site, {}, {"a.test": st}, {"a.test": []}, closed, {}, 2)
        body = site.pages["/stations/"]["body"]
        self.assertIn("共收录 2 家活跃中转站", body)
        self.assertIn('id="st-tab-priced"', body)
        self.assertIn('id="st-tab-stage0"', body)
        self.assertIn('id="s0-app"', body)
        self.assertEqual(VD.jargon_hits(body), [])
        for tag in VD.TAGS:
            o = len(re.findall(rf"<{tag}[\s>]", body))
            c = body.count(f"</{tag}>")
            self.assertEqual(o, c, msg=f"unbalanced <{tag}>: {o} vs {c}")

    def test_perf_progressive_table_and_asset_minification(self):
        import re
        import subprocess
        import tempfile
        import verify_dist as VD
        rows = [f'<tr><td>row-{i}</td><td><table></table></td></tr>' for i in range(180)]
        html = B._progressive_table('<table id="t1"><tbody>', rows, '</tbody></table>', table_id="t1", initial=120, unit="行")
        self.assertEqual(len(re.findall(r"<tr[\s>]", html)), 120)
        self.assertIn('class="tbl-tail" data-for="t1"', html)
        self.assertIn("\\u003ctr>", html)
        for tag in VD.TAGS:
            self.assertEqual(len(re.findall(rf"<{tag}[\s>]", html)), html.count(f"</{tag}>"), msg=tag)

        root = Path(__file__).resolve().parent.parent
        raw_css = (root / "assets" / "style.css").read_text(encoding="utf-8")
        min_css = B.minify_css(raw_css)
        self.assertLess(len(min_css), len(raw_css))
        self.assertIn("/assets/fonts/inter-latin-var.woff2", min_css)

        raw_js = (root / "assets" / "app.js").read_text(encoding="utf-8")
        min_js = B.minify_js(raw_js)
        self.assertLess(len(min_js), len(raw_js))
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "app.min.js"
            p.write_text(min_js, encoding="utf-8")
            r = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_app_js_sort_first_desc_and_unknown_last(self):
        import re, subprocess
        root = Path(__file__).resolve().parent.parent
        src = (root / "assets" / "app.js").read_text(encoding="utf-8")
        self.assertIn('th.dataset.first !== "desc"', src)
        fn = re.search(r"g\.sort\(function \(a, b\) \{.*?\n    \}\);", src, re.S).group(0)
        harness = (
            "var num=true,col=0,g=[];function cell(v){return [{children:[{dataset:{v:v},textContent:v}]}]}\n"
            "function run(vals,asc){g=vals.map(cell);" + fn + "return g.map(function(x){return x[0].children[0].dataset.v});}\n"
            "console.log(JSON.stringify([run(['na','400','9e9','1200','na','30'],false),run(['na','400','1200','30'],true)]));"
        )
        r = subprocess.run(["node", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        desc, asc = json.loads(r.stdout)
        self.assertEqual(desc[:3], ["1200", "400", "30"])
        self.assertEqual(sorted(desc[3:]), ["9e9", "na", "na"])
        self.assertEqual(asc, ["30", "400", "1200", "na"])

    def test_app_js_model_search_aliases_and_versions(self):
        import re, subprocess
        root = Path(__file__).resolve().parent.parent
        src = (root / "assets" / "app.js").read_text(encoding="utf-8")
        m = re.search(r"(var MODEL_ALIASES = .*?function score\(item, pq\) \{.*?\n  \})", src, re.S)
        self.assertIsNotNone(m)
        ex_m = re.search(r"(function extractRowModel\(trHtml\) \{.*?\n  \})", src, re.S)
        self.assertIsNotNone(ex_m)
        sample_idx = [
            {"m": "deepseek-v3.2", "s": "deepseek-v3.2", "n": 382, "v": ["DeepSeek-V3.2"]},
            {"m": "deepseek-v3-2", "s": "deepseek-v3-2", "n": 6, "v": []},
            {"m": "deepseek-v3-250324", "s": "deepseek-v3-250324", "n": 44, "v": []},
            {"m": "deepseek-v4.1-flash", "s": "deepseek-v4.1-flash", "n": 2802, "v": []},
            {"m": "deepseek-r1", "s": "deepseek-r1", "n": 192, "v": []},
            {"m": "suno_uploads", "s": "suno_uploads", "n": 486, "v": []},
            {"m": "gpt-4o", "s": "gpt-4o", "n": 686, "v": []},
            {"m": "gpt-4o-mini", "s": "gpt-4o-mini", "n": 656, "v": []},
            {"m": "claude-sonnet-4-5-20250929", "s": "claude-sonnet-4-5-20250929", "n": 1626, "v": []},
            {"m": "claude-sonnet-4.5", "s": "claude-sonnet-4.5", "n": 203, "v": []},
            {"m": "claude-opus-5-5", "s": "claude-opus-5-5", "n": 3566, "v": []},
            {"m": "glm-5.3", "s": "glm-5.3", "n": 2474, "v": []},
            {"m": "nano-banana", "s": "nano-banana", "n": 131, "v": []},
            {"m": "claude-fable-5-2", "s": "claude-fable-5-2", "n": 2531, "v": []},
        ]
        harness = (
            m.group(1) + "\n" + ex_m.group(1) + "\n"
            f"const idx = {json.dumps(sample_idx)};\n"
            "function hits(q){ const pq = prepareModelQuery(q); return idx.map(it=>[score(it,pq),it.m]).filter(x=>x[0]>=0).sort((a,b)=>b[0]-a[0]).map(x=>x[1]); }\n"
            "const out = {\n"
            "  ds_v32: hits('ds v3.2'), ds32: hits('ds3.2'), dsv32: hits('dsv3.2'), ds_32: hits('ds 3.2'),\n"
            "  ds_only: hits('ds'), ds_r1: hits('ds r1'), deepseek_sp: hits('deepseek v3.2'),\n"
            "  gpt4o: hits('gpt4o'), sonnet45: hits('sonnet45'), sonnet_sp: hits('sonnet 4.5'),\n"
            "  claude55: hits('claude 5.5'), zhipu: hits('智谱'), nb: hits('nanobanana'), fable: hits('fable 5.2'),\n"
            "  row_model: extractRowModel('<tr><td class=\"mn\" data-v=\"deepseek-v3.2\"><a href=\"/model/deepseek-v3.2/\"><code>deepseek-v3.2</code></a></td></tr>')\n"
            "};\n"
            "console.log(JSON.stringify(out));\n"
        )
        r = subprocess.run(["node", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        res = json.loads(r.stdout)
        for k in ("ds_v32", "ds32", "dsv32", "ds_32", "deepseek_sp"):
            self.assertGreater(len(res[k]), 0, msg=k)
            self.assertEqual(res[k][0], "deepseek-v3.2", msg=f"{k}: {res[k]}")
            self.assertIn("deepseek-v3-2", res[k], msg=k)
            self.assertNotIn("deepseek-v3-250324", res[k], msg=k)
        self.assertEqual(res["ds_only"][0], "deepseek-v4.1-flash")
        self.assertNotIn("suno_uploads", res["ds_only"])
        self.assertEqual(res["ds_r1"][0], "deepseek-r1")
        self.assertEqual(res["gpt4o"][0], "gpt-4o")
        self.assertIn("claude-sonnet-4.5", res["sonnet45"])
        self.assertIn("claude-sonnet-4-5-20250929", res["sonnet_sp"])
        self.assertEqual(res["claude55"][0], "claude-opus-5-5")
        self.assertEqual(res["zhipu"][0], "glm-5.3")
        self.assertEqual(res["nb"][0], "nano-banana")
        self.assertEqual(res["fable"][0], "claude-fable-5-2")
        self.assertEqual(res["row_model"], "deepseek-v3.2")

    def test_verify_page_disc_filter_aliases(self):
        import re, subprocess
        from tools import verify_page as VP
        root = Path(__file__).resolve().parent.parent
        html = VP.render_verify({"base_url": "https://agentied.work"}) if hasattr(VP, "render_verify") else None
        src = (root / "tools" / "verify_page.py").read_text(encoding="utf-8")
        m = re.search(r"(  var V_ALIASES = .*?function matchDiscModel\(id, raw\)\{.*?\n  \})", src, re.S)
        self.assertIsNotNone(m)
        harness = (
            m.group(1) + "\n"
            "console.log(JSON.stringify(["
            "matchDiscModel('deepseek-v3.2','ds v3.2'),"
            "matchDiscModel('deepseek-v3.2','dsv3.2'),"
            "matchDiscModel('gpt-4o','gpt4o'),"
            "matchDiscModel('suno_uploads','ds')"
            "]));"
        )
        r = subprocess.run(["node", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(r.returncode, 0, msg=r.stderr)
        self.assertEqual(json.loads(r.stdout), [True, True, True, False])

    def test_verify_page_radar_ticket_and_no_legacy_receipt(self):
        import re
        import shutil
        import subprocess
        site = DummySite()
        VP.build_verify(site)
        body = site.pages["/verify/"]["body"]
        for needle in (
            "params.get('ticket')",
            "radar_ticket: radarTicket || undefined",
            "✓ 已携带公益黑卡验真凭证 · 任选本站模型探针通过后自动异步解锁（无需复制回执）",
            "✓ 已异步解锁公益黑卡 L2 + 海外体验金",
            '<a class="btn sm primary" href="https://free.agentied.top/">返回黑卡控制台 ↗</a>',
            "验真通过，自动回传暂超时（HTTP ",
            "https://free.agentied.top",
        ):
            self.assertIn(needle, body)
        for legacy in ("v-copy-receipt", "showWelfareReceipt", "welfare_receipt", "receipt_uid", "welfareUid", "params.get('uid')"):
            self.assertNotIn(legacy, body)
        scripts = re.findall(r"<script>(.*?)</script>", body, re.S)
        self.assertTrue(scripts)
        node = shutil.which("node")
        if node:
            with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
                tf.write("\n".join(scripts))
                js_path = Path(tf.name)
            try:
                r = subprocess.run([node, "--check", str(js_path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
                self.assertEqual(r.returncode, 0, msg=r.stderr)
            finally:
                js_path.unlink(missing_ok=True)

            # Behavioral check in Node for ?ticket= pre-fill, #kv-section switch, and webhook banner updates
            src = (Path(__file__).resolve().parent.parent / "tools" / "verify_page.py").read_text(encoding="utf-8")
            m = re.search(r"(  var radarTicket = \(params\.get\('ticket'\).*?wbPick\('wb-tab-deep'\);\n  \})", src, re.S)
            self.assertIsNotNone(m)
            fn_snippet = m.group(1)
            harness = f"""
import assert from 'node:assert/strict';
function esc(s){{ return String(s==null?'':s).replace(/[&<>"]/g,c=>({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}}[c])); }}
function runCase(search, hash, initUrl='') {{
  const params = new URLSearchParams(search);
  const location = {{ hash }};
  const urlIn = {{ value: initUrl }};
  let synced = 0;
  function syncUi(){{ synced++; }}
  const picked = [];
  function wbPick(id){{ picked.push(id); }}
  const banner = {{ hidden: true, textContent: '', innerHTML: '' }};
  const document = {{ getElementById: (id) => id === 'v-receipt-banner' ? banner : null }};
{fn_snippet}
  return {{ radarTicket, url: urlIn.value, synced, picked, banner, showWelfareWebhook }};
}}

const c1 = runCase('?ticket=tkt_valid_12345678', '');
assert.equal(c1.radarTicket, 'tkt_valid_12345678');
assert.equal(c1.url, 'https://free.agentied.top');
assert.equal(c1.synced, 1);
assert.deepEqual(c1.picked, ['wb-tab-kv']);
assert.equal(c1.banner.hidden, false);
assert.ok(c1.banner.textContent.includes('已携带公益黑卡验真凭证'));

c1.showWelfareWebhook({{ sent: true, delivered: false, http_status: 502 }});
assert.ok(c1.banner.innerHTML.includes('HTTP 502'));
c1.showWelfareWebhook({{ sent: true, delivered: true, already_unlocked: false, http_status: 200 }});
assert.ok(c1.banner.innerHTML.includes('已异步解锁公益黑卡 L2 + 海外体验金'));
assert.ok(c1.banner.innerHTML.includes('https://free.agentied.top/'));
// Subsequent transient failure must not clobber already-unlocked state
c1.showWelfareWebhook({{ sent: true, delivered: false, http_status: 504 }});
assert.ok(c1.banner.innerHTML.includes('已异步解锁公益黑卡 L2 + 海外体验金'));

const cDeep = runCase('?ticket=tkt_valid_12345678', '#deep-section');
assert.deepEqual(cDeep.picked, ['wb-tab-deep']);

const cLegacy = runCase('?uid=12345', '');
assert.equal(cLegacy.radarTicket, '');
assert.equal(cLegacy.url, '');
assert.equal(cLegacy.banner.hidden, true);
assert.deepEqual(cLegacy.picked, []);

const cBad = runCase('?ticket=bad/x', '');
assert.equal(cBad.radarTicket, '');
assert.equal(cBad.url, '');
console.log('VP_RADAR_OK');
"""
            r2 = subprocess.run([node, "--input-type=module", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(r2.returncode, 0, msg=f"stderr:\n{r2.stderr}\nstdout:\n{r2.stdout}")
            self.assertIn("VP_RADAR_OK", r2.stdout)

    def test_verify_js_radar_webhook_hmac_host_and_fail_fast(self):
        import shutil
        import subprocess
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        root = Path(__file__).resolve().parent.parent
        verify_js = root / "functions" / "api" / "verify.js"
        r_chk = subprocess.run([node, "--check", str(verify_js)], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(r_chk.returncode, 0, msg=r_chk.stderr)

        verify_uri = verify_js.as_uri()
        script = f"""
import assert from 'node:assert/strict';
import {{ createHmac }} from 'node:crypto';
import {{ dispatchWelfareRadarWebhook, onRequestPost, buildChallenge }} from {json.dumps(verify_uri)};

const SECRET = 'whsec_test_radar_secret_987654321';
const API_KEY = 'sk-test-verify-key-abcdef123456';
const HOOK_URL = 'https://webhook.unit.test/radar-verified';
const calls = [];
let hookMode = 'ok';
let probeMode = 'ok';

globalThis.fetch = async (url, opts) => {{
  const u = String(url);
  if (u === HOOK_URL || u === 'https://free.agentied.top/api/welfare/webhooks/radar-verified') {{
    calls.push({{ url: u, opts }});
    if (hookMode === 'throw') throw new Error('ETIMEDOUT');
    if (hookMode === '502') return new Response('bad gateway', {{ status: 502 }});
    if (hookMode === '302') return new Response(null, {{ status: 302, headers: {{ location: 'https://evil.test' }} }});
    if (hookMode === 'fail_json') return new Response(JSON.stringify({{ success: false }}), {{ status: 200 }});
    if (hookMode === 'claimed') return new Response(JSON.stringify({{ success: true, data: {{ already_claimed: true }} }}), {{ status: 200 }});
    return new Response(JSON.stringify({{ success: true }}), {{ status: 200 }});
  }}
  if (u.endsWith('/v1/messages')) {{
    if (probeMode === '401') return new Response(JSON.stringify({{ error: 'unauthorized' }}), {{ status: 401 }});
    const ans = String(buildChallenge('fingerprint', 42).answer);
    return new Response(JSON.stringify({{
      id: 'msg_01AbCdEfGh123',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{{ type: 'text', text: ans }}],
      usage: {{ input_tokens: 18, output_tokens: 4 }},
    }}), {{ status: 200, headers: {{ 'Content-Type': 'application/json' }} }});
  }}
  return new Response('unexpected: ' + u, {{ status: 404 }});
}};

// 1. Direct dispatchWelfareRadarWebhook HMAC-SHA256 & payload verification
const ctxOk = {{ env: {{ RADAR_WEBHOOK_SECRET: SECRET, FREE_RADAR_WEBHOOK_URL: HOOK_URL }} }};
const resOk = await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://free.agentied.top', {{
  model: 'claude-sonnet-5-5', protocol: 'anthropic', action: 'quick_probe', passed: true,
}});
assert.deepEqual(resOk, {{ sent: true, delivered: true, already_unlocked: false, http_status: 200 }});
assert.equal(calls.length, 1);
const c0 = calls[0];
assert.equal(c0.url, HOOK_URL);
assert.equal(c0.opts.method, 'POST');
assert.equal(c0.opts.redirect, 'manual');
assert.equal(c0.opts.headers['Content-Type'], 'application/json; charset=utf-8');
const bodyObj = JSON.parse(c0.opts.body);
assert.equal(bodyObj.ticket, 'tkt_valid_12345678');
assert.equal(bodyObj.base_url, 'https://free.agentied.top');
assert.equal(bodyObj.model, 'claude-sonnet-5-5');
assert.equal(bodyObj.protocol, 'anthropic');
assert.equal(bodyObj.action, 'quick_probe');
assert.equal(bodyObj.passed, true);
assert.equal(typeof bodyObj.ts, 'number');
assert.ok(bodyObj.event_id.startsWith('radar_' + bodyObj.ts + '_'));
assert.equal(c0.opts.headers['X-Welfare-Timestamp'], String(bodyObj.ts));
const expectedSig = 'sha256=' + createHmac('sha256', SECRET).update(c0.opts.body, 'utf8').digest('hex');
assert.equal(c0.opts.headers['X-Welfare-Signature'], expectedSig);
assert.ok(!JSON.stringify(resOk).includes(SECRET));

// 2. Host gating & fallback secret & claimed/error handling
const ctxFallback = {{ env: {{ RADAR_RECEIPT_SECRET: SECRET, FREE_RADAR_WEBHOOK_URL: HOOK_URL }} }};
hookMode = 'claimed';
const resClaimed = await dispatchWelfareRadarWebhook(ctxFallback, 'tkt_valid_12345678', 'https://fast.agentied.top', {{
  model: 'claude-sonnet-5-5', protocol: 'anthropic', action: 'verify', passed: true,
}});
assert.deepEqual(resClaimed, {{ sent: true, delivered: true, already_unlocked: true, http_status: 200 }});

hookMode = 'ok';
const resApex = await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://agentied.top', {{
  model: 'claude-sonnet-5-5', protocol: 'anthropic', action: 'verify', passed: true,
}});
assert.equal(resApex, null);

hookMode = 'fail_json';
const resFailJson = await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://free.agentied.top', {{ passed: true }});
assert.deepEqual(resFailJson, {{ sent: true, delivered: false, already_unlocked: false, http_status: 200 }});

hookMode = '302';
const res302 = await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://free.agentied.top', {{ passed: true }});
assert.deepEqual(res302, {{ sent: true, delivered: false, already_unlocked: false, http_status: 302 }});

hookMode = 'throw';
const resThrow = await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://free.agentied.top', {{ passed: true }});
assert.deepEqual(resThrow, {{ sent: true, delivered: false, already_unlocked: false, http_status: 0 }});

hookMode = 'ok';
const callsBeforeBlocked = calls.length;
assert.equal(await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://evil.example.com', {{ passed: true }}), null);
assert.equal(await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://free.agentied.top.evil.com', {{ passed: true }}), null);
assert.equal(await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'http://free.agentied.top', {{ passed: true }}), null);
assert.equal(await dispatchWelfareRadarWebhook(ctxOk, 'tkt_valid_12345678', 'https://free.agentied.top', {{ passed: false }}), null);
assert.equal(await dispatchWelfareRadarWebhook(ctxOk, 'short', 'https://free.agentied.top', {{ passed: true }}), null);
assert.equal(await dispatchWelfareRadarWebhook(ctxOk, 123456789, 'https://free.agentied.top', {{ passed: true }}), null);
assert.equal(await dispatchWelfareRadarWebhook({{ env: {{}} }}, 'tkt_valid_12345678', 'https://free.agentied.top', {{ passed: true }}), null);
assert.equal(calls.length, callsBeforeBlocked);

// 3. onRequestPost end-to-end gating (quick_probe, legacy receipt_uid IDOR guard, non-whitelisted host, verify fail-fast, verify pass)
const post = (body) => onRequestPost({{
  request: new Request('https://agentied.work/api/verify', {{ method: 'POST', body: JSON.stringify(body) }}),
  env: {{ RADAR_WEBHOOK_SECRET: SECRET, FREE_RADAR_WEBHOOK_URL: HOOK_URL }},
}}).then((r) => r.json());

// Legacy receipt_uid alone must NEVER trigger webhook or mint receipt
const cBefore = calls.length;
const pLegacy = await post({{ action: 'quick_probe', base_url: 'https://free.agentied.top', api_key: API_KEY, model: 'claude-sonnet-5-5', seed: 42, receipt_uid: '12345' }});
assert.equal(pLegacy.ok, true);
assert.equal(pLegacy.welfare_receipt, undefined);
assert.equal(pLegacy.welfare_webhook, undefined);
assert.equal(calls.length, cBefore);

// Non-whitelisted host must NOT trigger webhook
const pHost = await post({{ action: 'quick_probe', base_url: 'https://other.relay.test', api_key: API_KEY, model: 'claude-sonnet-5-5', seed: 42, radar_ticket: 'tkt_valid_12345678' }});
assert.equal(pHost.ok, true);
assert.equal(pHost.welfare_webhook, undefined);
assert.equal(calls.length, cBefore);

// Passing quick_probe on free.agentied.top with radar_ticket triggers webhook
const pQp = await post({{ action: 'quick_probe', base_url: 'https://free.agentied.top', api_key: API_KEY, model: 'claude-sonnet-5-5', seed: 42, radar_ticket: 'tkt_valid_12345678' }});
assert.equal(pQp.ok, true);
assert.deepEqual(pQp.welfare_webhook, {{ sent: true, delivered: true, already_unlocked: false, http_status: 200 }});
assert.equal(calls.length, cBefore + 1);

// Fail-fast verify on 401 must NOT trigger webhook
probeMode = '401';
const cBeforeFf = calls.length;
const pFf = await post({{ action: 'verify', base_url: 'https://free.agentied.top', api_key: API_KEY, model: 'claude-sonnet-5-5', checks: ['fingerprint', 'thinking'], seed: 42, radar_ticket: 'tkt_valid_12345678' }});
assert.ok(pFf.fail_fast);
assert.equal(pFf.passed, 0);
assert.equal(pFf.welfare_webhook, undefined);
assert.equal(calls.length, cBeforeFf);

// Passing verify triggers webhook
probeMode = 'ok';
const pVer = await post({{ action: 'verify', base_url: 'https://free.agentied.top', api_key: API_KEY, model: 'claude-sonnet-5-5', checks: ['fingerprint'], seed: 42, radar_ticket: 'tkt_valid_12345678' }});
assert.equal(pVer.fail_fast, null);
assert.equal(pVer.passed, 1);
assert.deepEqual(pVer.welfare_webhook, {{ sent: true, delivered: true, already_unlocked: false, http_status: 200 }});
assert.equal(calls.length, cBeforeFf + 1);

console.log('VERIFY_WEBHOOK_OK');
"""
        r = subprocess.run([node, "--input-type=module", "-e", script], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(r.returncode, 0, msg=f"stderr:\n{r.stderr}\nstdout:\n{r.stdout}")
        self.assertIn("VERIFY_WEBHOOK_OK", r.stdout)


if __name__ == "__main__":
    unittest.main()

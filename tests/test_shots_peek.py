"""Tests for no-login station peek (capture_shots guards, shots_panel, build/Stage0 wiring, refresh announcements, Lightbox)."""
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

import build as B  # noqa: E402
import pricing as P  # noqa: E402
import refresh as RF  # noqa: E402
import scoring as S  # noqa: E402
import shots_panel as SHP  # noqa: E402
import timeseries as TS  # noqa: E402
import verify_dist as VD  # noqa: E402

NOW = datetime(2026, 12, 2, 6, 30, tzinfo=timezone.utc)
VALID_WEBP = b"RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"


def _sample_manifest(dom: str = "logitstoken.com") -> dict:
    return {
        "schema_version": 1,
        "updated_at": "2026-12-02T06:30:00+00:00",
        "stations": {
            dom: {
                "captured_at": "2026-12-02T06:28:11+00:00",
                "shots": [
                    {
                        "kind": "pricing",
                        "label": "模型广场实拍",
                        "file": f"{dom}/pricing.webp",
                        "width": 1280,
                        "height": 800,
                        "bytes": 54210,
                        "auth_mode": "public",
                        "source_url": f"https://{dom}/pricing",
                        "captured_at": "2026-12-02T06:28:11+00:00",
                        "note": "公开定价 / 模型广场页面实拍（免登录预览）",
                    }
                ],
                "announcements": [
                    {"date": "2026-12-02", "title": "新上架 Gemini Ultra", "excerpt": "支持 OpenAI Responses 与高速线路", "type": "warning"},
                ],
                "notice_excerpt": "按量扣费，联系 ops@example.com，切勿泄露 sk-secret1234567890abcd",
            }
        },
    }


def _mk_station(dom: str, *, with_group_desc: bool = True, anns=None):
    pr = {
        "data": [{
            "model_name": "claude-sonnet-5-5",
            "quota_type": 0,
            "model_ratio": 1.5,
            "completion_ratio": 5,
            "cache_ratio": 0.1,
            "enable_groups": ["default", "gemini-ultra"],
            "supported_endpoint_types": ["anthropic", "openai"],
        }],
        "group_ratio": {"default": 1.0, "gemini-ultra": 0.8},
        "usable_group": {
            "default": "常规按量，禁止蒸馏" if with_group_desc else "",
            "gemini-ultra": "Gemini Ultra 专属高速线" if with_group_desc else "",
        },
    }
    status = {"system_name": dom, "price": 1.0, "email_verification": False}
    if anns:
        status["announcements"] = anns
    qs, meta = P.normalize_station(dom, pr, status)
    dims = [S.Dim(k, 75.0, "ok") for k in S.DIM_ORDER]
    sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=15)
    S.assign_percentiles([sc])
    st = dict(meta, display_name=dom, score=sc, fetched_at=NOW, consecutive_failures=0, parsed=len(qs), aliases=[])
    return st, qs


class CaptureShotsSanitizationTests(unittest.TestCase):
    def setUp(self):
        try:
            import capture_shots as CS
            self.CS = CS
        except ImportError as exc:
            self.skipTest(f"capture_shots optional deps unavailable: {exc}")

    def test_sanitize_text_strips_html_secrets_emails_and_urls(self):
        raw = '<script>alert(1)</script><b>公告</b> [点击](https://evil.test/x) sk-AbCdEf1234567890 admin@relay.io https://foo.bar/a?t=1 eyJhbGciOiJIUzI1NiJ9.abcdefghijkl'
        clean = self.CS.sanitize_text(raw, 200)
        self.assertNotIn("<script>", clean)
        self.assertNotIn("sk-AbCdEf", clean)
        self.assertNotIn("admin@relay.io", clean)
        self.assertNotIn("https://", clean)
        self.assertNotIn("eyJhbGci", clean)
        self.assertIn("公告", clean)
        self.assertIn("[已脱敏]", clean)

    def test_extract_announcements_sorts_limits_and_redacts(self):
        st_data = {
            "announcements": [
                {"publishDate": "2026-11-01T00:00:00Z", "title": "旧公告", "content": "内容1", "type": "info"},
                {"publishDate": "2026-12-02", "title": "最新", "content": "联系 a@b.co 密钥 sk-1234567890abcdef", "type": "warning"},
                {"publishDate": "2026-11-20", "title": "中间", "content": "<p>上新</p>", "type": "success"},
                {"publishDate": "2026-11-15", "title": "第四条应截断", "content": "会被裁掉", "type": "unknown"},
            ]
        }
        out = self.CS.extract_announcements(st_data, limit=3)
        self.assertEqual([x["date"] for x in out], ["2026-12-02", "2026-11-20", "2026-11-15"])
        self.assertEqual(out[0]["type"], "warning")
        self.assertEqual(out[2]["type"], "info")
        self.assertNotIn("a@b.co", out[0]["excerpt"])
        self.assertNotIn("sk-1234567890", out[0]["excerpt"])

    def test_challenge_and_login_wall_detection(self):
        self.assertEqual(self.CS._is_challenge_or_blank("Just a moment...", "Checking your browser cf-turnstile " * 5, "pricing"), "challenge_or_error")
        self.assertEqual(self.CS._is_challenge_or_blank("安全检查", "请稍候，正在验证您是否是真人" * 6, "pricing"), "challenge_or_error")
        self.assertEqual(self.CS._is_challenge_or_blank("空白", "hi", "pricing"), "too_short")
        self.assertEqual(self.CS._is_challenge_or_blank("登录", "用户登录 请输入账号和密码 验证码 注册新账号 " * 4, "pricing"), "login_wall")
        self.assertEqual(self.CS._is_challenge_or_blank("首页", "欢迎来到我们的官方网站，提供高速云计算与企业服务方案" * 4, "pricing"), "no_pricing_content")
        self.assertIsNone(self.CS._is_challenge_or_blank("模型广场", "模型列表 claude-sonnet-5-5 输入价格 输出价格 按量计费 倍率 1M token " * 4, "pricing"))


class ShotsPanelUnitTests(unittest.TestCase):
    def test_load_manifest_and_base_url(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            self.assertEqual(SHP.load_manifest(d)["stations"], {})
            (d / "shots").mkdir()
            (d / "shots" / "manifest.json").write_text("{bad json", encoding="utf-8")
            self.assertEqual(SHP.load_manifest(d)["stations"], {})
            (d / "shots" / "manifest.json").write_text(json.dumps(_sample_manifest()), encoding="utf-8")
            self.assertIn("logitstoken.com", SHP.load_manifest(d)["stations"])
        self.assertEqual(SHP.shots_base_url({}), "/shots")
        self.assertEqual(SHP.shots_base_url({"shots_base_url": "/shots/"}), "/shots")
        self.assertEqual(SHP.shots_base_url({"shots_base_url": "https://shots.agentied.work/"}), "https://shots.agentied.work")

    def test_copy_shots_to_dist_local_prunes_stale_blocks_traversal_and_noop_on_r2(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            dist_dir = root / "dist"
            (data_dir / "shots" / "logitstoken.com").mkdir(parents=True)
            (data_dir / "shots" / "logitstoken.com" / "pricing.webp").write_bytes(VALID_WEBP)
            (data_dir / "shots" / "unused.com").mkdir(parents=True)
            (data_dir / "shots" / "unused.com" / "pricing.webp").write_bytes(VALID_WEBP)
            (data_dir / "secret.webp").write_bytes(VALID_WEBP)
            # Pre-seed stale file in dist/shots
            (dist_dir / "shots" / "stale.com").mkdir(parents=True)
            (dist_dir / "shots" / "stale.com" / "old.webp").write_bytes(VALID_WEBP)

            man = _sample_manifest("logitstoken.com")
            man["stations"]["evil.com"] = {"shots": [{"file": "../secret.webp"}]}

            # External R2 URL -> strict no-op
            self.assertEqual(SHP.copy_shots_to_dist(man, data_dir, dist_dir, "https://shots.agentied.work"), 0)
            self.assertTrue((dist_dir / "shots" / "stale.com" / "old.webp").exists())

            # Local `/shots` -> copies referenced only, blocks traversal, prunes stale
            n = SHP.copy_shots_to_dist(man, data_dir, dist_dir, "/shots")
            self.assertEqual(n, 1)
            self.assertTrue((dist_dir / "shots" / "logitstoken.com" / "pricing.webp").is_file())
            self.assertFalse((dist_dir / "shots" / "unused.com" / "pricing.webp").exists())
            self.assertFalse((dist_dir / "shots" / "stale.com").exists())
            self.assertFalse((dist_dir / "shots" / "secret.webp").exists())
            self.assertEqual(VD.check_shots(dist_dir), [])

            # Corrupt webp / non-webp check in verify_dist
            (dist_dir / "shots" / "logitstoken.com" / "bad.webp").write_bytes(b"NOT_A_WEBP")
            (dist_dir / "shots" / "logitstoken.com" / "leak.txt").write_text("x", encoding="utf-8")
            errs = VD.check_shots(dist_dir)
            self.assertEqual(len(errs), 2)

    def test_render_station_peek_secret_free_jargon_free_and_r2_prefix(self):
        st, _ = _mk_station("logitstoken.com", with_group_desc=True)
        man = _sample_manifest("logitstoken.com")
        ent = man["stations"]["logitstoken.com"]
        ent["shots"][0]["source_url"] = "javascript:alert(1)"  # must be stripped!
        html = SHP.render_station_peek("logitstoken.com", st, st["groups"], ent, base_url="https://shots.agentied.work")
        self.assertIn('id="peek-panel"', html)
        self.assertIn('loading="lazy"', html)
        self.assertIn('decoding="async"', html)
        self.assertIn('src="https://shots.agentied.work/logitstoken.com/pricing.webp"', html)
        self.assertIn("data-shot-zoom", html)
        self.assertIn('data-src="https://shots.agentied.work/logitstoken.com/pricing.webp"', html)
        self.assertIn("实拍于 2026-12-02 14:28", html)  # UTC 06:28 -> CST 14:28
        self.assertIn("仅作拍摄当时页面留证", html)
        self.assertIn("新上架 Gemini Ultra", html)
        self.assertIn("禁止蒸馏", html)
        self.assertIn('href="#sec-raw"', html)
        # Safety checks: no secrets, no emails, no javascript: URL, no <h2>, zero jargon
        for bad in ("sk-secret", "ops@example.com", "javascript:", "<h2", "OpenAI Responses"):
            self.assertNotIn(bad, html)
        self.assertEqual(VD.jargon_hits(html), [])

    def test_render_peek_trigger_and_collapsed_drawer_variants(self):
        st, _ = _mk_station("logitstoken.com", with_group_desc=True)
        man = _sample_manifest("logitstoken.com")
        ent = man["stations"]["logitstoken.com"]

        # Quiet hairline trigger in .st-meta: emitted ONLY when WebP shot exists
        trig = SHP.render_peek_trigger("logitstoken.com", ent, base_url="https://shots.agentied.work")
        self.assertIn('class="peek-btn"', trig)
        self.assertIn("data-shot-zoom", trig)
        self.assertIn('data-src="https://shots.agentied.work/logitstoken.com/pricing.webp"', trig)
        self.assertIn(">站内实拍</button>", trig)
        self.assertEqual(SHP.render_peek_trigger("logitstoken.com", None), "")
        self.assertEqual(SHP.render_peek_trigger("logitstoken.com", {"shots": []}), "")

        # Collapsed drawer (never open by default) across all 3 summary cases
        d_both = SHP.render_peek_drawer("logitstoken.com", st, st["groups"], ent)
        self.assertTrue(d_both.startswith('<details class="groups peek-fold"><summary>'))
        self.assertNotIn("<details open", d_both)
        self.assertIn("站内实拍快照与近期公告（点击展开 · 实拍于 2026-12-02）", d_both)

        ent_shot_only = {"captured_at": ent["captured_at"], "shots": ent["shots"], "announcements": [], "notice_excerpt": ""}
        d_shot = SHP.render_peek_drawer("logitstoken.com", st, st["groups"], ent_shot_only)
        self.assertIn("站内实拍快照（点击展开 · 实拍于 2026-12-02）", d_shot)

        d_meta = SHP.render_peek_drawer("logitstoken.com", st, st["groups"], None)
        self.assertIn("站内近期公告与分组说明（点击展开）", d_meta)

    def test_render_station_peek_empty_when_no_signals(self):
        st, _ = _mk_station("plain.test", with_group_desc=False)
        self.assertEqual(SHP.render_station_peek("plain.test", st, st["groups"], None), "")
        self.assertEqual(SHP.render_peek_drawer("plain.test", st, st["groups"], None), "")


class RefreshAndPricingAnnouncementsTests(unittest.TestCase):
    def test_slim_status_persists_sanitized_announcements_and_pricing_propagates(self):
        raw_status = {
            "system_name": "DemoRelay",
            "price": 1.0,
            "announcements": [
                {"publishDate": "2026-11-10", "title": "早期", "content": "普通说明", "type": "info"},
                {"publishDate": "2026-12-02T01:00:00Z", "title": "<b>紧急维护</b>", "content": "联系 hi@demo.cc 勿泄 sk-abcdef1234567890 https://evil.test", "type": "warning"},
                {"publishDate": "2026-11-28", "title": "上新", "content": "支持新模型", "type": "success"},
                {"publishDate": "2026-11-01", "title": "最旧裁掉", "content": "裁掉", "type": "info"},
            ],
        }
        slim = RF._slim_status(raw_status)
        self.assertEqual(slim["last_announcement_at"], "2026-12-02")
        self.assertEqual(len(slim["announcements"]), 3)
        self.assertEqual(slim["announcements"][0]["date"], "2026-12-02")
        self.assertEqual(slim["announcements"][0]["title"], "紧急维护")
        self.assertNotIn("hi@demo.cc", slim["announcements"][0]["excerpt"])
        self.assertNotIn("sk-abcdef", slim["announcements"][0]["excerpt"])
        self.assertNotIn("https://evil.test", slim["announcements"][0]["excerpt"])

        pr = {"data": [{"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 1.0, "completion_ratio": 2.0, "enable_groups": ["default"]}], "group_ratio": {"default": 1.0}}
        _, meta = P.normalize_station("demo.test", pr, slim)
        self.assertEqual(len(meta.get("announcements") or []), 3)
        self.assertEqual(meta["announcements"][0]["title"], "紧急维护")


class BuildAndStage0IntegrationTests(unittest.TestCase):
    def test_stage1_station_page_discreet_peek_and_calm_rank_table(self):
        s1, q1 = _mk_station("logitstoken.com", with_group_desc=True)
        s2, q2 = _mk_station("plain.test", with_group_desc=False)
        stations = {"logitstoken.com": s1, "plain.test": s2}
        by_station = {"logitstoken.com": q1, "plain.test": q2}
        man = _sample_manifest("logitstoken.com")
        cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
        cx = B.consumer_context(stations, by_station, {}, cfg, [], ledger=TS.empty_ledger(), intel={}, run_stats={}, stability_map={}, monitored=False)

        with tempfile.TemporaryDirectory() as td:
            old = B.DIST
            B.DIST = Path(td)
            try:
                site = B.Site(cfg, NOW, "t1")
                B.build_station_pages(site, stations, by_station, {}, [], cfg, cx=cx, shots_manifest=man, shots_base="/shots")
                site.flush()
                p1 = (Path(td) / "site" / "logitstoken.com" / "index.html").read_text(encoding="utf-8")
                p2 = (Path(td) / "site" / "plain.test" / "index.html").read_text(encoding="utf-8")
            finally:
                B.DIST = old

        # No prominent top `sec-peek` section; normal 01..04 chapters restored
        self.assertNotIn('id="sec-peek"', p1)
        nums1 = re.findall(r'<span class="toc-n">(\d+)</span>', p1)
        self.assertEqual(nums1, [f"{i:02d}" for i in range(1, len(nums1) + 1)])
        self.assertEqual(p1.count("<h2"), p1.count('<header class="sec-head"'))
        self.assertEqual(VD.jargon_hits(p1), [])
        # Quiet `.peek-btn` in `.st-meta` for shot station; absent on plain station
        meta1 = p1[p1.index('class="st-meta"'):p1.index('class="st-sum"')]
        self.assertIn('class="peek-btn"', meta1)
        self.assertIn("data-shot-zoom", meta1)
        self.assertIn(">站内实拍</button>", meta1)
        self.assertNotIn('class="peek-btn"', p2)
        # Collapsed `<details class="groups peek-fold">` (not open) lives inside `#sec-raw`
        raw1 = p1[p1.index('id="sec-raw"'):]
        self.assertIn('<details class="groups peek-fold"><summary>', raw1)
        self.assertNotIn("<details open", raw1)
        self.assertNotIn('class="groups peek-fold"', p1[:p1.index('id="sec-raw"')])
        self.assertNotIn('peek-fold', p2)

        # Rank tables stay calm (no loud `含实拍` badge); station-index.json keeps quiet numeric `shot: 1` only
        rank_html = B.station_rank_table(stations, by_station, NOW, shots_manifest=man)
        compact_html = B.station_rank_table(stations, by_station, NOW, limit=10, compact=True, shots_manifest=man)
        self.assertNotIn("含实拍", rank_html)
        self.assertNotIn("含实拍", compact_html)
        st_idx = B.build_station_index(stations, by_station, {}, cx, shots_manifest=man)
        by_d = {r["d"]: r for r in st_idx["rows"]}
        self.assertEqual(by_d["logitstoken.com"].get("shot"), 1)
        self.assertNotIn("含实拍", by_d["logitstoken.com"]["tg"])
        self.assertNotIn("shot", by_d["plain.test"])

    def test_stage0_worker_renders_discreet_rec7_shots_with_r2_base(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        fn_path = (ROOT / "functions" / "site" / "[[slug]].js").resolve().as_uri()
        man = _sample_manifest("closed.example")
        closed = {
            "closed.example": {
                "display_name": "Closed <Relay>",
                "http_status": 401,
                "system": "sub2api",
                "gateway_ok": True,
                "gateway_url": "https://closed.example",
                "last_attempt_at": NOW,
            },
            "plain0.example": {
                "display_name": "Plain0",
                "http_status": 403,
                "system": "waf-or-closed",
                "gateway_ok": False,
                "gateway_url": "https://plain0.example",
                "last_attempt_at": NOW,
            },
        }
        with tempfile.TemporaryDirectory() as td:
            old = B.DIST
            B.DIST = Path(td)
            try:
                class _S:
                    now = NOW
                    asset_ver = "v2"
                    name = "API 比价雷达"
                    base = "https://agentied.work"
                B.build_closed_station_pages(
                    _S(), closed, shots_manifest=man, shots_base="https://shots.agentied.work"
                )
                idx_file = Path(td) / "stage0-index.json"
                doc = json.loads(idx_file.read_text(encoding="utf-8"))
                self.assertEqual(doc["shots_base"], "https://shots.agentied.work")
                self.assertEqual(len(doc["stations"]["plain0.example"]), 6)
                self.assertEqual(len(doc["stations"]["closed.example"]), 8)
                self.assertIsNone(doc["stations"]["closed.example"][6])

                harness = (
                    f"import fs from 'node:fs';\n"
                    f"import {{ onRequestGet }} from {json.dumps(fn_path)};\n"
                    f"const raw = fs.readFileSync({json.dumps(str(idx_file))}, 'utf8');\n"
                    f"const mk = s => ({{\n"
                    f"  request: new Request('https://agentied.work/site/' + s + '/'),\n"
                    f"  params: {{ slug: [s] }},\n"
                    f"  next: async () => new Response('NF', {{ status: 404 }}),\n"
                    f"  env: {{ ASSETS: {{ fetch: async () => new Response(raw, {{ status: 200 }}) }} }},\n"
                    f"}});\n"
                    f"const a = await (await onRequestGet(mk('closed.example'))).text();\n"
                    f"const b = await (await onRequestGet(mk('plain0.example'))).text();\n"
                    f"console.log(JSON.stringify({{ a, b }}));\n"
                )
                r = subprocess.run([node, "--input-type=module", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
                self.assertEqual(r.returncode, 0, msg=r.stderr)
                out = json.loads(r.stdout)
                self.assertNotIn('id="sec-peek"', out["a"])
                self.assertIn('class="peek-btn"', out["a"])
                self.assertIn('<details class="groups peek-fold"><summary>站内实拍快照（点击展开 · 实拍于 2026-12-02）</summary>', out["a"])
                self.assertGreater(out["a"].index('class="groups peek-fold"'), out["a"].index('为什么这里没有公开价目表'))
                self.assertIn("data-shot-zoom", out["a"])
                self.assertIn("https://shots.agentied.work/closed.example/pricing.webp", out["a"])
                self.assertIn("Closed &lt;Relay&gt;", out["a"])
                self.assertNotIn('class="peek-btn"', out["b"])
                self.assertNotIn("peek-fold", out["b"])
            finally:
                B.DIST = old

    def test_stage0_closed_catalog_rec8_encoding_and_worker_render(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        fn_path = (ROOT / "functions" / "site" / "[[slug]].js").resolve().as_uri()
        closed = {
            "cat.example": {
                "display_name": "Cat <Relay>",
                "http_status": 401,
                "system": "sub2api",
                "gateway_ok": True,
                "gateway_url": "https://cat.example",
                "last_attempt_at": NOW,
            },
            "plain0.example": {
                "display_name": "Plain0",
                "http_status": 403,
                "system": "waf-or-closed",
                "gateway_ok": False,
                "gateway_url": "https://plain0.example",
                "last_attempt_at": NOW,
            },
        }
        cat_map = {
            "cat.example": {
                "domain": "cat.example",
                "model_count": 3,
                "families": ["qwen", "claude"],
                "models": ["qwen-image-2.1", "claude-sonnet-5-5", "gpt-4o-mini"],
                "groups": [{"name": "deepseek-vip", "platform": "deepseek", "ratio": 0.5}],
                "collected_at": "2026-12-04T01:00:00+00:00",
            }
        }
        with tempfile.TemporaryDirectory() as td:
            old = B.DIST
            B.DIST = Path(td)
            try:
                class _S:
                    now = NOW
                    asset_ver = "v2"
                    name = "API 比价雷达"
                    base = "https://agentied.work"
                B.build_closed_station_pages(_S(), closed, closed_catalog=cat_map)
                idx_file = Path(td) / "stage0-index.json"
                doc = json.loads(idx_file.read_text(encoding="utf-8"))
                self.assertEqual(doc["catalog_count"], 1)
                self.assertEqual(len(doc["stations"]["plain0.example"]), 6)
                rec = doc["stations"]["cat.example"]
                self.assertEqual(len(rec), 9)
                self.assertIsNone(rec[6])
                self.assertIsNone(rec[7])
                self.assertEqual(rec[8][0], 3)

                harness = (
                    f"import fs from 'node:fs';\n"
                    f"import {{ onRequestGet }} from {json.dumps(fn_path)};\n"
                    f"const raw = fs.readFileSync({json.dumps(str(idx_file))}, 'utf8');\n"
                    f"const mk = s => ({{\n"
                    f"  request: new Request('https://agentied.work/site/' + s + '/'),\n"
                    f"  params: {{ slug: [s] }},\n"
                    f"  next: async () => new Response('NF', {{ status: 404 }}),\n"
                    f"  env: {{ ASSETS: {{ fetch: async () => new Response(raw, {{ status: 200 }}) }} }},\n"
                    f"}});\n"
                    f"const a = await (await onRequestGet(mk('cat.example'))).text();\n"
                    f"const b = await (await onRequestGet(mk('plain0.example'))).text();\n"
                    f"console.log(JSON.stringify({{ a, b }}));\n"
                )
                r = subprocess.run([node, "--input-type=module", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
                self.assertEqual(r.returncode, 0, msg=r.stderr)
                out = json.loads(r.stdout)
                self.assertIn('id="sec-closed-catalog"', out["a"])
                self.assertIn("qwen-image-2.1", out["a"])
                self.assertIn("deepseek-vip", out["a"])
                self.assertIn("Cat &lt;Relay&gt;", out["a"])
                self.assertNotIn('id="sec-closed-catalog"', out["b"])
            finally:
                B.DIST = old


class FrontendLightboxTests(unittest.TestCase):
    def test_js_syntax_and_lightbox_hooks(self):
        js = (ROOT / "assets" / "app.js").read_text(encoding="utf-8")
        for needle in ("button[data-shot-zoom]", "shot-lb", "Escape", "aria-modal"):
            self.assertIn(needle, js)
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        for sel in (".peek-btn{", ".peek-fold .peek-wrap{", ".peek-wrap{", ".shot-grid{", ".shot-lb[hidden]{display:none}"):
            self.assertIn(sel, css)
        mini = B.minify_css(css)
        self.assertEqual(mini.count("{"), mini.count("}"))
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        for rel in ("assets/app.js", "functions/site/[[slug]].js"):
            r = subprocess.run([node, "--check", str(ROOT / rel)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(r.returncode, 0, msg=f"{rel}: {r.stderr}")


if __name__ == "__main__":
    unittest.main()

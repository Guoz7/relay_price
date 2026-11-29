import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import mine_extract as X  # noqa: E402
import mine_probe as MP  # noqa: E402
import mine_sources as MS  # noqa: E402


class ExtractTests(unittest.TestCase):
    def test_urls_and_bare_domains(self):
        text = "友链：<a href='https://API.FooRelay.com/register?aff=1'>Foo</a>，备用 www.bar-ai.top；文档 docs.foorelay.com，图床 i.imgur.com/x.png"
        hosts = X.candidates(text)
        self.assertIn("api.foorelay.com", hosts)
        self.assertIn("bar-ai.top", hosts)
        self.assertNotIn("docs.foorelay.com", hosts)
        self.assertFalse(any(h.endswith("imgur.com") for h in hosts))

    def test_noise_filtered(self):
        text = ("https://github.com/a/b https://t.me/x https://api.openai.com/v1 https://cdn.jsdelivr.net/x "
                "https://192.168.1.2:3000 http://localhost:3000 https://linux.do/t/1 https://foo.github.io/ "
                "https://chat.lobehub.com https://img.shields.io/badge")
        self.assertEqual(X.candidates(text), set())

    def test_file_names_are_not_domains(self):
        self.assertEqual(X.candidates("see README.md, config.json, index.html and logo.png"), set())

    def test_self_links_and_extra_block(self):
        text = "https://api.self.com https://other.cc https://bad.ai"
        self.assertEqual(X.candidates(text, self_roots={"self.com"}, extra_block={"bad.ai"}), {"other.cc"})

    def test_root_of(self):
        self.assertEqual(X.root_of("api.foo.com.cn"), "foo.com.cn")
        self.assertEqual(X.root_of("a.b.foo.ai"), "foo.ai")
        self.assertEqual(X.root_of("relay.vercel.app"), "relay.vercel.app")

    def test_collapse_prefers_root_and_skips_known(self):
        got = X.collapse({"api.new.com", "new.com", "api.only.ai", "x.known.com", "solo.sub.dev"}, {"known.com"})
        self.assertEqual(set(got), {"new.com", "only.ai", "solo.sub.dev"})
        self.assertEqual(got["new.com"], ["api.new.com", "new.com"])


class ProbeHelperTests(unittest.TestCase):
    def test_public_origin(self):
        self.assertEqual(MP.public_origin("https://api.x.com/"), "https://api.x.com")
        for bad in ("http://localhost:3000", "http://127.0.0.1:3000", "http://10.0.0.2", "ftp://x.com", None, ""):
            self.assertIsNone(MP.public_origin(bad))

    def test_alt_urls_dead_host(self):
        self.assertEqual(
            MP.alt_urls("foo.com", {}),
            ["https://api.foo.com/api/pricing", "https://api.foo.com/api/v1/model-plaza"],
        )
        self.assertEqual(MP.alt_urls("api.foo.com", {}), [])

    def test_alt_urls_alive_host_uses_public_hint_only(self):
        urls = MP.alt_urls("foo.com", {"status_http": 200, "status": {"server_address": "http://localhost:3000"}})
        self.assertNotIn("http://localhost:3000/api/pricing", urls)
        self.assertIn("https://api.foo.com/api/pricing", urls)
        urls = MP.alt_urls("foo.com", {"status_http": 200, "status": {"server_address": "https://gw.foo.net"}})
        self.assertEqual(urls[0], "https://gw.foo.net/api/pricing")

    def test_reason(self):
        self.assertIn("401/403", MP.reason_of({"pricing_http": 403}))
        self.assertIn("404", MP.reason_of({"pricing_http": 404}))
        self.assertIn("无法连接", MP.reason_of({"pricing_error": "URLError"}))

    def test_progress_resume(self):
        import io
        import tempfile
        old = MP.PROGRESS
        with tempfile.TemporaryDirectory() as td:
            MP.PROGRESS = Path(td) / "p.jsonl"
            try:
                buf = io.StringIO()
                MP.record(buf, "run1", "a.com", reason="超时")
                MP.record(buf, "run1", "a.com", adopted={"pricing_url": "https://a.com/api/pricing", "system": "new-api", "quotes": 5})
                MP.record(buf, "run1", "b.com", reason="HTTP 500")
                MP.record(buf, "run0", "c.com", reason="stale run")
                MP.PROGRESS.write_text(buf.getvalue() + "not json\n", encoding="utf-8")
                adopted, stage0, rejected = MP.load_progress("run1")
                self.assertEqual(set(adopted), {"a.com"})
                self.assertEqual(stage0, {})
                self.assertEqual([r["domain"] for r in rejected], ["b.com"])
            finally:
                MP.PROGRESS = old

    def test_extract_import_hosts_sitemap_and_plain(self):
        xml = (
            "<urlset>"
            "<url><loc>https://veridrop.org/leaderboard</loc></url>"
            "<url><loc>https://veridrop.org/leaderboard/api.alpha-relay.com</loc></url>"
            "<url><loc>https://veridrop.org/leaderboard/beta-proxy.top</loc></url>"
            "</urlset>"
        )
        got = MS.extract_import_hosts(xml)
        self.assertEqual(got, {"api.alpha-relay.com", "beta-proxy.top"})
        self.assertNotIn("veridrop.org", got)

        plain = "https://gamma.ai/v1\ndelta-api.cn\n1003gou.sbs\nfoo.cc.cd\nhttps://github.com/foo/bar"
        self.assertEqual(MS.extract_import_hosts(plain), {"gamma.ai", "delta-api.cn", "1003gou.sbs", "foo.cc.cd"})
        self.assertEqual(X.root_of("bar.eu.cc"), "bar.eu.cc")
        self.assertEqual(X.root_of("baz.de5.net"), "baz.de5.net")

    def test_probe_tries_extra_hosts(self):
        tried = []
        old_fetch = MP.R.fetch_one
        try:
            def fake_fetch(dom, ua, timeout, url=None):
                tried.append(url or f"https://{dom}/api/pricing")
                return {"pricing": None, "status_http": None, "pricing_http": None}
            MP.R.fetch_one = fake_fetch
            MP.probe("foo.vg", "ua", 1.0, extra_hosts=["ai.foo.vg", "foo.vg"], check_gateway=False)
            self.assertIn("https://ai.foo.vg/api/pricing", tried)
            self.assertIn("https://ai.foo.vg/api/v1/model-plaza", tried)
        finally:
            MP.R.fetch_one = old_fetch

    def test_probe_skips_unreachable_origin_duplicates(self):
        tried = []
        old_fetch = MP.R.fetch_one
        try:
            def fake_dead(dom, ua, timeout, url=None):
                tried.append(url or f"https://{dom}/api/pricing")
                return {"pricing": None, "status_http": None, "pricing_http": None, "status_error": "URLError", "pricing_error": "URLError"}
            MP.R.fetch_one = fake_dead
            MP.probe("dead.vg", "ua", 1.0, extra_hosts=["ai.dead.vg"], check_gateway=False)
            self.assertIn("https://api.dead.vg/api/pricing", tried)
            self.assertNotIn("https://api.dead.vg/api/v1/model-plaza", tried)
            self.assertIn("https://ai.dead.vg/api/pricing", tried)
            self.assertNotIn("https://ai.dead.vg/api/v1/model-plaza", tried)
        finally:
            MP.R.fetch_one = old_fetch

    def test_verify_gateway_detects_sub2api_and_v1(self):
        old_get = MP.R._get
        try:
            def fake_sub(url, ua, timeout, extra_headers=None):
                if url.endswith("/api/v1/settings/public"):
                    return 200, b'{"code":0,"data":{"site_name":"V-API","version":"0.2"}}', None
                return 404, b"", "HTTP 404"
            MP.R._get = fake_sub
            gw = MP.R.verify_gateway("sub2.test", "ua", 1.0, first_res={"pricing_http": 404})
            self.assertEqual(gw["system"], "sub2api")
            self.assertEqual(gw["site_name"], "V-API")

            def fake_v1(url, ua, timeout, extra_headers=None):
                if url.endswith("/v1/models"):
                    return 401, b'{"error":{"message":"Invalid token","type":"rix_api_error"}}', None
                return 404, b"", "HTTP 404"
            MP.R._get = fake_v1
            gw2 = MP.R.verify_gateway("rix.test", "ua", 1.0, first_res={"pricing_http": 404})
            self.assertEqual(gw2["system"], "rix-api")
            self.assertEqual(gw2["http_status"], 401)
        finally:
            MP.R._get = old_get

    def test_cmd_fetch_stage0_gateway_refresh(self):
        import argparse
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            old_raw, old_runs, old_state, old_data, old_ep = MP.R.RAW, MP.R.RUNS, MP.R.STATE, MP.R.DATA, MP.R.ENDPOINTS
            old_get = MP.R._get
            try:
                MP.R.DATA = root
                MP.R.RAW = root / "raw"
                MP.R.RUNS = root / "runs"
                MP.R.STATE = root / "stations-state.json"
                MP.R.ENDPOINTS = root / "endpoints.json"
                MP.R.STATE.write_text(json.dumps({"gw.test": {"last_gateway_ok": True, "last_gateway_url": "https://api.gw.test"}}), encoding="utf-8")
                def fake_get(url, ua, timeout, extra_headers=None):
                    if "api.gw.test/v1/models" in url:
                        return 401, b'{"error":{"message":"Invalid token","type":"new_api_error"}}', None
                    return 404, b"", "HTTP 404"
                MP.R._get = fake_get
                args = argparse.Namespace(only=["gw.test"], top=0, workers=1, timeout=2.0, deadline=5.0)
                MP.R.cmd_fetch(args)
                st = json.loads(MP.R.STATE.read_text(encoding="utf-8"))["gw.test"]
                self.assertTrue(st["last_gateway_ok"])
                self.assertEqual(st["last_system"], "new-api")
            finally:
                MP.R.RAW, MP.R.RUNS, MP.R.STATE, MP.R.DATA, MP.R.ENDPOINTS = old_raw, old_runs, old_state, old_data, old_ep
                MP.R._get = old_get


if __name__ == "__main__":
    unittest.main()

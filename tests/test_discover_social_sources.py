"""Unit tests for tools/discover_social_sources.py."""
from __future__ import annotations

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

TOOLS_DIR = Path(__file__).resolve().parents[1] / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import discover_social_sources as DSS  # noqa: E402


class DiscoverSocialSourcesTests(unittest.TestCase):
    def test_extract_github_repos_skips_navigation_routes(self) -> None:
        text = """
        Check https://github.com/foo/relay-list and https://github.com/bar/sub2api.git
        Ignore https://github.com/topics/ai and https://github.com/orgs/openai
        """
        repos = DSS.extract_github_repos(text)
        self.assertEqual(repos, {"foo/relay-list", "bar/sub2api"})

    def test_clean_extract_decodes_url_escapes_without_2f_or_9a_artifacts(self) -> None:
        raw = "链接%EF%BC%9Ahttps%3A%2F%2Fcodeauv.com%2Fregister 和 href='https%3A%2F%2Fzaloop.xyz'"
        got = DSS.clean_extract_candidates(raw, set())
        self.assertIn("codeauv.com", got)
        self.assertIn("zaloop.xyz", got)
        self.assertFalse(any(h.startswith(("2f", "9a")) for h in got))

    def test_telegram_snowball_and_fxtwitter_extraction(self) -> None:
        class FakeResp:
            def __init__(self, body: str) -> None:
                self._b = body.encode("utf-8")

            def read(self, _n: int = -1) -> bytes:
                return self._b

            def __enter__(self):  # type: ignore[no-untyped-def]
                return self

            def __exit__(self, *args):  # type: ignore[no-untyped-def]
                return False

        def fake_urlopen(req, timeout=10.0):  # type: ignore[no-untyped-def]
            u = req.full_url if hasattr(req, "full_url") else str(req)
            if "/s/chan1?before=10" in u:
                return FakeResp('<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">older https://tg-page2.top</div></div>')
            if "/s/chan1" in u:
                return FakeResp(
                    '<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">'
                    '站 https://tg-hop1.ai 参考 https://t.me/chan2 作者 https://x.com/relayhero'
                    '</div></div><a href="/s/chan1?before=10">prev</a>'
                )
            if "/s/chan2" in u:
                return FakeResp('<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">二跳 https://tg-hop2.cc</div></div>')
            raise RuntimeError(f"unexpected url {u}")

        def fake_json_get(url: str, **kwargs):  # type: ignore[no-untyped-def]
            if "fxtwitter.com/2/profile/relayhero/statuses" in url:
                return {
                    "code": 200,
                    "results": [
                        {
                            "text": "New free relay",
                            "raw_text": {"text": "https://t.co/abc", "facets": [{"replacement": "https://x-expanded-relay.pro"}]},
                            "author": {"description": "mirror https://x-bio.dev"},
                        }
                    ],
                }
            return None

        with (
            mock.patch.object(DSS.urllib.request, "urlopen", side_effect=fake_urlopen),
            mock.patch.object(DSS, "http_json_get", side_effect=fake_json_get),
        ):
            tg_found, xs_found, tg_stats = DSS.fetch_telegram_snowball({"chan1"}, set(), pages_per_channel=2, max_hop2_channels=10)
            x_found, x_stats = DSS.fetch_x_fxtwitter_source(xs_found, set(), max_handles=10)

        self.assertEqual(tg_stats["hop1_active"], 1)
        self.assertEqual(tg_stats["hop2_active"], 1)
        self.assertIn("tg-hop1.ai", tg_found)
        self.assertIn("tg-page2.top", tg_found)
        self.assertIn("tg-hop2.cc", tg_found)
        self.assertIn("relayhero", xs_found)
        self.assertIn("x-expanded-relay.pro", x_found)
        self.assertIn("x-bio.dev", x_found)
        self.assertEqual(x_stats["handles_ok"], 1)

    def test_anysearch_bili_and_reddit_extraction_with_mocks(self) -> None:
        def fake_urlopen(req, timeout=12.0):  # type: ignore[no-untyped-def]
            payload = {
                "code": 0,
                "data": {
                    "results": [
                        {
                            "url": "https://zhuanlan.zhihu.com/p/12345",
                            "title": "New API 公益站推荐",
                            "snippet": "入口 https://api.fresh-demo.example/register",
                            "content": "镜像 https://relay-two.top 和 https://linux.do/t/1",
                        }
                    ]
                },
            }
            import io, json as _json
            class _R:
                def read(self, _n=-1):
                    return _json.dumps(payload).encode("utf-8")
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    return False
            return _R()

        def fake_get_text(url: str, ua: str, **kwargs):  # type: ignore[no-untyped-def]
            if "raw.githubusercontent.com" in url:
                return 200, "https://raw-gh-relay.ai"
            return 200, "https://followed-blog-relay.cc"

        def fake_json_get(url: str, **kwargs):  # type: ignore[no-untyped-def]
            if "search/type" in url:
                return {
                    "code": 0,
                    "data": {
                        "result": [{"bvid": "BV1xx411c7mD", "aid": 9988, "title": "API合集 https://bili-search-hit.vip", "description": ""}]
                    },
                }
            if "web-interface/view" in url:
                return {"code": 0, "data": {"aid": 9988, "desc": "汇总见 https://bili-desc-hit.org"}}
            if "reply/main" in url:
                return {
                    "code": 0,
                    "data": {"replies": [{"content": {"message": "置顶推荐 https://bili-comment-hit.cc"}, "replies": []}]},
                }
            if "arctic-shift" in url:
                return {"data": [{"title": "Proxy list", "selftext": "Try https://reddit-hit.ai/v1", "url": "https://reddit.com/r/x"}]}
            return None

        with (
            mock.patch.object(DSS.urllib.request, "urlopen", side_effect=fake_urlopen),
            mock.patch.object(DSS, "_anysearch_open", side_effect=fake_urlopen),
            mock.patch.object(DSS.urllib.request, "build_opener", side_effect=RuntimeError("offline")),
            mock.patch.object(DSS.MS, "get", side_effect=fake_get_text),
            mock.patch.object(DSS, "http_json_get", side_effect=fake_json_get),
            mock.patch.object(DSS, "ANYSEARCH_QUERIES", (("t:q", "new-api"),)),
            mock.patch.object(DSS, "BILI_QUERIES", ("new-api",)),
            mock.patch.object(DSS, "REDDIT_SUB_QUERIES", (("ClaudeAI", "api"),)),
        ):
            any_h, any_st = DSS.fetch_anysearch_source(set(), follow_articles=5)
            bili_h, bili_st = DSS.fetch_bilibili_source(set(), max_videos=5)
            red_h, red_st = DSS.fetch_reddit_arctic_source(set())

        self.assertIn("relay-two.top", any_h)
        self.assertNotIn("linux.do", any_h)
        self.assertIn("bili-search-hit.vip", bili_h)
        self.assertIn("bili-desc-hit.org", bili_h)
        self.assertIn("bili-comment-hit.cc", bili_h)
        self.assertEqual(bili_st["comments_fetched"], 1)
        self.assertIn("reddit-hit.ai", red_h)
        self.assertEqual(red_st["posts"], 1)

    def test_x_status_search_github_recent_and_reddit_recent_filter(self) -> None:
        now = __import__("time").time()

        def fake_json_get(url: str, **kwargs):  # type: ignore[no-untyped-def]
            if "api.fxtwitter.com/status/1234567890" in url:
                return {
                    "code": 200,
                    "tweet": {
                        "text": "free relay https://tweet-relay.xyz",
                        "author": {"description": "bio", "website": {"url": "https://bio-site.pro"}},
                        "raw_text": {"text": "x", "facets": [{"replacement": "https://facet-link.cc"}]},
                        "quote": {"text": "quoted https://quoted-relay.vip"},
                    },
                }
            if "api.github.com/search/repositories" in url:
                return {
                    "items": [
                        {"full_name": "foo/relay-list", "homepage": "https://gh-home.cc"},
                        {"full_name": "bar/empty", "homepage": ""},
                    ]
                }
            if "arctic-shift" in url:
                return {
                    "data": [
                        {"id": "a1", "created_utc": now - 3600, "title": "New API 公益站", "selftext": "https://reddit-relay.cc", "url": ""},
                        {"id": "a2", "created_utc": now - 3600, "title": "daily cat photo", "selftext": "nothing here", "url": "https://cats.example/pic"},
                        {"id": "a3", "created_utc": now - 90 * 86400, "title": "old relay", "selftext": "https://old-relay.cc", "url": ""},
                    ]
                }
            return None

        def fake_get(url: str, ua: str, **kwargs):  # type: ignore[no-untyped-def]
            if "raw.githubusercontent.com/foo/relay-list" in url and "README.md" in url:
                return 200, "镜像 https://readme-relay.ai"
            return 404, ""

        with (
            mock.patch.object(DSS, "http_json_get", side_effect=fake_json_get),
            mock.patch.object(DSS.MS, "get", side_effect=fake_get),
            mock.patch.object(DSS, "GITHUB_REPO_QUERIES", ("new-api relay",)),
            mock.patch.object(DSS, "REDDIT_SUB_QUERIES", (("ClaudeAI", "api"),)),
        ):
            xs_found, xs_stats = DSS.fetch_x_fxtwitter_statuses({"https://x.com/someone/status/1234567890"}, set(), max_statuses=10)
            gh_found, gh_stats = DSS.fetch_github_recent_repos(set(), max_repos=10)
            red_found, red_stats = DSS.fetch_reddit_arctic_source(set())

        self.assertEqual(xs_stats["statuses_ok"], 1)
        self.assertIn("tweet-relay.xyz", xs_found)
        self.assertIn("bio-site.pro", xs_found)
        self.assertIn("facet-link.cc", xs_found)
        self.assertIn("quoted-relay.vip", xs_found)
        self.assertEqual(gh_stats["repos"], 2)
        self.assertEqual(gh_stats["repos_read"], 1)
        self.assertIn("gh-home.cc", gh_found)
        self.assertIn("readme-relay.ai", gh_found)
        self.assertEqual(red_stats["posts"], 1)
        self.assertIn("reddit-relay.cc", red_found)
        self.assertNotIn("old-relay.cc", red_found)

    def test_lyzem_and_urlscan_recent_extraction(self) -> None:
        class FakeResp:
            def __init__(self, body: str) -> None:
                self._b = body.encode("utf-8")

            def read(self, _n: int = -1) -> bytes:
                return self._b

            def __enter__(self):  # type: ignore[no-untyped-def]
                return self

            def __exit__(self, *args):  # type: ignore[no-untyped-def]
                return False

        def fake_urlopen(req, timeout=10.0):  # type: ignore[no-untyped-def]
            return FakeResp('<a href="https://t.me/fresh_tg_relay">join</a> try https://lyzem-hit.ai/register')

        def fake_json_get(url: str, **kwargs):  # type: ignore[no-untyped-def]
            return {
                "results": [
                    {"page": {"domain": "c0mpu.de", "url": "https://c0mpu.de/login"}, "task": {"domain": "c0mpu.de"}, "sort": [1]}
                ]
            }

        with (
            mock.patch.object(DSS.urllib.request, "urlopen", side_effect=fake_urlopen),
            mock.patch.object(DSS, "http_json_get", side_effect=fake_json_get),
            mock.patch.object(DSS, "LYZEM_TG_QUERIES", ("公益站",)),
            mock.patch.object(DSS, "URLSCAN_RECENT_QUERIES", (("u:sub2", 'filename:"api/v1/settings/public"'),)),
        ):
            lyz_found, lyz_tgs, lyz_st = DSS.fetch_lyzem_tg_search(set())
            us_found, us_st = DSS.fetch_urlscan_recent(set(), max_per_query=100)

        self.assertIn("fresh_tg_relay", lyz_tgs)
        self.assertIn("lyzem-hit.ai", lyz_found)
        self.assertEqual(lyz_st["queries_ok"], 1)
        self.assertIn("c0mpu.de", us_found)
        self.assertEqual(us_st["results_scanned"], 1)

    def test_import_relays_to_vault_dedupes_existing(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "vault.db"
            con = sqlite3.connect(str(db_path))
            con.execute(
                """
                CREATE TABLE stations (
                    domain TEXT PRIMARY KEY, origin TEXT, system_name TEXT, system_type TEXT,
                    models_count INTEGER, auth_gate TEXT, priority INTEGER, status TEXT,
                    source TEXT, notes TEXT, created_at TEXT, updated_at TEXT
                )
                """
            )
            con.execute("INSERT INTO stations (domain, status) VALUES ('existing.ai', 'LOGGED_IN')")
            con.commit()
            con.close()

            with mock.patch.object(DSS, "VAULT_DB", db_path):
                inserted = DSS.import_relays_to_vault(
                    [
                        {"domain": "existing.ai", "system_type": "new-api", "auth_gate": "open_no_verify", "models_count": 10},
                        {"domain": "brandnew.ai", "origin": "https://brandnew.ai", "system_name": "BrandNew", "system_type": "sub2api", "auth_gate": "turnstile_or_captcha", "models_count": 55},
                    ]
                )
            self.assertEqual(inserted, 1)
            con2 = sqlite3.connect(str(db_path))
            rows = con2.execute("SELECT domain, status, system_type, source FROM stations ORDER BY domain").fetchall()
            con2.close()
            self.assertEqual(
                rows,
                [
                    ("brandnew.ai", "PENDING_SEMI_AUTO", "sub2api", "social:yichen-research"),
                    ("existing.ai", "LOGGED_IN", None, None),
                ],
            )


if __name__ == "__main__":
    unittest.main()

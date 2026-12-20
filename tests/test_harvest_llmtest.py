"""Offline unit tests for tools/harvest_llmtest.py (no network, no paid calls)."""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import collect_postlogin_telemetry as CPT  # noqa: E402
import harvest_llmtest as H  # noqa: E402

HUANAPI_PROPS = {
    "中转站URI": "www.huanapi.com",
    "综合置信得分": "100",
    "存活天数": "193",
    "总检测次数": "2501",
    "通过次数": "2247",
    "通过率": "89.8%",
    "首次发现时间": "2026-03-29 12:25:57",
    "最近存活时间": "2026-12-18 06:02:24",
}


def ld_page(
    props: dict[str, str] | None,
    *,
    description: str = "Demo API 中转服务",
    url: str | None = None,
) -> str:
    obj: dict[str, object] = {
        "@context": "https://schema.org",
        "@type": "Product",
        "name": "Demo API 中转服务",
        "description": description,
    }
    if url is not None:
        obj["url"] = url
    if props is not None:
        obj["additionalProperty"] = [
            {"@type": "PropertyValue", "name": k, "value": v} for k, v in props.items()
        ]
    payload = json.dumps(obj, ensure_ascii=False)
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        f'<script type="application/ld+json">{payload}</script>'
        "</head><body><div id=\"root\"></div></body></html>"
    )


SITEMAP_XML = """<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://llmtest.cn/provider/a.example.com</loc><lastmod>2026-12-01</lastmod></url>
  <url><loc>https://llmtest.cn/provider/b.example.com</loc><lastmod>2026-12-02</lastmod></url>
  <url><loc>https://llmtest.cn/provider/c.example.com</loc><lastmod>2026-12-03</lastmod></url>
  <url><loc>https://llmtest.cn/provider/d.example.com</loc><lastmod>2026-12-04</lastmod></url>
  <url><loc>https://llmtest.cn/provider/b.example.com</loc><lastmod>2026-12-19</lastmod></url>
  <url><loc>https://llmtest.cn/provider/1.2.3.4</loc><lastmod>2026-12-05</lastmod></url>
  <url><loc>https://llmtest.cn/provider/bad_host.com</loc></url>
  <url><loc>https://evil.example/provider/evil.example.com</loc></url>
  <url><loc>https://llmtest.cn/about</loc></url>
</urlset>
"""


class HarvestLlmtestTests(unittest.TestCase):
    def test_sitemap_xml_parses_dedupes_and_rejects_invalid_hosts(self):
        providers = H.parse_sitemap_providers(SITEMAP_XML)
        by_host = {p["host"]: p for p in providers}
        self.assertEqual(
            list(by_host), ["a.example.com", "b.example.com", "c.example.com", "d.example.com"]
        )
        self.assertEqual(by_host["b.example.com"]["lastmod"], "2026-12-19")
        self.assertEqual(
            by_host["a.example.com"]["url"], "https://llmtest.cn/provider/a.example.com"
        )
        for invalid in (
            "1.2.3.4",
            "bad_host.com",
            "evil.example.com",
            "about",
        ):
            self.assertNotIn(invalid, by_host)

        # Malformed / truncated XML still parses via the strict regex fallback.
        fallback = H.parse_sitemap_providers(
            "<urlset><url><loc>https://llmtest.cn/provider/fallback.example</loc></url>"
        )
        self.assertEqual([p["host"] for p in fallback], ["fallback.example"])

        self.assertEqual(
            H.parse_provider_host("https://llmtest.cn/provider/API.Good.COM/"),
            "api.good.com",
        )
        self.assertIsNone(H.parse_provider_host("http://llmtest.cn/provider/good.com:8080"))
        self.assertIsNone(H.parse_provider_host("https://llmtest.cn/provider/good.com/extra"))
        self.assertIsNone(H.parse_provider_host("https://other.example/provider/good.com"))

    def test_jsonld_provider_page_parses_metrics_and_builds_event(self):
        html = (
            "<!doctype html><html><head>"
            '<script type="application/ld+json">'
            + json.dumps(
                {
                    "@context": "https://schema.org",
                    "@type": "Product",
                    "name": "换API_www.huanapi.com API 中转服务",
                    "description": (
                        "换API_www.huanapi.com（www.huanapi.com）综合置信得分 100 分，"
                        "已存活 193 天，历史共 2501 次检测 2247 次通过。"
                    ),
                    "aggregateRating": {
                        "@type": "AggregateRating",
                        "ratingValue": "100",
                        "reviewCount": "2501",
                    },
                    "additionalProperty": [
                        {"@type": "PropertyValue", "name": k, "value": v}
                        for k, v in HUANAPI_PROPS.items()
                    ],
                },
                ensure_ascii=False,
            )
            + "</script></head><body></body></html>"
        )
        page = H.parse_provider_page(html, fallback_host="www.huanapi.com")
        self.assertIsNotNone(page)
        assert page is not None
        self.assertEqual(page["host"], "www.huanapi.com")
        self.assertEqual(page["confidence_score"], 100)
        self.assertEqual(page["alive_days"], 193)
        self.assertEqual(page["total_checks"], 2501)
        self.assertEqual(page["pass_count"], 2247)
        self.assertEqual(page["pass_rate_pct"], 89.8)
        self.assertEqual(page["pass_rate"], 0.898)
        self.assertEqual(page["verdict"], "verified_live")
        self.assertEqual(page["pass_rate_source"], "page")
        self.assertEqual(page["first_seen"], "2026-03-29T12:25:57+00:00")
        self.assertEqual(page["last_alive"], "2026-12-18T06:02:24+00:00")

        event = H.build_event(page)
        self.assertEqual(event["domain"], "huanapi.com")
        self.assertEqual(event["verdict"], "verified_live")
        self.assertEqual(event["source_type"], "external_attestation")
        self.assertEqual(event["source_name"], "llmtest")
        self.assertEqual(event["tier"], "external_llmtest")
        self.assertEqual(event["verified_at"], "2026-12-18T06:02:24+00:00")
        self.assertEqual(
            event["proof_url"], "https://llmtest.cn/provider/www.huanapi.com"
        )
        metrics = event["metrics"]
        self.assertEqual(metrics["confidence_score"], 100)
        self.assertEqual(metrics["alive_days"], 193)
        self.assertEqual(metrics["pass_rate"], 0.898)
        self.assertEqual(metrics["total_checks"], 2501)
        self.assertEqual(metrics["pass_count"], 2247)
        self.assertEqual(metrics["samples"], 2501)
        self.assertEqual(metrics["last_alive_at"], "2026-12-18T06:02:24+00:00")
        self.assertIn("通过率 89.8%（2247/2501 次检测）", event["summary"])
        self.assertEqual(len(event["event_id"]), 16)

    def test_html_fallback_parses_meta_description_and_visible_labels(self):
        meta_html = (
            "<html><head>"
            '<meta name="description" content="样例（demo.example.com）综合置信得分 55 分，'
            '已存活 12 天，历史共 20 次检测 10 次通过。">'
            "</head><body><div>最近存活时间：2026-12-01 08:00:00</div></body></html>"
        )
        page = H.parse_provider_page(meta_html, fallback_host="demo.example.com")
        self.assertIsNotNone(page)
        assert page is not None
        self.assertEqual(page["host"], "demo.example.com")
        self.assertEqual(page["confidence_score"], 55)
        self.assertEqual(page["alive_days"], 12)
        self.assertEqual(page["total_checks"], 20)
        self.assertEqual(page["pass_count"], 10)
        self.assertEqual(page["pass_rate_pct"], 50.0)
        self.assertEqual(page["pass_rate_source"], "derived")
        self.assertEqual(page["verdict"], "suspect")
        self.assertEqual(page["last_alive"], "2026-12-01T08:00:00+00:00")
        self.assertIsNone(page["first_seen"])

        label_html = """
        <html><body>
          <div>综合置信得分：88</div>
          <div>存活天数：30</div>
          <div>总检测次数：30</div>
          <div>通过次数：21</div>
          <div>通过率：70.0%</div>
          <div>首次发现时间：2026-01-02 03:04:05</div>
          <div>最近存活时间：2026-02-03 04:05:06</div>
        </body></html>
        """
        labelled = H.parse_provider_page(label_html, fallback_host="labels.example.com")
        self.assertIsNotNone(labelled)
        assert labelled is not None
        self.assertEqual(labelled["confidence_score"], 88)
        self.assertEqual(labelled["alive_days"], 30)
        self.assertEqual(labelled["total_checks"], 30)
        self.assertEqual(labelled["pass_count"], 21)
        self.assertEqual(labelled["pass_rate_pct"], 70.0)
        self.assertEqual(labelled["pass_rate_source"], "page")
        self.assertEqual(labelled["verdict"], "verified_live")
        self.assertEqual(labelled["first_seen"], "2026-01-02T03:04:05+00:00")
        self.assertEqual(labelled["last_alive"], "2026-02-03T04:05:06+00:00")

    def test_verdict_thresholds_and_missing_counts_are_skipped(self):
        cases = (
            (70.0, "verified_live"),
            (69.99, "suspect"),
            (30.0, "suspect"),
            (29.99, "suspect"),
            (0.0, "suspect"),
            (100.0, "verified_live"),
        )
        for rate, expected in cases:
            self.assertEqual(H.verdict_for_rate(rate), expected)

        # Derived pass rates from valid counts when the page omits 通过率.
        derived_cases = (
            (10, 7, 70.0, "verified_live"),
            (10, 3, 30.0, "suspect"),
            (10, 2, 20.0, "suspect"),
            (4, 2, 50.0, "suspect"),
            (3, 2, 66.6667, "suspect"),
        )
        for total, passed, expected_pct, expected_verdict in derived_cases:
            page = H.parse_provider_page(
                ld_page(
                    {
                        "中转站URI": "derived.example.com",
                        "总检测次数": str(total),
                        "通过次数": str(passed),
                    }
                )
            )
            self.assertIsNotNone(page)
            assert page is not None
            self.assertEqual(page["pass_rate_pct"], expected_pct)
            self.assertEqual(page["verdict"], expected_verdict)
            self.assertEqual(page["pass_rate_source"], "derived")

        # Missing or invalid detection counts are skipped, never fabricated.
        invalid_props = (
            {"中转站URI": "x.example.com", "综合置信得分": "99", "通过率": "90%"},
            {"中转站URI": "x.example.com", "总检测次数": "0", "通过次数": "0", "通过率": "0%"},
            {"中转站URI": "x.example.com", "总检测次数": "10", "通过次数": "11", "通过率": "80%"},
            {"中转站URI": "x.example.com", "总检测次数": "10"},
            {"中转站URI": "x.example.com", "总检测次数": "abc", "通过次数": "1"},
            {"中转站URI": "x.example.com", "总检测次数": "10", "通过次数": "-1", "通过率": "90%"},
        )
        for props in invalid_props:
            self.assertIsNone(H.parse_provider_page(ld_page(props)), props)
        self.assertIsNone(
            H.parse_provider_page(
                "<html><body>综合置信得分 99 分，通过率 90%，已存活 5 天</body></html>"
            )
        )
        self.assertIsNone(H.parse_provider_page(""))
        self.assertIsNone(H.parse_provider_page("<html><body>no data</body></html>"))

        # Pass rate on the page is authoritative when present, even if counts are rounded.
        page = H.parse_provider_page(
            ld_page(
                {
                    "中转站URI": "x.example.com",
                    "总检测次数": "9",
                    "通过次数": "3",
                    "通过率": "30.0%",
                }
            )
        )
        self.assertIsNotNone(page)
        assert page is not None
        self.assertEqual(page["verdict"], "suspect")

    def test_illegal_domains_are_rejected(self):
        for host in (
            "localhost",
            "1.2.3.4",
            "-bad.example.com",
            "bad-.example.com",
            "bad..example.com",
            "bad_host.example.com",
            "a.example.com:443",
            "a.example.com/path",
            "example.local",
            "user@example.com",
            "",
        ):
            self.assertFalse(H.is_valid_host(host), host)
        self.assertTrue(H.is_valid_host("sub.example.co.uk"))
        self.assertTrue(H.is_valid_host("xn--fiqs8s.com"))

        for bad_uri in (
            "bad_host.example.com",
            "1.2.3.4",
            "bad..example.com",
            "http://user@example.com",
            "ftp://example.com",
            "example.com:8080",
        ):
            props = {"中转站URI": bad_uri, "总检测次数": "10", "通过次数": "5"}
            self.assertIsNone(H.parse_provider_page(ld_page(props)), bad_uri)

        valid_html = ld_page(
            {"中转站URI": "good.example.com", "总检测次数": "10", "通过次数": "5"}
        )
        self.assertIsNone(H.parse_provider_page(valid_html, fallback_host="bad host"))
        self.assertIsNone(H.parse_provider_page(valid_html, fallback_host="1.2.3.4"))

        # Sitemap selection also refuses illegal hosts even if passed directly.
        bad_providers = [
            {"host": "bad_host.com", "url": "https://llmtest.cn/provider/bad_host.com"},
            {"host": "good.example.com", "url": "https://llmtest.cn/provider/good.example.com"},
        ]
        targets = H.select_targets(
            bad_providers, only_active=False, active_hosts=set(), max_pages=0
        )
        self.assertEqual([t["host"] for t in targets], ["good.example.com"])

    def test_checked_json_blocks_secrets_on_output(self):
        page = H.parse_provider_page(ld_page(HUANAPI_PROPS), fallback_host="www.huanapi.com")
        assert page is not None
        safe = H.build_event(page)

        secret_summary = dict(safe)
        secret_summary["summary"] = "联系 owner@example.com 获取详情"
        secret_summary["event_id"] = "secret-summary"
        secret_metric = dict(safe)
        secret_metric["event_id"] = "secret-metric"
        secret_metric["metrics"] = dict(safe["metrics"])
        secret_metric["metrics"]["api_key"] = "sk-synthetic-test-key"

        with self.assertRaises(ValueError):
            CPT.checked_json(secret_summary)
        with self.assertRaises(ValueError):
            CPT.checked_json(secret_metric)

        lines, blocked = H.validated_events([safe, secret_summary, secret_metric])
        self.assertEqual(blocked, 2)
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0])["domain"], "huanapi.com")
        self.assertNotIn("owner@example.com", lines[0])
        self.assertNotIn("sk-synthetic", lines[0])

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "events.jsonl"
            written, blocked = H.write_events(
                out, [safe, secret_summary, secret_metric]
            )
            self.assertEqual(written, 1)
            self.assertEqual(blocked, 2)
            raw = out.read_text(encoding="utf-8")
            self.assertEqual(len(raw.splitlines()), 1)
            self.assertNotIn("owner@example.com", raw)
            self.assertNotIn("sk-synthetic", raw)
            self.assertEqual(json.loads(raw.strip())["verdict"], "verified_live")

    def test_active_filter_max_pages_and_offline_pipeline(self):
        providers = H.parse_sitemap_providers(SITEMAP_XML)
        active = {"b.example.com", "c.example.com", "d.example.com"}
        selected = H.select_targets(
            providers, only_active=True, active_hosts=active, max_pages=0
        )
        self.assertEqual(
            [p["host"] for p in selected], ["b.example.com", "c.example.com", "d.example.com"]
        )
        self.assertEqual(
            [p["host"] for p in H.select_targets(providers, only_active=True, active_hosts=active, max_pages=1)],
            ["b.example.com"],
        )
        self.assertEqual(
            [p["host"] for p in H.select_targets(providers, only_active=False, active_hosts=set())],
            ["a.example.com", "b.example.com", "c.example.com", "d.example.com"],
        )

        with tempfile.TemporaryDirectory() as tmp:
            active_file = Path(tmp) / "evidence-stations.json"
            active_file.write_text(
                json.dumps(
                    {
                        "s": {
                            "b.example.com": {},
                            "C.Example.COM": {},
                            "d.example.com": {},
                        }
                    }
                ),
                encoding="utf-8",
            )
            self.assertEqual(
                H.load_active_hosts(active_file),
                {"b.example.com", "c.example.com", "d.example.com"},
            )

            page_b = ld_page(
                {
                    "中转站URI": "b.example.com",
                    "综合置信得分": "71",
                    "存活天数": "5",
                    "总检测次数": "10",
                    "通过次数": "7",
                    "通过率": "70.0%",
                    "首次发现时间": "2026-12-01 00:00:00",
                    "最近存活时间": "2026-12-20 01:02:03",
                }
            )
            responses = {
                H.SITEMAP_URL: (200, SITEMAP_XML, None),
                "https://llmtest.cn/provider/b.example.com": (200, page_b, None),
                "https://llmtest.cn/provider/c.example.com": (404, "", "HTTP 404"),
                "https://llmtest.cn/provider/d.example.com": (
                    200,
                    "<html><body>no provider data</body></html>",
                    None,
                ),
            }

            def fake_fetch(url: str, **kwargs: object) -> tuple[int | None, str, str | None]:
                return responses.get(url, (500, "", "HTTP 500"))

            targets = H.select_targets(
                providers, only_active=True, active_hosts={"b.example.com", "c.example.com", "d.example.com"}
            )
            events, stats = H.harvest_targets(
                targets, fetcher=lambda url: fake_fetch(url), workers=2, delay=0
            )
            self.assertEqual(stats["targets"], 3)
            self.assertEqual(stats["attempted"], 3)
            self.assertEqual(stats["http_200"], 2)
            self.assertEqual(stats["failed"], 1)
            self.assertEqual(stats["http_errors"], 1)
            self.assertEqual(stats["skipped_unparsed"], 1)
            self.assertEqual(stats["parsed_pages"], 1)
            self.assertEqual(stats["events"], 1)
            self.assertEqual(len(events), 1)
            event = events[0]
            self.assertEqual(event["domain"], "b.example.com")
            self.assertEqual(event["verdict"], "verified_live")
            self.assertEqual(event["verified_at"], "2026-12-20T01:02:03+00:00")
            self.assertEqual(event["metrics"]["total_checks"], 10)
            self.assertEqual(event["metrics"]["pass_count"], 7)
            self.assertEqual(event["metrics"]["pass_rate"], 0.7)

            # CLI end-to-end with only-active + max-pages + checked_json JSONL output.
            out_events = Path(tmp) / "s10-sample.jsonl"
            buf = io.StringIO()
            with mock.patch.object(H, "fetch_provider_html", side_effect=fake_fetch), \
                    contextlib.redirect_stdout(buf):
                rc = H.main(
                    [
                        "--only-active",
                        "--active-file",
                        str(active_file),
                        "--max-pages",
                        "3",
                        "--workers",
                        "2",
                        "--delay",
                        "0",
                        "--out-events",
                        str(out_events),
                    ]
                )
            self.assertEqual(rc, 0)
            summary = json.loads(buf.getvalue().strip().splitlines()[-1])
            self.assertTrue(summary["ok"])
            self.assertEqual(summary["sitemap_providers"], 4)
            self.assertEqual(summary["targets"], 3)
            self.assertEqual(summary["events"], 1)
            self.assertEqual(summary["validated_events"], 1)
            self.assertEqual(summary["blocked_secrets"], 0)
            self.assertEqual(summary["written_events"], 1)
            lines = out_events.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 1)
            self.assertEqual(json.loads(lines[0])["domain"], "b.example.com")

    def test_cli_defaults(self):
        parser = H.build_parser()
        args = parser.parse_args([])
        self.assertTrue(args.only_active)
        self.assertEqual(args.workers, 16)
        self.assertEqual(args.timeout, 10.0)
        self.assertEqual(args.max_pages, 0)
        args_off = parser.parse_args(["--no-only-active"])
        self.assertFalse(args_off.only_active)
        args_proxy = parser.parse_args(
            ["--only-active", "--workers", "16", "--timeout", "10", "--proxy", "http://127.0.0.1:7890"]
        )
        self.assertEqual(H.normalize_proxy(args_proxy.proxy), "http://127.0.0.1:7890")
        self.assertIsNone(H.normalize_proxy(""))
        self.assertIsNone(H.normalize_proxy("none"))


if __name__ == "__main__":
    unittest.main()

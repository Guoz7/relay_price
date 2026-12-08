import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import enrich_infra_20k as EI  # noqa: E402
import intel as I  # noqa: E402
import scoring as S  # noqa: E402
import verifications as V  # noqa: E402


class TestMultiSourceEnrichment(unittest.TestCase):
    def test_parse_tokenscanai_excludes_seeds_and_official(self) -> None:
        doc = {
            "data": [
                {
                    "id": "openai",
                    "homepage": "https://openai.com",
                    "total": 500,
                    "raw_pass_rate": 100.0,
                    "seed_score_used": False,
                    "note": "⭐ 官方参照基线",
                    "confidence": "high",
                    "service_status": "active",
                },
                {
                    "id": "seeded",
                    "homepage": "https://seeded.example.com",
                    "total": 100,
                    "raw_pass_rate": 95.0,
                    "seed_score_used": True,
                    "confidence": "high",
                },
                {
                    "id": "tiny",
                    "homepage": "https://tiny.example.com",
                    "total": 2,
                    "raw_pass_rate": 100.0,
                    "seed_score_used": False,
                },
                {
                    "id": "goodrelay",
                    "homepage": "https://api.goodrelay.io",
                    "total": 620,
                    "raw_pass_rate": 99.2,
                    "avg_duration": 420,
                    "seed_score_used": False,
                    "confidence": "high",
                    "confidence_label": "高可信度",
                    "service_status": "active",
                    "health_check": {"endpoint_reachable": True},
                    "last_detection": "2026-12-08T12:00:00",
                },
                {
                    "id": "badrelay",
                    "homepage": "https://badrelay.xyz",
                    "total": 120,
                    "raw_pass_rate": 25.0,
                    "avg_duration": 3100,
                    "seed_score_used": False,
                    "confidence": "medium",
                    "service_status": "offline",
                    "health_check": {"endpoint_reachable": False},
                    "last_detection": "2026-12-08T11:00:00",
                },
            ]
        }
        evs = V.parse_tokenscanai_stats(doc)
        self.assertEqual(len(evs), 2)
        by_dom = {e["domain"]: e for e in evs}
        self.assertEqual(by_dom["api.goodrelay.io"]["verdict"], "verified_live")
        self.assertEqual(by_dom["api.goodrelay.io"]["metrics"]["latency_ms"], 420)
        self.assertEqual(by_dom["api.goodrelay.io"]["source_name"], "tokenscanai")
        self.assertEqual(by_dom["badrelay.xyz"]["verdict"], "downgraded")

    def test_parse_crux_and_best_traffic_rank(self) -> None:
        lines = [
            b"origin,rank\n",
            b"https://www.packyapi.com,50000\n",
            b"https://packyapi.com,10000\n",
            b"https://dmxapi.com,100000\n",
            b"https://unrelated.org,1000\n",
        ]
        res = I.parse_crux_csv_lines(lines, {"packyapi.com", "dmxapi.com"})
        self.assertEqual(res["packyapi.com"], 10000)
        self.assertEqual(res["dmxapi.com"], 100000)
        self.assertNotIn("unrelated.org", res)
        self.assertEqual(S.best_traffic_rank({"crux_rank": 50000, "tranco_rank": 120000}), 50000)
        self.assertIsNone(S.best_traffic_rank({"crux_rank": 1000, "shared_host": "pages.dev"}))

    def test_detect_cdn_and_cloud_distinguishes_cdn_vs_vps(self) -> None:
        cdn, is_cdn = EI.detect_cdn_and_cloud({"asn": 13335, "cnames": []}, {"cf-ray": "abc-HKG"})
        self.assertEqual((cdn, is_cdn), ("Cloudflare", True))
        cdn2, is_cdn2 = EI.detect_cdn_and_cloud(
            {"asn": 45102, "cnames": ["alb-xyz.cn-hongkong.alb.aliyuncsslbintl.com"]},
            {"server": "nginx"},
        )
        self.assertEqual((cdn2, is_cdn2), ("阿里云", False))
        cdn3, is_cdn3 = EI.detect_cdn_and_cloud(
            {"asn": 132203, "cnames": ["foo.eo-edge.dnspod.net"]},
            {},
        )
        self.assertEqual((cdn3, is_cdn3), ("腾讯云 EdgeOne", True))

    def test_parse_relaypulse_chunduai_aisuce_apijiance(self) -> None:
        rp_doc = {
            "groups": [
                {
                    "probe_url": "https://api.testpulse.io",
                    "channel_name": "Claude-Max",
                    "board": "hot",
                    "layers": [
                        {
                            "request_model": "claude-sonnet-5-5",
                            "current_status": {"status": 1, "latency": 1200},
                            "timeline": [{"availability": 100, "latency": 1150}] * 14,
                        }
                    ],
                },
                {
                    "probe_url": "https://api.empty.io",
                    "layers": [{"current_status": {"status": -1, "latency": 0}, "timeline": [{"availability": -1}]}],
                },
            ]
        }
        rp_evs = V.parse_relaypulse_status(rp_doc)
        self.assertEqual(len(rp_evs), 1)
        self.assertEqual(rp_evs[0]["domain"], "api.testpulse.io")
        self.assertEqual(rp_evs[0]["verdict"], "authentic")
        self.assertEqual(rp_evs[0]["metrics"]["latency_ms"], 1150)

        cd_html = '<table><tr><th></th></tr><tr><td>1</td><th scope="row"><a href="/relay/api.koozhan.com">api.koozhan.com</a></th><td>A+</td><td>98.6</td><td>469</td><td class="verdict passed">通过</td><td><time datetime="2026-12-07">2026-12-07</time></td></tr></table>'
        cd_evs = V.parse_chunduai_rank_html(cd_html)
        self.assertEqual(len(cd_evs), 1)
        self.assertEqual(cd_evs[0]["domain"], "api.koozhan.com")
        self.assertEqual(cd_evs[0]["verdict"], "authentic")

        ai_html = '<table><tr><th></th></tr><tr><td>1</td><td><span>Demo</span><span class="host">api.demo.ai</span></td><td>82.5</td><td>78</td><td>85</td><td>95</td><td>4.20秒 · 快</td><td>1.35秒</td><td>gpt-6.1-sol</td><td>前往</td></tr></table>'
        ai_evs = V.parse_aisuce_html(ai_html)
        self.assertEqual(len(ai_evs), 1)
        self.assertEqual(ai_evs[0]["metrics"]["ttft_ms"], 1350)
        self.assertEqual(ai_evs[0]["verdict"], "verified_live")

        aj_doc = {
            "data": {
                "updatedAt": "2026-12-08T00:00:00Z",
                "categories": [
                    {
                        "model": "claude-opus-5-5",
                        "sites": [
                            {"name": "DDS", "group": "CC", "uptime": "99.5%", "fakeRate": "几乎不", "latency": "1.2s", "status": "online", "affiliateUrl": "https://www.ddshub.cc/register?aff=x"}
                        ],
                    }
                ],
            }
        }
        aj_evs = V.parse_apijiance_sites(aj_doc)
        self.assertEqual(len(aj_evs), 1)
        self.assertEqual(aj_evs[0]["domain"], "ddshub.cc")
        self.assertEqual(aj_evs[0]["metrics"]["latency_ms"], 1200)


if __name__ == "__main__":
    unittest.main()

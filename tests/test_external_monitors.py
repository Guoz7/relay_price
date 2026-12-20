"""Offline parser/unit tests for tools/harvest_external_monitors.py."""
from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import collect_postlogin_telemetry as CPT  # noqa: E402
import harvest_external_monitors as H  # noqa: E402
import verifications as V  # noqa: E402


def _flight_scripts(*payloads: str) -> str:
    out = []
    for payload in payloads:
        out.append(
            "<script>self.__next_f.push([1,"
            + json.dumps(payload, ensure_ascii=True)
            + "])</script>"
        )
    return "".join(out)


ZTEST_SITES_HTML = """
<table>
  <tr><th>站点</th><th>状态</th></tr>
  <tr>
    <td class="st-site"><div class="sr-site"><b><a class="sr-link sp-name" href="/site/alpha">Alpha API</a></b>
    <small>alpha.ai · 收录 27 天</small></div></td>
    <td class="st-up"><b class="metric good">98.2%</b></td>
  </tr>
  <tr>
    <td class="st-site"><div class="sr-site"><b><a class="sr-link sp-name" href="/site/beta">Beta API</a></b>
    <small>beta.example.com · 收录 3 天</small></div></td>
  </tr>
  <tr>
    <td class="st-site"><div class="sr-site"><b><a class="sr-link sp-name" href="/site/bad-host">Bad API</a></b>
    <small>not a host · 收录 1 天</small></div></td>
  </tr>
</table>
"""

ZTEST_RANKINGS_HTML = """
<nav>
  <a href="/rankings">模型榜单</a>
  <a href="/rankings/claude-opus-5-5/">Claude Opus 5.5</a>
  <a href="/rankings/deepseek-v4.1-flash-1214/">DeepSeek V4.1 Flash 1214</a>
  <a href="/rankings/claude-opus-5-5/">重复链接</a>
  <a href="/rankings/../escape">bad</a>
</nav>
"""

ZTEST_RANK_HTML = """
<table>
  <tr class="board-row">
    <td class="pos pos-1">01</td>
    <td><div class="provider"><span><a class="provider-name sp-name" href="/site/alpha">Alpha API</a></span>
      <small class="provider-group" title="Claude-Max-cc">Claude-Max-cc</small></div></td>
    <td><span class="auth a">99.5</span></td>
    <td class="r up-col"><span class="metric good">100.0%</span>
      <span class="cells up-cells"><i title="x"></i></span><small class="sub">7 天 99.5%</small></td>
    <td class="r price-paid"><span class="metric">¥0.35<small> / </small>¥1.05</span></td>
    <td class="r"><span class="metric">2.70s</span></td>
  </tr>
  <tr class="board-detail" id="d-binding_alpha" hidden>
    <td colspan="7"><div class="detail-box">
      <div class="facts-mini"><dl><div><dt>7 天在线率</dt><dd>99.5%</dd></div>
      <div><dt>慢时延迟（P95）</dt><dd>5.35s</dd></div>
      <div><dt>数据量</dt><dd>数据一般 · 24 小时 144 次有效检查</dd></div></dl></div>
      <div><h4>接口地址 · 最近检查 2026-12-21 00:28</h4>
        <div class="ep"><code>https://www.alpha.ai</code>
          <button type="button" data-copy="https://www.alpha.ai">复制</button></div>
      </div>
    </div></td>
  </tr>
  <tr class="board-row board-sub folded" data-site-of="site_alpha">
    <td class="pos sub-pos"></td>
    <td><div class="provider same-site"><span class="sub-tag">同站分组</span>
      <small class="provider-group">Backup-Group</small></div></td>
    <td><span class="auth a">97.0</span></td>
    <td class="r up-col"><span class="metric">98.0%</span><small class="sub">7 天 97.0%</small></td>
    <td class="r price-paid"><span class="metric">¥1.00</span></td>
    <td class="r"><span class="metric">850ms</span></td>
  </tr>
  <tr class="board-detail" id="d-binding_sub" hidden>
    <td colspan="8"><div class="detail-box">
      <div class="ep"><code>https://api.beta.example.com/v1</code></div>
      <p>最近检查 2026-12-20 23:05</p>
    </div></td>
  </tr>
  <tr class="board-row">
    <td class="pos pos-3">03</td>
    <td><div class="provider"><span><a class="provider-name sp-name" href="/site/missing">Missing Detail</a></span>
      <small class="provider-group">Default</small></div></td>
    <td><span class="auth a">90.0</span></td>
    <td class="r up-col"><span class="metric">90.0%</span><small class="sub">7 天 90.0%</small></td>
    <td class="r price-paid"><span class="metric">¥0.10</span></td>
    <td class="r"><span class="metric">1.00s</span></td>
  </tr>
  <tr class="board-detail" hidden><td colspan="7"><code>not-a-valid-host</code></td></tr>
  <tr class="board-row">
    <td class="pos pos-4">04</td>
    <td><div class="provider"><span><a class="provider-name sp-name" href="/site/beta">Beta API</a></span>
      <small class="provider-group">Default</small></div></td>
    <td><span class="auth a">88.0</span></td>
    <td class="r up-col"><span class="metric">88.0%</span><small class="sub">7 天 88.0%</small></td>
    <td class="r price-paid"><span class="metric">¥0.20</span></td>
    <td class="r"><span class="metric">4.50s</span></td>
  </tr>
  <tr class="board-detail" hidden><td colspan="7"><div class="detail-box">最近检查 2026-12-21 00:10</div></td></tr>
  <tr class="board-row">
    <td class="pos pos-5">05</td>
    <td><div class="provider"><span><a class="provider-name sp-name" href="/site/no-map">No Map</a></span>
      <small class="provider-group">Default</small></div></td>
    <td><span class="auth a">80.0</span></td>
    <td class="r up-col"><span class="metric">80.0%</span><small class="sub">7 天 80.0%</small></td>
    <td class="r price-paid"><span class="metric">¥0.20</span></td>
    <td class="r"><span class="metric">2.00s</span></td>
  </tr>
  <tr class="board-detail" hidden><td colspan="7"><code>javascript:alert(1)</code></td></tr>
  <tr class="board-row">
    <td class="pos pos-6">06</td>
    <td><div class="provider"><span><a class="provider-name sp-name" href="/site/ip">IP Only</a></span>
      <small class="provider-group">Default</small></div></td>
    <td><span class="auth a">80.0</span></td>
    <td class="r up-col"><span class="metric">80.0%</span><small class="sub">7 天 80.0%</small></td>
    <td class="r price-paid"><span class="metric">¥0.20</span></td>
    <td class="r"><span class="metric">2.00s</span></td>
  </tr>
  <tr class="board-detail" hidden><td colspan="7"><code>http://127.174.158.202:19000</code></td></tr>
</table>
"""


AVAILABILITY_ROWS = [
    {
        "siteId": "101", "siteName": "Alpha Site", "availabilityRate": 98.5,
        "totalRequests": 1000, "latestRequestTime": "2026-12-20T10:00:00.000Z",
    },
    {
        "siteId": "102", "siteName": "BetaSite", "availabilityRate": 44.0,
        "totalRequests": 500, "latestRequestTime": "2026-12-20T10:01:00.000Z",
    },
    {
        "siteId": "103", "siteName": "Multi Site", "availabilityRate": 99.0,
        "totalRequests": 400, "latestRequestTime": "2026-12-20T10:02:00.000Z",
    },
    {
        "siteId": "104", "siteName": "No Bench Site", "availabilityRate": 90.0,
        "totalRequests": 100, "latestRequestTime": "2026-12-20T10:03:00.000Z",
    },
]


def _bench_item(site: str, model: str, url: str, pass_rate: float, tps: float,
                trials: int = 4, tasks: int = 2) -> dict:
    return {
        "config": {
            "configId": f"{site}-{model}",
            "transitCode": site,
            "transitName": site,
            "agentName": "codex",
            "modelName": model,
            "channelName": "OFFICIAL",
            "baseUrlDisplay": url,
            "baseUrlFingerprint": "deadbeef",
        },
        "taskCount": tasks,
        "totalTrials": trials,
        "passedTrials": trials,
        "overallPassRate": pass_rate,
        "averageCostUsd": 0.12,
        "averageOutputTokensPerSecond": tps,
        "averageInputTokens": 1000,
        "averageOutputTokens": 100,
        "averageCacheTokens": 500,
        "priceMultiplier": 1.0,
        "adjustedAverageCostUsd": 0.12,
        "officialRatio": 1.0,
        "costFactorUnavailable": False,
    }


BENCH_CONFIGS = [
    _bench_item("Alpha Site", "claude-opus-5-5", "https://www.alpha.ai/v1", 100, 80.5, 4, 2),
    _bench_item("Alpha Site", "gpt-6.3-astra", "https://alpha.ai/v1", 50, 20.0, 4, 2),
    _bench_item("BetaSite", "gpt-6.3-astra", "https://api.beta.example.com/v1", 75, 30.0, 4, 2),
    _bench_item("Multi Site", "gpt-6.3-astra", "https://a.multi.example.com", 100, 10.0, 2, 1),
    _bench_item("Multi Site", "gpt-6.3-astra", "https://b.multi.example.com", 100, 11.0, 2, 1),
    _bench_item("Invalid Site", "gpt-6.3-astra", "https://localhost/api", 100, 10.0, 2, 1),
    _bench_item("Secret Site", "gpt-6.3-astra", "https://api.sk-buy.com/v1", 100, 10.0, 2, 1),
]

HELPAIO_AVAILABILITY_HTML = (
    _flight_scripts(
        '5:{"initialSummary":{"rows":' + json.dumps(AVAILABILITY_ROWS, ensure_ascii=False) + ',"modelCount":2}}'
    )
    + """
<table>
  <tr><th>站点</th><th>综合可用率</th><th>有效探测</th><th>最新探测</th></tr>
  <tr>
    <th scope="row"><a href="/transit/info/alpha-site">Alpha Site</a></th>
    <td>98.5%</td><td>1,000</td>
    <td><time dateTime="2026-12-20T10:00:00.000Z">2026-12-20 18:00</time></td>
  </tr>
  <tr>
    <th scope="row"><a href="/transit/info/betasite">BetaSite</a></th>
    <td>44.0%</td><td>500</td>
    <td><time dateTime="2026-12-20T10:01:00.000Z">2026-12-20 18:01</time></td>
  </tr>
</table>
"""
)

HELPAIO_BENCH_HTML = (
    _flight_scripts(
        '7c:{"state":{"data":{"configs":'
        + json.dumps(BENCH_CONFIGS, ensure_ascii=False)
        + ',"totalConfigs":6},"dataUpdatedAt":1797783438949}}'
    )
    + """
<table>
  <tr><th>#</th><th>站点</th><th>通过率</th><th>单次花费</th><th>速度 TPS</th><th>缓存率</th></tr>
  <tr>
    <td>01</td>
    <td><div><a href="/transit/info/muze">Muze</a></div>
      <div><span class="font-mono">gpt-6.3-astra</span> · 官方 · <span class="font-mono tabular-nums">2 次</span> · 样本不足</div></td>
    <td><span style="width:100%"></span><span>100<!-- -->%</span></td>
    <td><span>¥0.0318</span></td>
    <td><span style="width:30.658%"></span><span>28.4</span></td>
    <td><span>94.2%</span></td>
  </tr>
  <tr>
    <td>02</td>
    <td><div><a href="/transit/info/sssaicode">SSSAI Code</a></div>
      <div><span class="font-mono">gpt-6.3-astra</span> · 官方 · <span class="font-mono tabular-nums">2 次</span></div></td>
    <td><span>50<!-- -->%</span></td>
    <td><span>¥0.0480</span></td>
    <td><span>22.7</span></td>
    <td><span>94.3%</span></td>
  </tr>
</table>
"""
)

ZUIQUAN_BOOTSTRAP = {
    "status": {
        "1": {"online": True, "ms": 100, "uptime": 99.5, "avgMs": 120,
              "checkedAt": "2026-12-20T16:55:03.880Z"},
        "2": {"online": False, "ms": 10518, "uptime": None, "avgMs": None,
              "checkedAt": "2026-12-20T16:37:25.798Z"},
        "3": {"online": True, "uptime": 100, "avgMs": 200,
              "checkedAt": "2026-12-20T16:00:00Z"},
        "4": {"online": True, "uptime": 50, "avgMs": 300,
              "checkedAt": "2026-12-20T16:00:00Z"},
        "5": {"online": True, "uptime": 90, "avgMs": 400,
              "checkedAt": "2026-12-20T16:00:00Z"},
    },
    "votes": {"1": {"up": 10, "down": 1}},
    "global": {"monitored": 5, "online": 4, "totalChecks": 12345},
}

ZUIQUAN_SEARCH_PAGE_1 = {
    "query": "",
    "mode": "sponsored",
    "results": [
        {"id": 1, "name": "Alpha", "url": "https://alpha.ai/login", "domain": "alpha.ai",
         "description": "sk-synthetic-secret should never be copied", "uptime": "99.5",
         "avg_ms": "228", "online": 1, "checked_at": "2026-12-20 16:55:03.957303"},
        {"id": 2, "name": "Beta", "url": "https://beta.example.com", "domain": "beta.example.com",
         "uptime": "88.0", "avg_ms": "5923", "online": 0,
         "checked_at": "2026-12-20 16:37:25.798000"},
        {"id": 10, "name": "Gamma", "url": "https://gamma.example.net", "domain": "gamma.example.net",
         "uptime": "100.0", "avg_ms": "50", "online": 1,
         "checked_at": "2026-12-20 16:50:00.000000"},
        {"id": 5, "name": "BadHost", "url": "https://bad host", "domain": "bad host!!",
         "uptime": "10", "avg_ms": "1", "online": 1, "checked_at": "2026-12-20 16:00:00"},
        {"id": 6, "name": "SecretHost", "url": "https://api.sk-buy.com/v1",
         "domain": "api.sk-buy.com", "uptime": "99", "avg_ms": "2", "online": 1,
         "checked_at": "2026-12-20 16:00:00"},
    ],
}

ZUIQUAN_SEARCH_PAGE_2 = {
    "query": "",
    "mode": "sponsored",
    "results": [
        {"id": 7, "name": "Delta", "url": "https://delta.example.org", "domain": "delta.example.org",
         "uptime": "97.25", "avg_ms": "333", "online": 1,
         "checked_at": "2026-12-20 16:45:00.000000"},
        {"id": 1, "name": "Alpha", "url": "https://alpha.ai/login", "domain": "alpha.ai",
         "uptime": "99.5", "avg_ms": "228", "online": 1,
         "checked_at": "2026-12-20 16:55:03.957303"},
    ],
}

ZUIQUAN_DIRECTORY_HTML = (
    _flight_scripts(
        '3a:["$","$L4c",null,{"sites":'
        + json.dumps([
            {"id": 1, "domain": "alpha.ai", "name": "Alpha", "logo": "https://example.com/x.png"},
            {"id": 2, "domain": "beta.example.com", "name": "Beta"},
            {"id": 3, "domain": "api.sk-buy.com", "name": "SecretHost"},
            {"id": 4, "domain": "bad..host", "name": "Bad"},
        ], ensure_ascii=False)
        + '}]'
    )
)

STATION_KEYS = {"online", "uptime", "avgMs", "checkedAt", "source", "scope"}


class ZtestParserTests(unittest.TestCase):
    def test_parse_sites_and_ranking_links(self):
        sites = H.parse_ztest_sites(ZTEST_SITES_HTML)
        self.assertEqual(sites, {"alpha": "alpha.ai", "beta": "beta.example.com"})
        slugs = H.parse_ztest_rankings_links(ZTEST_RANKINGS_HTML)
        self.assertEqual(slugs, ["claude-opus-5-5", "deepseek-v4.1-flash-1214"])

    def test_parse_ranking_rows_and_filter_invalid_hosts(self):
        sites = H.parse_ztest_sites(ZTEST_SITES_HTML)
        events = H.parse_ztest_ranking_html(
            ZTEST_RANK_HTML, "claude-opus-5-5", sites_map=sites,
            observed_at="2026-12-20T16:30:00Z",
        )
        by_key = {(e["domain"], e["group"]): e for e in events}
        self.assertEqual(len(events), 3)
        self.assertIn(("alpha.ai", "Claude-Max-cc"), by_key)
        self.assertIn(("api.beta.example.com", "Backup-Group"), by_key)
        self.assertIn(("beta.example.com", "Default"), by_key)
        # Missing detail, invalid host, javascript: and IP:port rows must all be dropped.
        domains = {e["domain"] for e in events}
        self.assertNotIn("missing", domains)
        self.assertNotIn("no-map", domains)
        self.assertNotIn("127.174.158.202", domains)
        self.assertTrue(all(" " not in d and "/" not in d for d in domains))

        ev = by_key[("alpha.ai", "Claude-Max-cc")]
        self.assertEqual(set(ev), H.EVENT_KEYS)
        self.assertEqual(ev["model"], "claude-opus-5-5")
        self.assertEqual(ev["verdict"], "verified_live")
        self.assertEqual(ev["source_type"], "external_attestation")
        self.assertEqual(ev["source_name"], "ztest")
        self.assertEqual(ev["tier"], "external_ztest")
        self.assertEqual(ev["verified_at"], "2026-12-20T16:28:00+00:00")
        self.assertEqual(ev["metrics"]["uptime_7d"], 99.5)
        self.assertEqual(ev["metrics"]["latency_ms"], 2700)
        self.assertEqual(ev["metrics"]["score"], 99.5)
        self.assertEqual(ev["metrics"]["p95_latency_ms"], 5350)
        self.assertEqual(ev["metrics"]["samples_24h"], 144)
        self.assertEqual(ev["proof_url"], "https://ztest.ai/rankings/claude-opus-5-5/")

        sub = by_key[("api.beta.example.com", "Backup-Group")]
        self.assertEqual(sub["metrics"]["latency_ms"], 850)
        self.assertEqual(sub["metrics"]["uptime_7d"], 97.0)
        self.assertEqual(sub["verified_at"], "2026-12-20T15:05:00+00:00")

        fallback = by_key[("beta.example.com", "Default")]
        self.assertEqual(fallback["metrics"]["latency_ms"], 4500)
        self.assertNotIn("p95_latency_ms", fallback["metrics"])

        for event in events:
            CPT.checked_json(event)
            self.assertLessEqual(len(event["event_id"]), 16)
            self.assertNotIn("sk-", json.dumps(event, ensure_ascii=False).lower())

    def test_ztest_harvest_isolates_page_failures(self):
        rankings = ZTEST_RANKINGS_HTML.encode("utf-8")
        sites = ZTEST_SITES_HTML.encode("utf-8")
        rank = ZTEST_RANK_HTML.encode("utf-8")

        def fake_fetch(url, *args, **kwargs):
            if url == H.ZTEST_RANKINGS_URL:
                return 200, rankings, None
            if url == H.ZTEST_SITES_URL:
                return 200, sites, None
            if "claude-opus-5-5" in url:
                return 200, rank, None
            return 503, b"", "HTTP 503"

        with mock.patch.object(H, "fetch_retry", side_effect=fake_fetch):
            res = H.harvest_ztest("test-ua", timeout=1.0)
        self.assertTrue(res["ok"])
        self.assertEqual(res["ranking_models"], 2)
        self.assertEqual(res["pages_ok"], 1)
        self.assertEqual(res["pages_failed"], 1)
        self.assertEqual(len(res["events"]), 3)
        self.assertTrue(any("deepseek-v4.1-flash-1214" in e for e in res["errors"]))


class HelpaioParserTests(unittest.TestCase):
    def test_parse_availability_json_and_html(self):
        rows_json = H.parse_helpaio_availability_json(HELPAIO_AVAILABILITY_HTML)
        self.assertEqual(len(rows_json), 4)
        self.assertEqual(rows_json[0]["site_name"], "Alpha Site")
        self.assertEqual(rows_json[0]["uptime_24h"], 98.5)
        self.assertEqual(rows_json[0]["samples"], 1000)
        self.assertEqual(rows_json[0]["checked_at"], "2026-12-20T10:00:00+00:00")

        rows_html = H.parse_helpaio_availability_html(HELPAIO_AVAILABILITY_HTML)
        self.assertEqual(len(rows_html), 2)
        self.assertEqual(rows_html[0]["slug"], "alpha-site")
        self.assertEqual(rows_html[1]["uptime_24h"], 44.0)
        self.assertEqual(rows_html[1]["samples"], 500)

        merged = H.merge_helpaio_availability(rows_json, rows_html)
        by_name = {r["site_name"]: r for r in merged}
        self.assertEqual(by_name["Alpha Site"]["slug"], "alpha-site")
        self.assertEqual(by_name["No Bench Site"]["uptime_24h"], 90.0)

    def test_parse_bench_json_and_html(self):
        bench = H.parse_helpaio_bench_json(HELPAIO_BENCH_HTML)
        # localhost and sk- host rows are rejected by host/output hygiene.
        self.assertEqual(len(bench), 5)
        domains = {r["domain"] for r in bench}
        self.assertIn("alpha.ai", domains)
        self.assertIn("api.beta.example.com", domains)
        self.assertNotIn("localhost", domains)
        self.assertNotIn("api.sk-buy.com", domains)
        first = bench[0]
        self.assertEqual(first["model"], "claude-opus-5-5")
        self.assertEqual(first["pass_rate"], 1.0)
        self.assertEqual(first["tps"], 80.5)
        self.assertEqual(first["samples"], 4)
        self.assertEqual(first["tasks"], 2)
        self.assertEqual(
            H._helpaio_bench_updated_at(HELPAIO_BENCH_HTML),
            "2026-12-20T16:17:18+00:00",
        )

        html_rows = H.parse_helpaio_bench_html(HELPAIO_BENCH_HTML)
        self.assertEqual(len(html_rows), 2)
        self.assertEqual(html_rows[0]["transit_name"], "Muze")
        self.assertEqual(html_rows[0]["model"], "gpt-6.3-astra")
        self.assertEqual(html_rows[0]["pass_rate"], 1.0)
        self.assertEqual(html_rows[0]["tps"], 28.4)
        self.assertEqual(html_rows[0]["samples"], 2)
        self.assertEqual(html_rows[0]["cache_rate"], 0.942)
        self.assertEqual(html_rows[1]["pass_rate"], 0.5)

    def test_build_events_joins_availability_and_filters_ambiguous_station(self):
        avail = H.merge_helpaio_availability(
            H.parse_helpaio_availability_json(HELPAIO_AVAILABILITY_HTML),
            H.parse_helpaio_availability_html(HELPAIO_AVAILABILITY_HTML),
        )
        bench = H.parse_helpaio_bench_json(HELPAIO_BENCH_HTML)
        events = H.build_helpaio_events(bench, avail, observed_at="2026-12-20T16:30:00Z")
        model_events = {(e["domain"], e["model"]): e for e in events if e["model"]}
        station_events = {e["domain"]: e for e in events if not e["model"]}

        alpha_ev = model_events[("alpha.ai", "claude-opus-5-5")]
        self.assertEqual(set(alpha_ev), H.EVENT_KEYS)
        self.assertEqual(alpha_ev["verdict"], "verified_live")
        self.assertEqual(alpha_ev["source_type"], "external_attestation")
        self.assertEqual(alpha_ev["source_name"], "helpaio")
        self.assertEqual(alpha_ev["tier"], "external_helpaio")
        self.assertEqual(alpha_ev["metrics"]["pass_rate"], 1.0)
        self.assertEqual(alpha_ev["metrics"]["tps"], 80.5)
        self.assertEqual(alpha_ev["metrics"]["uptime_24h"], 98.5)
        self.assertEqual(alpha_ev["metrics"]["samples"], 4)
        self.assertEqual(alpha_ev["metrics"]["effective_probes"], 1000)
        self.assertEqual(alpha_ev["verified_at"], "2026-12-20T10:00:00+00:00")
        self.assertEqual(alpha_ev["proof_url"], H.HELPAIO_BENCH_URL)

        self.assertEqual(model_events[("alpha.ai", "gpt-6.3-astra")]["verdict"], "downgraded")
        self.assertEqual(model_events[("api.beta.example.com", "gpt-6.3-astra")]["verdict"], "downgraded")
        self.assertEqual(H._helpaio_verdict(0.75, 80.0), "suspect")
        self.assertEqual(H._helpaio_verdict(0.95, 95.0), "verified_live")

        self.assertEqual(set(station_events), {"alpha.ai", "api.beta.example.com"})
        self.assertNotIn("a.multi.example.com", station_events)
        self.assertNotIn("b.multi.example.com", station_events)
        self.assertEqual(station_events["alpha.ai"]["metrics"]["uptime_24h"], 98.5)
        self.assertEqual(station_events["alpha.ai"]["metrics"]["samples"], 1000)
        self.assertEqual(station_events["api.beta.example.com"]["verdict"], "downgraded")

        for event in events:
            CPT.checked_json(event)
            raw = json.dumps(event, ensure_ascii=False)
            self.assertIsNone(CPT.SECRET_RE.search(raw))
        # 5 valid bench rows (Multi has two domains) + 2 unambiguous station rows.
        self.assertEqual(len(model_events), 5)
        self.assertEqual(len(events), 7)


class ZuiquanParserTests(unittest.TestCase):
    def test_parse_bootstrap_search_and_directory(self):
        status_map = H.parse_zuiquan_bootstrap(ZUIQUAN_BOOTSTRAP)
        self.assertEqual(len(status_map), 5)
        self.assertEqual(status_map["1"]["uptime"], 99.5)
        self.assertEqual(status_map["1"]["checkedAt"], "2026-12-20T16:55:03+00:00")
        self.assertIsNone(status_map["2"]["uptime"])
        self.assertIs(status_map["2"]["online"], False)

        rows1 = H.parse_zuiquan_search_page(ZUIQUAN_SEARCH_PAGE_1)
        ids1 = {r["id"] for r in rows1}
        self.assertEqual(ids1, {"1", "2", "10"})  # bad host and sk- host filtered
        alpha = rows1[0]
        self.assertEqual(alpha["domain"], "alpha.ai")
        self.assertIs(alpha["online"], True)
        self.assertEqual(alpha["uptime"], 99.5)
        self.assertEqual(alpha["avgMs"], 228.0)
        self.assertEqual(alpha["checkedAt"], "2026-12-20T16:55:03+00:00")
        self.assertNotIn("description", alpha)
        self.assertIsNone(CPT.SECRET_RE.search(json.dumps(rows1, ensure_ascii=False)))

        directory = H.parse_zuiquan_site_directory_html(ZUIQUAN_DIRECTORY_HTML)
        self.assertEqual(directory, {"1": "alpha.ai", "2": "beta.example.com"})

    def test_merge_pagination_and_station_scope_isolation(self):
        status_map = H.parse_zuiquan_bootstrap(ZUIQUAN_BOOTSTRAP)
        rows = H.parse_zuiquan_search_page(ZUIQUAN_SEARCH_PAGE_1) + H.parse_zuiquan_search_page(ZUIQUAN_SEARCH_PAGE_2)
        directory = H.parse_zuiquan_site_directory_html(ZUIQUAN_DIRECTORY_HTML)
        id_to_domain = dict(directory)
        for row in rows:
            id_to_domain.setdefault(row["id"], row["domain"])
        monitors = H.merge_zuiquan_monitors(status_map, id_to_domain, rows)

        self.assertEqual(set(monitors), {
            "alpha.ai", "beta.example.com", "gamma.example.net", "delta.example.org",
        })
        alpha = monitors["alpha.ai"]
        # Exact station_external shape only; no event/model/verdict leakage.
        self.assertEqual(set(alpha), STATION_KEYS)
        self.assertEqual(alpha["source"], "zuiquanapi")
        self.assertEqual(alpha["scope"], "station_external")
        self.assertIs(alpha["online"], True)
        self.assertEqual(alpha["uptime"], 99.5)
        self.assertEqual(alpha["avgMs"], 120.0)  # bootstrap wins over search 228
        self.assertEqual(alpha["checkedAt"], "2026-12-20T16:55:03+00:00")

        beta = monitors["beta.example.com"]
        self.assertIs(beta["online"], False)
        self.assertEqual(beta["uptime"], 88.0)  # fallback to search value
        self.assertEqual(beta["avgMs"], 5923.0)
        self.assertEqual(beta["checkedAt"], "2026-12-20T16:37:25+00:00")

        gamma = monitors["gamma.example.net"]  # search-only id
        self.assertEqual(gamma["uptime"], 100.0)
        self.assertEqual(gamma["avgMs"], 50.0)
        self.assertEqual(gamma["checkedAt"], "2026-12-20T16:50:00+00:00")
        self.assertIn("delta.example.org", monitors)

        for dom, entry in monitors.items():
            self.assertEqual(entry["scope"], "station_external")
            self.assertEqual(entry["source"], "zuiquanapi")
            self.assertNotIn("model", entry)
            self.assertNotIn("verdict", entry)
            self.assertNotIn("source_type", entry)
            self.assertEqual(entry["scope"], "station_external")
            self.assertTrue(V._is_valid_host(dom))
        raw = CPT.checked_json({"source": "zuiquanapi", "scope": "station_external", "monitors": monitors})
        self.assertIsNone(CPT.SECRET_RE.search(raw))
        self.assertNotIn("sk-", raw.lower())

    def test_harvest_pagination_stops_on_repeated_page(self):
        calls: list[str] = []

        def fake_fetch(url, *args, **kwargs):
            calls.append(url)
            if url == H.ZUIQUAN_BOOTSTRAP_URL:
                return 200, json.dumps(ZUIQUAN_BOOTSTRAP).encode("utf-8"), None
            if url == H.ZUIQUAN_HOME_URL:
                return 200, ZUIQUAN_DIRECTORY_HTML.encode("utf-8"), None
            if "page=1" in url:
                return 200, json.dumps(ZUIQUAN_SEARCH_PAGE_1).encode("utf-8"), None
            if "page=2" in url:
                return 200, json.dumps(ZUIQUAN_SEARCH_PAGE_2).encode("utf-8"), None
            # page=3 repeats page=2 -> loop must break instead of crawling to max_pages.
            return 200, json.dumps(ZUIQUAN_SEARCH_PAGE_2).encode("utf-8"), None

        with mock.patch.object(H, "fetch_retry", side_effect=fake_fetch):
            res = H.harvest_zuiquanapi("test-ua", timeout=1.0, max_pages=60, delay=0.0)
        self.assertTrue(res["ok"])
        self.assertEqual(res["search_pages_ok"], 2)
        self.assertEqual(len(res["monitors_map"]), 4)
        self.assertEqual(sum(1 for u in calls if "/api/search" in u), 3)
        self.assertNotIn("events", res)
        self.assertTrue(all(m["scope"] == "station_external" for m in res["monitors_map"].values()))


class OutputGuardAndCliTests(unittest.TestCase):
    def test_secret_re_and_checked_json_guard(self):
        self.assertTrue(CPT.SECRET_RE.search("sk-synthetic"))
        with self.assertRaises(ValueError):
            CPT.checked_json({"leak": "sk-synthetic-key"})
        with self.assertRaises(ValueError):
            CPT.checked_json({"leak": "bearer abcdef"})
        self.assertEqual(H.valid_domain("alpha.ai"), "alpha.ai")
        self.assertEqual(H.valid_domain("https://www.alpha.ai/v1"), "alpha.ai")
        # Real domain matching the sk- secret rule is excluded so checked_json cannot fail.
        self.assertEqual(H.valid_domain("api.sk-buy.com"), "")
        self.assertEqual(H.valid_domain("localhost"), "")
        self.assertEqual(H.valid_domain("127.0.0.1"), "")

    def test_main_only_zuiquanapi_never_writes_events(self):
        mon_map = {
            "alpha.ai": {
                "online": True, "uptime": 99.5, "avgMs": 120.0,
                "checkedAt": "2026-12-20T16:55:03+00:00",
                "source": "zuiquanapi", "scope": "station_external",
            }
        }
        fake = {
            "source": "zuiquanapi", "ok": True, "http_code": 200, "errors": [],
            "monitors_map": mon_map, "monitors": 1,
        }
        with tempfile.TemporaryDirectory() as td:
            ev_path = Path(td) / "events.jsonl"
            mon_path = Path(td) / "monitors.json"
            buf = io.StringIO()
            with mock.patch.object(H, "harvest_zuiquanapi", return_value=fake), \
                    mock.patch.object(H, "harvest_ztest") as mz, \
                    mock.patch.object(H, "harvest_helpaio") as mh, \
                    redirect_stdout(buf):
                rc = H.main([
                    "--only", "zuiquanapi",
                    "--out-events", str(ev_path),
                    "--out-monitors", str(mon_path),
                ])
            self.assertEqual(rc, 0)
            self.assertFalse(ev_path.exists())
            self.assertTrue(mon_path.exists())
            mz.assert_not_called()
            mh.assert_not_called()
            doc = json.loads(mon_path.read_text(encoding="utf-8"))
            self.assertEqual(doc["source"], "zuiquanapi")
            self.assertEqual(doc["scope"], "station_external")
            self.assertEqual(doc["count"], 1)
            self.assertEqual(set(doc["monitors"]["alpha.ai"]), STATION_KEYS)
            self.assertNotIn("events", doc)
            self.assertIsNone(CPT.SECRET_RE.search(mon_path.read_text(encoding="utf-8")))

    def test_main_isolates_source_failure_and_writes_valid_events(self):
        ev = V.make_event(
            domain="alpha.ai", model="claude-opus-5-5", group="Claude-Max-cc",
            verdict="verified_live", source_type="external_attestation",
            source_name="ztest", verified_at="2026-12-20T16:28:00Z",
            tier="external_ztest", summary="Ztest 模型榜实测",
            metrics={"uptime_7d": 99.5, "latency_ms": 2700, "score": 99.5},
            proof_url="https://ztest.ai/rankings/claude-opus-5-5/",
        )
        helpaio_res = {
            "source": "helpaio", "ok": True, "http_code": 200, "errors": [],
            "events": [ev], "availability_rows": 1, "bench_rows": 1,
        }
        zuiquan_res = {
            "source": "zuiquanapi", "ok": True, "http_code": 200, "errors": [],
            "monitors_map": {}, "monitors": 0,
        }
        with tempfile.TemporaryDirectory() as td:
            ev_path = Path(td) / "events.jsonl"
            buf = io.StringIO()
            with mock.patch.object(H, "harvest_ztest", side_effect=RuntimeError("boom")), \
                    mock.patch.object(H, "harvest_helpaio", return_value=helpaio_res), \
                    mock.patch.object(H, "harvest_zuiquanapi", return_value=zuiquan_res), \
                    redirect_stdout(buf):
                rc = H.main(["--only", "all", "--out-events", str(ev_path)])
            out = buf.getvalue()
            self.assertEqual(rc, 0)
            self.assertIn("[ztest]", out)
            self.assertIn("RuntimeError: boom", out)
            self.assertIn("[helpaio] ok=True", out)
            self.assertTrue(ev_path.exists())
            lines = [ln for ln in ev_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
            self.assertEqual(len(lines), 1)
            parsed = json.loads(lines[0])
            self.assertEqual(set(parsed), H.EVENT_KEYS)
            self.assertEqual(parsed["source_name"], "ztest")
            self.assertIsNone(CPT.SECRET_RE.search(lines[0]))

    def test_all_sources_fail_returns_nonzero_and_creates_no_files(self):
        with tempfile.TemporaryDirectory() as td:
            ev_path = Path(td) / "events.jsonl"
            mon_path = Path(td) / "monitors.json"
            buf = io.StringIO()
            with mock.patch.object(H, "harvest_ztest", return_value={"source": "ztest", "ok": False, "http_code": 503, "error": "HTTP 503", "events": [], "errors": []}), \
                    mock.patch.object(H, "harvest_helpaio", return_value={"source": "helpaio", "ok": False, "http_code": None, "error": "TimeoutError", "events": [], "errors": []}), \
                    mock.patch.object(H, "harvest_zuiquanapi", return_value={"source": "zuiquanapi", "ok": False, "http_code": 404, "error": "HTTP 404", "monitors_map": {}, "errors": []}), \
                    redirect_stdout(buf):
                rc = H.main([
                    "--only", "all", "--out-events", str(ev_path), "--out-monitors", str(mon_path),
                ])
            self.assertEqual(rc, 1)
            self.assertFalse(ev_path.exists())
            self.assertFalse(mon_path.exists())
            out = buf.getvalue()
            self.assertIn("[ztest] ok=False http_code=503 error=HTTP 503", out)
            self.assertIn("[helpaio] ok=False http_code=None error=TimeoutError", out)
            self.assertIn("[zuiquanapi] ok=False http_code=404 error=HTTP 404", out)


if __name__ == "__main__":
    unittest.main()

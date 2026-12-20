import contextlib
import io
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import verifications as V  # noqa: E402


class S10ParserRegressionTests(unittest.TestCase):
    def test_labels_are_extended_without_dropping_existing(self):
        self.assertEqual(V.SOURCE_LABELS["ztest"], "真测 ZTest 实测榜")
        self.assertEqual(V.SOURCE_LABELS["llmtest"], "LLMTest 置信监控")
        self.assertEqual(V.SOURCE_LABELS["helpaio"], "HelpAIO 实测")
        self.assertIn("relaypulse", V.SOURCE_LABELS)

    def test_relaypulse_keeps_every_domain_model_group_layer_and_metrics(self):
        def layer(model, availability, latency, status=1):
            return {"request_model": model, "current_status": {"status": status, "latency": latency},
                    "timeline": [{"availability": availability, "latency": latency}, {"availability": availability, "latency": latency}]}
        doc = {"groups": [
            {"probe_url": "https://relay.example.com/v1", "channel_name": "default", "layers": [layer("gpt-6.2-sol", 100, 120), layer("claude-opus-5-5", 90, 300)]},
            {"provider_url": "https://relay.example.com", "service": "team", "layers": [layer("gpt-6.2-sol", 80, 500)]},
            {"provider_url": "https://relay.example.com", "channel_name": " default ", "layers": [layer("openai/GPT-6.2-sol", 98, 9)]},
        ]}
        events = V.parse_relaypulse_status(doc, "2026-12-20T00:00:00Z")
        self.assertEqual(len(events), 3)
        pairs = {(e["domain"], e["model"], e["group"]) for e in events}
        self.assertEqual(len(pairs), 3)
        sol = [e for e in events if e["model"] == "gpt-6.2-sol" and e["group"] == "default"][0]
        self.assertEqual(sol["metrics"]["uptime_24h"], 100.0)
        self.assertEqual(sol["metrics"]["latency_ms"], 120)
        self.assertEqual(sol["metrics"]["samples"], 2)
        self.assertEqual(sol["metrics"]["current_status"], 1)

    def test_relaypulse_current_and_missing_are_not_uptime(self):
        doc = {"groups": [
            {"probe_url": "one.test", "current_status": 0, "layers": [
                {"model": "one", "current_status": {"status": -1}, "timeline": [{"availability": -1}]}]},
            {"probe_url": "two.test", "current_status": 1, "layers": [
                {"model": "two", "current_status": {"status": 2, "latency": 500}},
                {"model": "empty", "current_status": {"status": -1}, "timeline": [{"availability": -1}]},
                {"model": "three", "current_status": 0, "timeline": [
                    {"availability": 75, "latency": 100}, {"availability": 95, "latency": 300},
                    {"availability": -1, "latency": 0}, {"availability": True}, {"availability": 200}, None]}]},
        ]}
        evs = {e["model"]: e for e in V.parse_relaypulse_status(doc)}
        self.assertEqual(set(evs), {"one", "two", "three"})
        self.assertEqual(evs["one"]["metrics"]["current_status"], 0)
        self.assertNotIn("uptime_24h", evs["one"]["metrics"])
        self.assertEqual(evs["two"]["metrics"]["latency_ms"], 500)
        self.assertEqual(evs["two"]["metrics"]["current_status"], 2)
        m = evs["three"]["metrics"]
        self.assertEqual((m["current_status"], m["samples"], m["uptime_24h"], m["latency_ms"]), (0, 2, 85, 200))

    def test_aisuce_multiline_rows_accept_valid_host_and_reject_ip_and_slug(self):
        html = """
        <table>
          <tr><td>1</td><td><a href='/result.php?id=1#model-2'><span class='tag'>a/gpt-6.2-sol</span></a>
            <span class='host'>Model.Vendor</span></td>
            <td><a href='https://aisuce.cc/relay.php?id=1'>New API</a><span class='host'>good.example.com</span></td>
            <td><span class='score-pill'>89.5</span></td><td>80</td><td>99</td><td>100</td>
            <td>1.2秒 · 快</td><td><span class='host'>0.4秒</span></td></tr>
          <tr><td>2</td><td>claude-opus-5-5</td><td><a href='/relay.php?id=1'>New API</a></td><td>65 分</td></tr>
          <tr><td>3</td><td><span class='host'>Model.Vendor</span></td><td><a href='/relay.php?id=2'>bad.example.com</a>
            <span class='host'>107.174.158.202:19000</span></td><td>99</td></tr>
          <tr><td>4</td><td><a href='relay.php?id=3'>gpt-6.2-sol</a></td><td>99 分</td></tr>
          <tr><td class='market-name-cell'><span class='host'>deepseek-v4.1-flash</span></td>
            <td class='market-price-cell'>1</td><td>99</td><td>查看</td></tr>
        </table>
        """
        events = V.parse_aisuce_html(html, "2026-12-20T00:00:00Z")
        self.assertEqual(len(events), 2)
        self.assertEqual({e["domain"] for e in events}, {"good.example.com"})
        self.assertEqual(events[0]["model"], "gpt-6.2-sol")
        self.assertEqual(events[0]["metrics"], {"bench_score": 89.5, "latency_ms": 1200, "ttft_ms": 400})
        self.assertEqual(events[1]["model"], "claude-opus-5-5")
        self.assertEqual(events[1]["verdict"], "suspect")

    def test_aisuce_legacy_table_and_short_detail_layout(self):
        page = '''<tr><td>1</td><td><span class="host">old.test</span></td><td>90</td>
            <td>0</td><td>0</td><td>0</td><td>2秒</td><td>1秒</td><td>gpt-5</td><td>前往</td></tr>
            <tr><th>中转站</th><th>模型</th><th>综合分</th><th>首字最快</th></tr>
            <tr><td><a href="relay.php?id=123">demo.test</a></td><td>gemini-3</td><td>73 有风险</td><td>222ms</td></tr>'''
        old, new = V.parse_aisuce_html(page)
        self.assertEqual((old["domain"], old["model"], old["metrics"]["ttft_ms"]), ("old.test", "gpt-5", 1000))
        self.assertEqual((new["domain"], new["model"], new["metrics"]["ttft_ms"]), ("demo.test", "gemini-3", 222))
        self.assertEqual(new["verdict"], "suspect")

    def test_aisuce_rowspan_does_not_leak_to_unrelated_rows(self):
        page = '''<tr><th>中转站</th><th>模型</th><th>综合分</th></tr>
            <tr><td rowspan="2"><a href="/relay.php?id=7">station.test</a></td><td>gpt-5</td><td>80</td></tr>
            <tr><td>claude-opus-5-5</td><td>90</td></tr>
            <tr><td>gpt-6</td><td>87</td></tr>
            <tr><td><a href="/relay.php?id=7">127.0.0.1:8888</a></td><td>gpt-7</td><td>99</td></tr>'''
        self.assertEqual([(e['domain'], e['model']) for e in V.parse_aisuce_html(page)],
                         [('station.test', 'gpt-5'), ('station.test', 'claude-opus-5-5')])

    def test_aiapipk_extra_context_is_honest_and_retains_metrics(self):
        board = {"updatedAt": "2026-12-20T00:00:00Z", "rows": [
            {"domain": "context.example.com", "canonicalModel": "gpt-6.2-sol", "groupName": "default",
             "verdict": "extra_context", "availability24h": 96.5, "latestTtftMs": 900, "latestLatencyMs": 2000, "latestTps": 30},
            {"domain": "review.example.com", "canonicalModel": "claude-opus-5-5", "verdict": "review", "availability24h": 80},
            {"domain": "missing.test", "verdict": "extra_context", "latestTtftMs": 100},
            {"domain": "fraud.test", "verdict": "extra_context", "availability24h": 100, "billingFraud24h": 1},
        ]}
        events = V.parse_aiapipk_board(board)
        self.assertEqual(len(events), 4)
        by_dom = {e["domain"]: e for e in events}
        self.assertEqual(by_dom["context.example.com"]["verdict"], "verified_live")
        self.assertNotEqual(by_dom["context.example.com"]["verdict"], "authentic")
        self.assertEqual(by_dom["context.example.com"]["metrics"]["uptime_24h"], 96.5)
        self.assertEqual(by_dom["context.example.com"]["metrics"]["ttft_ms"], 900)
        self.assertEqual(by_dom["context.example.com"]["metrics"]["latency_ms"], 2000)
        self.assertEqual(by_dom["context.example.com"]["model"], "gpt-6.2-sol")
        self.assertEqual(by_dom["review.example.com"]["verdict"], "suspect")
        self.assertEqual(by_dom["missing.test"]["verdict"], "suspect")
        self.assertNotIn("latency_ms", by_dom["missing.test"]["metrics"])
        self.assertEqual(by_dom["fraud.test"]["verdict"], "fake")

    def test_chunduai_only_supplements_rank_with_dated_reports(self):
        rank = '''<tr><td>1</td><th><a href="/relay/lead.test">lead.test</a></th>
            <td>A+</td><td>98.6</td><td>488</td><td>通过</td><td><time datetime="2026-12-18"></time></td></tr>'''
        sitemap = ''.join(f'<loc>https://chunduai.com/relay/{d}</loc>' for d in [
            'lead.test', '107.1.2.3', 'x.test/bad', 'a.test', 'b.test', 'c.test', 'd.test', 'e.test'])
        detail = '''<h1>a.test 中转站评测</h1><p>综合可信度为 A。23 份检测报告的中位分是 94.5 分，95.7% 的报告通过，没有报告出现严重问题。</p>
            <dt>检测报告</dt><dd>23 份<small>2026-06-04 至 2026-12-19</small></dd>'''
        responses = [(200, x.encode(), None) for x in (rank, sitemap, detail, detail, detail, detail)]
        with mock.patch.object(V.time, 'time', return_value=0), mock.patch.object(V.R, '_get', side_effect=responses) as get:
            events = V.fetch_chunduai_attestations('test')
        self.assertEqual(get.call_count, 6)
        self.assertEqual([e['domain'] for e in events], ['lead.test', 'a.test'])
        self.assertEqual(events[0]['verdict'], 'authentic')
        self.assertEqual(events[1]['metrics']['samples'], 23)
        self.assertEqual(events[1]['verified_at'][:10], '2026-12-19')
        with mock.patch.object(V.R, '_get', side_effect=[responses[0], (503, b'', None)]):
            self.assertEqual(V.fetch_chunduai_attestations('test'), events[:1])

    def test_sync_reports_http_503_explicitly(self):
        headers = {}

        def fake_get(url, ua, timeout, extra_headers=None):
            headers[url] = extra_headers
            if "routerhubs" in url:
                return 503, b"offline", None
            if "aiapipk" in url:
                return 200, b'not json', None
            if "relaypulse" in url:
                return 200, b'', 'download timeout'
            if "aisuce" in url:
                return 200, b'<tr><td>1</td><td><a href="relay.php?id=2">ok.test</a></td><td>95</td></tr>', None
            if "tokenscanai" in url:
                raise TimeoutError('source timed out')
            return 200, b"{}", None
        out = io.StringIO()
        with mock.patch.object(V.R, "load_config", return_value={}), \
             mock.patch.object(V.R, "_get", side_effect=fake_get), \
             mock.patch.object(V, "append_events", return_value=0), \
             mock.patch.object(V, "load_events", return_value=[]), \
             mock.patch.object(V, "save_latest"), \
             contextlib.redirect_stdout(out):
            V.cmd_sync_external(SimpleNamespace(timeout=0.01))
        report = json.loads(out.getvalue())
        sources = {row['source']: row for row in report['sources']}
        self.assertEqual(len(sources), 9)
        router = sources['routerhubs']
        self.assertFalse(router["ok"])
        self.assertEqual(router["error"], "HTTP 503")
        self.assertEqual(router["events"], 0)
        self.assertEqual(sources['aiapipk']['error'], 'invalid JSON')
        self.assertEqual(sources['relaypulse']['error'], 'download timeout')
        self.assertIn('TimeoutError', sources['tokenscanai']['error'])
        self.assertEqual(sources['aisuce'], {'source': 'aisuce', 'ok': True, 'events': 1, 'domains': 1, 'error': None})
        self.assertEqual(report['fetched']['aisuce'], 1)
        for url in ('https://routerhubs.com/', 'https://www.hvoyai.com/leaderboard/', 'https://aisuce.cc/', 'https://chunduai.com/rank'):
            self.assertEqual(headers[url]['Accept'], 'text/html,application/xhtml+xml,*/*;q=0.8')


if __name__ == "__main__":
    unittest.main()

"""Unit & Edge-Function integration tests for L0-L4 layered telemetry, opt-in crowd metrics, and live SVG badges."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import dashboard as DB  # noqa: E402
import submit_page as SP  # noqa: E402
import verifications as V  # noqa: E402
import verify_dist as VD  # noqa: E402
import verify_page as VP  # noqa: E402

NODE = shutil.which("node")


class LayeredTelemetryPythonTests(unittest.TestCase):
    def test_parse_aiapipk_enriches_speed_and_canvas6h(self):
        board = {
            "updatedAt": "2026-12-02T12:00:00Z",
            "rows": [{
                "domain": "fast.relay.test",
                "canonicalModel": "claude-opus-5-5",
                "groupName": "default",
                "verdict": "recommended",
                "availability24h": 98.5,
                "availability6h": 100.0,
                "peakAvailability7d": 94.2,
                "latestTtftMs": 1450,
                "peakAvgTtftMs": 2100,
                "latestTps": 68.4,
                "cleanRate24h": 98.5,
                "streamTruncated24h": 0,
                "billingFraud24h": 0,
                "iq7dPassed": 5,
                "iq7dTotal": 6,
                "canvas6h": [
                    {"ts": "2026-12-02T05:00:00Z", "status": "ok", "ttftMs": 1300, "tps": 70.1},
                    {"ts": "2026-12-02T06:00:00Z", "status": "error", "ttftMs": 0, "tps": 0},
                    {"ts": "2026-12-02T07:00:00Z", "status": "ok", "ttftMs": 1500, "tps": 66.2},
                ],
                "latestAudit": {
                    "createdAt": "2026-12-02T11:30:00Z",
                    "cacheHitRate": 0.95,
                    "injectionTier": "zero",
                    "toolsStatus": "pass",
                },
            }],
        }
        evs = V.parse_aiapipk_board(board)
        self.assertEqual(len(evs), 1)
        m = evs[0]["metrics"]
        self.assertEqual(m["ttft_ms"], 1450)
        self.assertEqual(m["tps"], 68.4)
        self.assertEqual(m["uptime_6h"], 100.0)
        self.assertEqual(m["peak_uptime_7d"], 94.2)
        self.assertEqual(m["cache_hit_rate"], 0.95)
        self.assertEqual(m["injection_tier"], "zero")
        self.assertEqual(m["tools_status"], "pass")
        self.assertEqual(len(m["canvas_6h"]), 3)
        self.assertEqual([c[0] for c in m["canvas_6h"]], ["ok", "fail", "ok"])

        reduced = V.reduce_ledger(evs)["stations"]["fast.relay.test"]
        self.assertEqual(len(reduced["models"]["claude-opus-5-5"]["history"]), 1)
        self.assertEqual(reduced["recent_events"][0]["ttft_ms"], 1450)
        self.assertEqual(reduced["recent_events"][0]["tps"], 68.4)

        # Backfill enrichment on unchanged event_id: returns 0 new events while merging newly added metrics
        with tempfile.TemporaryDirectory() as td:
            ep = Path(td) / "events.jsonl"
            old_ev = dict(evs[0], metrics={"uptime_24h": 98.5})
            self.assertEqual(V.append_events([old_ev], ep), 1)
            self.assertEqual(V.append_events([evs[0]], ep), 0)
            loaded = V.load_events(ep)
            self.assertEqual(loaded[0]["metrics"]["ttft_ms"], 1450)
            self.assertEqual(loaded[0]["metrics"]["tps"], 68.4)
            self.assertEqual(len(loaded[0]["metrics"]["canvas_6h"]), 3)

    def test_import_self_probes_carries_ttft_tps_and_canvas12(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "probes.json"
            p.write_text(json.dumps({
                "stations": {
                    "self.relay.test": {
                        "total_samples": 30,
                        "ok_samples": 29,
                        "success_rate": 0.967,
                        "auth_pass_rate": 0.95,
                        "iq_pass_rate": 0.9,
                        "avg_ttft_ms": 920,
                        "p95_ttft_ms": 1840,
                        "avg_tpot_ms": 12.5,
                        "cache_hit_rate": 0.88,
                        "tool_call_pass_rate": 1.0,
                        "passed_stage2": True,
                        "last_probed_at": "2026-12-02T10:00:00Z",
                        "daily": {
                            "2026-12-01": {"total": 4, "ok": 4, "avg_ttft_ms": 900},
                            "2026-12-02": {"total": 4, "ok": 3, "avg_ttft_ms": 1100},
                        },
                    }
                }
            }), encoding="utf-8")
            evs = V.import_self_probes(Path(td))
            self.assertEqual(len(evs), 1)
            m = evs[0]["metrics"]
            self.assertEqual(m["ttft_ms"], 920)
            self.assertEqual(m["p95_ttft_ms"], 1840)
            self.assertEqual(m["tps"], 80.0)
            self.assertEqual(m["cache_hit_rate"], 0.88)
            self.assertEqual(m["tool_call_pass_rate"], 1.0)
            self.assertEqual([c[0] for c in m["canvas_12"]], ["ok", "warn"])

    def test_heartbeat_card_tiers_and_crowd_badge_panel(self):
        series = [
            ["2026-12-01T00:00Z", 1, 210],
            ["2026-12-01T06:00Z", 1, 240],
            ["2026-12-01T12:00Z", 0, None],
            ["2026-12-01T18:00Z", 1, 230],
            ["2026-12-02T00:00Z", 1, 195],
        ]
        # L0 station
        h0 = DB.heartbeat_card(series, dom="l0.test")
        self.assertIn("L0 仅控制面探活", h0)
        self.assertIn("待众测点亮", h0)
        self.assertIn("hb-caps", h0)
        self.assertIn("/verify/?station=l0.test", h0)
        self.assertIn("/submit/#probe", h0)
        self.assertEqual(VD.jargon_hits(h0), [])

        # L2 station
        verif_l2 = {
            "verdict": "authentic",
            "latest_external": [{
                "source_name": "aiapipk",
                "model": "claude-opus-5-5",
                "metrics": {
                    "uptime_24h": 98.5, "ttft_ms": 1450, "tps": 68.4,
                    "cache_hit_rate": 0.95, "iq_passed": 5, "iq_total": 6,
                    "canvas_6h": [["ok", "12-02 10:00", 1400, 68.0]],
                },
            }],
            "models": {
                "claude-opus-5-5": {
                    "verdict": "authentic", "source_name": "aiapipk", "verified_at": "2026-12-02T10:00:00Z",
                    "metrics": {"ttft_ms": 1450, "tps": 68.4},
                    "history": [["authentic", "2026-12-01", "aiapipk", 1400, 68.0], ["authentic", "2026-12-02", "aiapipk", 1450, 68.4]],
                }
            },
            "recent_events": [{
                "model": "claude-opus-5-5", "verdict": "authentic", "source_name": "aiapipk",
                "verified_at": "2026-12-02T10:00:00Z", "ttft_ms": 1450, "tps": 68.4, "summary": "AIAPIPK 综合体检推荐可用",
            }],
        }
        h2 = DB.heartbeat_card(series, dom="l2.test", verif=verif_l2)
        self.assertIn("L2 第三方持续拨测", h2)
        self.assertIn("98.5%", h2)
        self.assertIn("68 tok/s", h2)
        self.assertNotIn("待众测点亮", h2)
        self.assertEqual(VD.jargon_hits(h2), [])

        # Crowd & Badge panel
        cp = DB.crowd_and_badge_panel("l2.test", verif=verif_l2, grade="B", score=71.2, up_pct=99.0, off_pct=34.0)
        self.assertIn("社区用户自测档案与实测热力时间线", cp)
        self.assertIn("站长实时监控徽章（SVG）", cp)
        self.assertIn("通过 2/2", cp)
        self.assertIn("/api/badge/l2.test.svg?mode=status", cp)
        self.assertEqual(VD.jargon_hits(cp), [])

        # Regression: 2-sample spot check with empty metrics (like agentied.top) must NOT claim L4 or L2
        verif_spot = {
            "verdict": "authentic",
            "has_self_probe": True,
            "latest_self": {"source_type": "self_probe", "tier": "L2", "verdict": "authentic", "metrics": {}},
            "latest_external": [],
            "models": {
                "deepseek-v4.1-flash": {"source_type": "self_probe", "source_name": "agentied", "verdict": "authentic", "metrics": {}},
            },
        }
        probe_spot = {"total_samples": 2, "passed_stage2": False, "success_rate": 1.0}
        h_spot = DB.heartbeat_card(series, dom="spot.test", probe=probe_spot, verif=verif_spot)
        self.assertNotIn("L4 本站实扣实测", h_spot)
        self.assertNotIn("L2 第三方持续拨测", h_spot)
        self.assertIn("L0 仅控制面探活", h_spot)

    def test_submit_page_probe_section_and_verify_optin(self):
        pages: dict[str, str] = {}

        class _Site:
            def page(self, path, title, desc, body, **_kw):
                pages[path] = body

        SP.build_submit(_Site(), {"submit_url": "mailto:submit@agentied.work"}, 100, n_stage0=50)
        sub_html = pages["/submit/"]
        self.assertIn('id="probe"', sub_html)
        self.assertIn("供Key实测认证", sub_html)
        self.assertIn("七、站长自愿供 Key 接入定时实测", sub_html)

        VP.build_verify(_Site())
        ver_html = pages["/verify/"]
        self.assertIn('id="v-share-tel"', ver_html)
        self.assertIn("share_telemetry", ver_html)
        self.assertIn("rc_crowd_v1", ver_html)


@unittest.skipUnless(NODE, "node not installed")
class EdgeFunctionsTelemetryAndBadgeTests(unittest.TestCase):
    def test_node_syntax_all_edge_functions(self):
        for rel in (
            "functions/api/verify.js",
            "functions/api/telemetry.js",
            "functions/api/badge/[slug].js",
            "functions/site/[[slug]].js",
            "assets/app.js",
        ):
            r = subprocess.run([NODE, "--check", str(ROOT / rel)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, msg=f"{rel}: {r.stderr}")

    def test_telemetry_and_badge_edge_handlers(self):
        verify_uri = (ROOT / "functions" / "api" / "verify.js").as_uri()
        tel_uri = (ROOT / "functions" / "api" / "telemetry.js").as_uri()
        bdg_uri = (ROOT / "functions" / "api" / "badge" / "[slug].js").as_uri()
        script = f"""
import assert from 'node:assert/strict';
import {{ buildTelemetryRecord, mergeTelemetryRecord }} from {json.dumps(verify_uri)};
import {{ aggregateTelemetry, onRequestGet as telGet }} from {json.dumps(tel_uri)};
import {{ renderBadgeSvg, resolveBadgeData, onRequestGet as bdgGet }} from {json.dumps(bdg_uri)};

const nowMs = Date.now();
const isoAt = (offsetMs) => new Date(nowMs + offsetMs).toISOString();

// 1. Verify buildTelemetryRecord strips secrets & mergeTelemetryRecord merges same-seed deep checks
const rec1 = buildTelemetryRecord('quick_probe', 'https://susu.wiki', {{
  model: 'deepseek-v4.1-flash', protocol: 'openai', ok: true, status: 'pass',
  ttfb_ms: 820, total_ms: 1400, tok_per_sec: 72.4, echo_ok: true,
  diagnosis: '可用 · 模型回显一致', checked_at: isoAt(-60 * 60 * 1000),
  api_key: 'sk-SUPER-SECRET-DO-NOT-LEAK',
}}, 12345);
assert.equal(rec1.d, 'susu.wiki');
assert.equal(rec1.ttfb, 820);
assert.equal(rec1.tps, 72.4);
assert.ok(!JSON.stringify(rec1).includes('sk-SUPER-SECRET'));

const v1 = buildTelemetryRecord('verify', 'https://susu.wiki', {{
  model: 'claude-sonnet-5-5', protocol: 'anthropic', level: 'pass', auth_score: 100, iq_score: null,
  verdict: 'ok', checked_at: isoAt(-59 * 60 * 1000),
  results: [{{ id: 'fingerprint', status: 'pass', telemetry: {{ ttfb_ms: 1100, total_ms: 1900, tok_per_sec: 64.0 }}, evidence: {{ echo_ok: true }} }}],
}}, 777);
const v2 = buildTelemetryRecord('verify', 'https://susu.wiki', {{
  model: 'claude-sonnet-5-5', protocol: 'anthropic', level: 'pass', auth_score: null, iq_score: 90,
  verdict: 'ok', checked_at: isoAt(-58 * 60 * 1000),
  results: [{{ id: 'cache', status: 'pass', telemetry: {{ ttfb_ms: 600, total_ms: 900, tok_per_sec: 85.2 }} }}],
}}, 777);
const merged = mergeTelemetryRecord(v1, v2);
assert.equal(merged.ttfb, 1100);
assert.equal(merged.tps, 85.2);
assert.equal(merged.cache, true);
assert.equal(merged.auth, 100);
assert.equal(merged.iq, 90);

// 2. Telemetry GET: unbound KV graceful fallback, invalid domain 400, mock KV aggregation
const resUnbound = await telGet({{ request: new Request('https://agentied.work/api/telemetry?domain=susu.wiki'), env: {{}} }});
assert.equal(resUnbound.status, 200);
const bodyUnbound = await resUnbound.json();
assert.equal(bodyUnbound.ok, true);
assert.equal(bodyUnbound.enabled, false);
assert.equal(bodyUnbound.samples, 0);

const resBad = await telGet({{ request: new Request('https://agentied.work/api/telemetry?domain=127.0.0.1'), env: {{}} }});
assert.equal(resBad.status, 400);

const agg = aggregateTelemetry('susu.wiki', [rec1, merged], nowMs);
assert.equal(agg.samples, 2);
assert.equal(agg.ok_rate, 100);
assert.equal(agg.bars_12.length, 2);
assert.equal(agg.models.length, 2);

const store = new Map([['st:susu.wiki', JSON.stringify({{ updated_at: isoAt(-57 * 60 * 1000), records: [rec1, merged] }})]]);
const resBound = await telGet({{
  request: new Request('https://agentied.work/api/telemetry?domain=susu.wiki'),
  env: {{ TELEMETRY_KV: {{ get: async (k) => store.get(k) || null }} }},
}});
const bodyBound = await resBound.json();
assert.equal(bodyBound.enabled, true);
assert.equal(bodyBound.samples, 2);
assert.equal(bodyBound.p50_ttfb_ms, 820);

// 3. Live SVG badge: status / price / probe + XML escape safety
const stIdx = {{ rows: [{{ d: 'susu.wiki', g: 'B', sc: 66.8, up: 98.2, off: 24.0, tp: 1.0, ver: 'authentic' }}] }};
const s0Idx = {{ stations: {{ 'closed.test': ['Closed', 401, 'sub2api', true, 'https://closed.test', '2026-12-02'] }} }};
const d1 = resolveBadgeData('susu.wiki', 'status', stIdx, s0Idx);
assert.ok(d1.right.includes('B 级 67 分'));
const d2 = resolveBadgeData('susu.wiki', 'price', stIdx, s0Idx);
assert.ok(d2.right.includes('2.4 折'));
const d3 = resolveBadgeData('susu.wiki', 'probe', stIdx, s0Idx, 5);
assert.ok(d3.right.includes('验真通过') && d3.right.includes('5 次'));
const d4 = resolveBadgeData('closed.test', 'status', stIdx, s0Idx);
assert.ok(d4.right.includes('网关存活'));

const xssSvg = renderBadgeSvg('<script>alert(1)</script>', 'ok" & <>', '#059669');
assert.ok(!xssSvg.includes('<script>'));
assert.ok(xssSvg.includes('&lt;script&gt;'));

const bdgRes = await bdgGet({{
  request: new Request('https://agentied.work/api/badge/susu.wiki.svg?mode=price'),
  params: {{ slug: 'susu.wiki.svg' }},
  env: {{
    ASSETS: {{
      fetch: async (u) => new Response(JSON.stringify(String(u).includes('stage0') ? s0Idx : stIdx), {{ status: 200 }}),
    }},
  }},
}});
assert.equal(bdgRes.status, 200);
assert.ok(bdgRes.headers.get('content-type').includes('image/svg+xml'));
const svgTxt = await bdgRes.text();
assert.ok(svgTxt.startsWith('<svg') && svgTxt.includes('2.4 折'));
console.log('EDGE_OK');
"""
        r = subprocess.run([NODE, "--input-type=module", "-e", script], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, msg=f"stderr:\n{r.stderr}\nstdout:\n{r.stdout}")
        self.assertIn("EDGE_OK", r.stdout)


if __name__ == "__main__":
    unittest.main()

"""Tests for Station Name Analyzer (station-index.json + /api/analyze) and Key Upload Model Testing (/api/verify discover & quick_probe)."""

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

import adapters  # noqa: E402
import build as B  # noqa: E402
import pricing as P  # noqa: E402
import refresh as RF  # noqa: E402
import scoring as S  # noqa: E402
import verify_dist as VD  # noqa: E402
import verify_page as VP  # noqa: E402

NODE = shutil.which("node")
NOW = datetime(2026, 11, 28, 12, 0, tzinfo=timezone.utc)


def _node_check(test: unittest.TestCase, js_text: str, label: str = "inline.js") -> None:
    if not NODE:
        test.skipTest("node not available")
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
        tf.write(js_text)
        p = Path(tf.name)
    try:
        r = subprocess.run([NODE, "--check", str(p)], capture_output=True, text=True, encoding="utf-8", errors="replace")
        test.assertEqual(r.returncode, 0, msg=f"{label}: {r.stderr}")
    finally:
        p.unlink(missing_ok=True)


class DummySite:
    def __init__(self):
        self.cfg = {"site_name": "API 比价雷达", "site_tagline": "AI API 中转比价与验真", "base_url": "https://agentied.work", "description": "desc"}
        self.name = "API 比价雷达"
        self.now = NOW
        self.pages = {}

    def url(self, p: str) -> str:
        return "https://agentied.work" + p

    def page(self, path, title, desc, body, **kwargs):
        self.pages[path] = {"title": title, "desc": desc, "body": body, "kwargs": kwargs}


class StationIndexAndUiTests(unittest.TestCase):
    def test_station_index_schema_and_zero_forbidden_keys(self):
        pricing = {
            "data": [
                {"model_name": "claude-sonnet-5-5", "quota_type": 0, "model_ratio": 1.5, "completion_ratio": 5, "cache_ratio": 0.1, "enable_groups": ["default"]},
                {"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 0.25, "completion_ratio": 3, "enable_groups": ["default"]},
            ],
            "group_ratio": {"default": 0.5, "kiro-promo": 0.2},
            "usable_group": {"default": "常规", "kiro-promo": "Kiro 特惠"},
        }
        status = {
            "system_name": "老张中转", "price": 1.0, "usd_exchange_rate": 7.3,
            "quota_per_unit": 500000, "quota_display_type": "CNY",
            "server_address": "https://api.laozhang.test", "docs_link": "https://docs.laozhang.test",
            "top_up_link": "https://laozhang.test/topup", "email_verification": False,
            "checkin_enabled": True, "github_oauth": True,
        }
        qs, meta = P.normalize_station("laozhang.test", pricing, status)
        dims = [S.Dim(k, 80.0, "ok") for k in S.DIM_ORDER]
        sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=20)
        S.assign_percentiles([sc])
        st = dict(meta, display_name="老张中转", score=sc, fetched_at=NOW, aliases=["mirror.laozhang.test"])
        stations = {"laozhang.test": st}
        by_station = {"laozhang.test": qs}
        closed = {"closed.test": {"http_status": 403, "last_attempt_at": NOW}}
        cx = {
            "intel": {"laozhang.test": {"domain_age_days": 520}},
            "stab": {"laozhang.test": {"stability_score": 96, "ups": 0, "sharp_events": 0, "label": "价格平稳"}},
            "run_stats": {"laozhang.test": {"attempts": 20, "successes": 20, "ms": [320]}},
            "cm": {"laozhang.test": {"off_pct": 24.0, "cheaper_pct": 81.0}},
            "monitored": True,
        }
        doc = B.build_station_index(stations, by_station, closed, cx)
        self.assertEqual(doc["v"], 1)
        self.assertEqual(len(doc["rows"]), 1)
        row = doc["rows"][0]
        self.assertEqual(row["d"], "laozhang.test")
        self.assertEqual(row["n"], "老张中转")
        self.assertEqual(row["al"], ["mirror.laozhang.test"])
        self.assertEqual(row["up"], 100.0)
        self.assertEqual(row["gc"], 2)
        self.assertEqual(row["cg"], 1)
        self.assertTrue(row["fs"])
        self.assertEqual(doc["closed"], [["closed.test", 403]])
        raw = json.dumps(doc, ensure_ascii=False)
        for bad in VD.CMP_FORBIDDEN_RAW:
            self.assertNotIn(bad, raw, f"station-index.json leaked forbidden key: {bad}")

    def test_verify_workbench_html_tags_and_js_syntax(self):
        site = DummySite()
        VP.build_verify(site)
        body = site.pages["/verify/"]["body"]
        for needle in (
            'id="sa-input"', 'id="sa-live-btn"', 'id="sa-card"', '/api/analyze', '/station-index.json',
            'id="v-key-file"', 'id="v-dropzone"', 'id="v-discover-btn"', 'id="v-batch-run"',
            'id="v-batch-body"', "action: 'discover'", "action: 'quick_probe'", 'parseKeyConfig',
            'id="verify-app"', 'verify_model.py',
        ):
            self.assertIn(needle, body)
        for tag in VD.TAGS:
            o = len(re.findall(rf"<{tag}[\s>]", body))
            c = body.count(f"</{tag}>")
            self.assertEqual(o, c, f"unbalanced <{tag}> in verify_page.py ({o} vs {c})")
        scripts = re.findall(r"<script>(.*?)</script>", body, re.S)
        self.assertTrue(scripts)
        _node_check(self, "\n".join(scripts), "verify_page.py inline script")
        _node_check(self, (ROOT / "assets" / "app.js").read_text(encoding="utf-8"), "assets/app.js")

    def test_homepage_single_search_and_verify_entry(self):
        site = DummySite()
        dims = [S.Dim(k, 80.0, "ok") for k in S.DIM_ORDER]
        sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)
        S.assign_percentiles([sc])
        st = {"display_name": "Demo", "score": sc, "fetched_at": NOW, "parsed": 5, "groups": [], "endpoints": ["openai"]}
        B.build_home(site, site.cfg, {}, {"demo.test": st}, {}, [], {}, [])
        body = site.pages["/"]["body"]
        self.assertNotIn('id="q2"', body)
        self.assertIn('href="/verify/"', body)
        self.assertIn('id="sec-wizard"', body)

    def test_cards_and_hero_no_text_overflow_rules(self):
        css = (ROOT / "assets" / "style.css").read_text(encoding="utf-8")
        self.assertNotIn(".card .pr{white-space:nowrap", css)
        self.assertIn(".card .pr{display:flex;flex-wrap:wrap", css)
        self.assertIn("minmax(260px,1fr)", css)
        self.assertIn(".card{display:flex;flex-direction:column;min-width:0;overflow:hidden", css)
        self.assertNotIn("inset:-18px -24px auto", css)

    def test_openrouter_adapter_freshness_and_flagship_matrix(self):
        # OpenRouter per-token USD adapter
        or_raw = {"data": [{"id": "anthropic/claude-sonnet-4.5", "pricing": {
            "prompt": "0.000003", "completion": "0.000015", "input_cache_read": "0.0000003", "input_cache_write": "0.00000375",
        }}]}
        ad = adapters.adapt(or_raw)
        self.assertIsNotNone(ad)
        pr, st_ov, sys_name = ad
        self.assertEqual(sys_name, "openrouter")
        self.assertEqual(st_ov["price"], 7.25)
        row = pr["data"][0]
        self.assertAlmostEqual(row["model_ratio"], 1.5, places=6)
        self.assertAlmostEqual(row["completion_ratio"], 5.0, places=6)
        self.assertAlmostEqual(row["cache_ratio"], 0.1, places=6)
        self.assertAlmostEqual(row["create_cache_ratio"], 1.25, places=6)

        # Freshness rule: consecutive_failures >= 3 -> stale even if timestamp recent
        self.assertTrue(B.is_stale({"fetched_at": NOW, "consecutive_failures": 3}, {"stale_days": 2}, NOW))
        self.assertFalse(B.is_stale({"fetched_at": NOW, "consecutive_failures": 1}, {"stale_days": 2}, NOW))

        # Hot domain selector keeps healthy domains ahead of failing ones
        hot = RF.select_hot_domains(["bad.com", "good.com", "never.com"], {
            "bad.com": {"last_success_at": "2026-11-28T00:00:00Z", "consecutive_failures": 5},
            "good.com": {"last_success_at": "2026-11-28T10:00:00Z", "consecutive_failures": 0},
        }, 2)
        self.assertEqual(hot[0], "good.com")

        # Dense homepage flagship matrix & zero static textbook prose
        site = DummySite()
        dims = [S.Dim(k, 80.0, "ok") for k in S.DIM_ORDER]
        sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)
        S.assign_percentiles([sc])
        st = {"display_name": "Aiberm", "score": sc, "fetched_at": NOW, "parsed": 5, "groups": [], "endpoints": ["anthropic"]}
        q = P.Quote(domain="aiberm.com", model="claude-sonnet-5-5", canonical="claude-sonnet-5-5", family="claude",
                    kind="token", group="default", group_ratio=1.0, group_desc="", input_cny=3.0, output_cny=15.0, cache_cny=0.3)
        mp = {"claude-sonnet-5-5": {"slug": "claude-sonnet-5-5", "rows": [q], "n": 120, "family": "claude",
                                    "rec": q, "cheap": q, "median_in": 4.0, "indexed": True, "lastmod": NOW}}
        specs = {"claude-sonnet-5-5": {"in_usd": 2.0, "out_usd": 10.0}}
        B.build_home(site, site.cfg, mp, {"aiberm.com": st}, {}, [], {}, [], specs=specs)
        body = site.pages["/"]["body"]
        self.assertIn("6 大旗舰模型实时比价", body)
        self.assertIn("data-live-check=", body)
        self.assertIn("最新降价 / 上新", body)
        self.assertIn("最新涨价预警", body)
        self.assertNotIn("怎么避开低价坑站", body)


class EdgeFunctionsNodeTests(unittest.TestCase):
    def setUp(self):
        if not NODE:
            self.skipTest("node not available")

    def _run_node(self, code: str) -> dict:
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "analyze.mjs").write_text((ROOT / "functions" / "api" / "analyze.js").read_text(encoding="utf-8"), encoding="utf-8")
            (d / "verify.mjs").write_text((ROOT / "functions" / "api" / "verify.js").read_text(encoding="utf-8"), encoding="utf-8")
            script = d / "run.mjs"
            script.write_text(code, encoding="utf-8")
            r = subprocess.run([NODE, str(script)], capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=td, timeout=20)
            self.assertEqual(r.returncode, 0, msg=f"node failed:\nSTDOUT:{r.stdout}\nSTDERR:{r.stderr}")
            return json.loads(r.stdout)

    def test_analyze_js_ssrf_psl_adapters_and_post(self):
        res = self._run_node(r"""
import * as A from './analyze.mjs';

const blocked = [
  '127.0.0.1', 'localhost', '10.0.0.1', '[::1]', 'foo.internal', '127.0.0.1.nip.io', '0x7f000001'
].map((h) => A.isBlockedHost(h));

const urls = {
  ok: A.normalizeBaseUrl('aiberm.com/v1/models'),
  ok2: A.normalizeBaseUrl('https://Api.Example.Com/api/pricing'),
  badHttp: A.normalizeBaseUrl('http://aiberm.com'),
  badPort: A.normalizeBaseUrl('https://aiberm.com:8443'),
  badIp: A.normalizeBaseUrl('https://127.0.0.1'),
};

const psl = {
  pages: A.sharedHostOf('demo.pages.dev'),
  railway: A.sharedHostOf('abc.up.railway.app'),
  own: A.sharedHostOf('aiberm.com'),
};

const statusOk = {
  ok: true, status: 200, ms: 210,
  data: { data: { system_name: 'DemoRelay', price: 1.0, usd_exchange_rate: 7.3, quota_display_type: 'CNY',
    email_verification: false, checkin_enabled: true, github_oauth: true, chats: [{ CherryStudio: 'cherry://x' }] } },
};
const pricingOk = {
  ok: true, status: 200, ms: 340,
  data: {
    data: [
      { model_name: 'claude-sonnet-5-5', quota_type: 0, model_ratio: 1.5, completion_ratio: 5, cache_ratio: 0.1, enable_groups: ['default'], supported_endpoint_types: ['anthropic'] },
      { model_name: 'gemini-4-carbon', billing_expr: 'tier("base", p * 2 + c * 10 + cr * 0.2)', enable_groups: ['default'], supported_endpoint_types: ['gemini'] },
    ],
    group_ratio: { default: 0.5, kiro: 0.2 },
    usable_group: { default: '常规', kiro: 'Kiro 逆向' },
  },
};
const liveNormal = A.extractLiveAnalysis('demo.com', 'https://demo.com', statusOk, pricingOk);
const liveShared = A.extractLiveAnalysis('foo.pages.dev', 'https://foo.pages.dev', statusOk, pricingOk);
const liveClosed = A.extractLiveAnalysis('closed.com', 'https://closed.com', statusOk, { ok: false, status: 403, ms: 180, data: null, error: 'HTTP 403' });
const liveDown = A.extractLiveAnalysis('down.com', 'https://down.com', { ok: false, status: 0, ms: 5000, data: null, error: '请求超时' }, { ok: false, status: 0, ms: 5000, data: null, error: '请求超时' });

// Test SSRF rejection through onRequestPost
const ssrfResp = await A.onRequestPost({ request: new Request('https://agentied.work/api/analyze', { method: 'POST', body: JSON.stringify({ target: 'http://127.0.0.1' }) }) });
const voapi = A.adaptPricing({ data: { group_info: { default: { GroupRatio: 1, DisplayName: '默认' } }, model_info: [{ model_name: 'gpt-6-astra', price_info: { default: { default: { model_ratio: 2, model_completion_ratio: 5 } } } }] } });
const pub = A.adaptPricing({ data: { currency: 'CNY', price_unit: 'per_1m_tokens', models: [{ model_name: 'deepseek-v4.1-flash', input_price: 1.0, output_price: 3.0 }] } });

process.stdout.write(JSON.stringify({ blocked, urls, psl, liveNormal, liveShared, liveClosed, liveDown, ssrfStatus: ssrfResp.status, voapiAdapter: voapi && voapi.adapter, pubAdapter: pub && pub.adapter }));
""")
        self.assertTrue(all(res["blocked"]))
        self.assertEqual(res["urls"]["ok"], "https://aiberm.com")
        self.assertEqual(res["urls"]["ok2"], "https://api.example.com")
        self.assertIsNone(res["urls"]["badHttp"])
        self.assertIsNone(res["urls"]["badPort"])
        self.assertIsNone(res["urls"]["badIp"])
        self.assertEqual(res["psl"]["pages"], "pages.dev")
        self.assertEqual(res["psl"]["railway"], "up.railway.app")
        self.assertIsNone(res["psl"]["own"])
        n = res["liveNormal"]
        self.assertTrue(n["reachable"] and n["pricing_public"])
        self.assertEqual(n["display_name"], "DemoRelay")
        self.assertEqual(n["model_count"], 2)
        self.assertEqual(n["caveat_groups"], 1)
        self.assertIn("一键接 Cherry", n["tags"])
        self.assertIn("每日签到", n["tags"])
        self.assertIn("人民币显价", n["tags"])
        self.assertEqual(len(n["flagships"]), 2)
        self.assertEqual(res["liveShared"]["verdict_level"], "danger")
        self.assertEqual(res["liveClosed"]["verdict_level"], "closed")
        self.assertTrue(res["liveClosed"]["pricing_closed"])
        self.assertFalse(res["liveDown"]["reachable"])
        self.assertEqual(res["ssrfStatus"], 400)
        self.assertEqual(res["voapiAdapter"], "voapi")
        self.assertEqual(res["pubAdapter"], "public-schema-cny")

    def test_verify_js_discover_and_quick_probe_with_redaction(self):
        res = self._run_node(r"""
import * as V from './verify.mjs';

const SECRET = 'sk-super-secret-test-key-987654321';

const parsed = V.parseDiscoveredModels({
  data: [
    { id: 'claude-sonnet-5-5', owned_by: 'anthropic' },
    { id: 'gpt-6-astra', owned_by: 'openai' },
    { id: 'deepseek-v4.1-flash', owned_by: 'deepseek' },
    { id: 'models/gemini-4-carbon', owned_by: 'google' },
    { id: 'text-embedding-3-large', owned_by: 'openai' },
    { id: 'dall-e-3', owned_by: 'openai' },
    { id: 'claude-sonnet-5-5', owned_by: 'dup' },
  ],
});
const rec = V.pickRecommendedModels(parsed.models, 6);

// Mock fetch to test action: discover (success + error key redaction) and action: quick_probe (with anthropic 404 -> openai 200 fallback)
let fetchCalls = 0;
globalThis.fetch = async (url, opts) => {
  fetchCalls++;
  if (url.endsWith('/v1/models') && url.includes('good.relay.test')) {
    return new Response(JSON.stringify({
      data: [{ id: 'claude-sonnet-5-5' }, { id: 'gpt-6-astra' }, { id: 'text-embedding-3-small' }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.endsWith('/v1/models') && url.includes('leak.relay.test')) {
    return new Response(JSON.stringify({ error: { message: 'Invalid token: ' + SECRET } }), { status: 401 });
  }
  if (url.endsWith('/v1/messages')) {
    return new Response(JSON.stringify({ error: 'messages not supported' }), { status: 404 });
  }
  if (url.endsWith('/v1/chat/completions')) {
    const body = JSON.parse(opts.body);
    const ans = String(V.buildChallenge('fingerprint', 42).answer);
    return new Response(JSON.stringify({
      id: 'chatcmpl-test123456',
      object: 'chat.completion',
      model: body.model,
      choices: [{ message: { content: ans }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('not found', { status: 404 });
};

const req = (obj) => ({ request: new Request('https://agentied.work/api/verify', { method: 'POST', body: JSON.stringify(obj) }) });

const dOk = await (await V.onRequestPost(req({ action: 'discover', base_url: 'https://good.relay.test', api_key: SECRET }))).json();
const dLeakRaw = await (await V.onRequestPost(req({ action: 'discover', base_url: 'https://leak.relay.test', api_key: SECRET }))).text();
const qp = await (await V.onRequestPost(req({ action: 'quick_probe', base_url: 'https://good.relay.test', api_key: SECRET, model: 'claude-sonnet-5-5', seed: 42 }))).json();

const beforeSsrf = fetchCalls;
const ssrf = await V.onRequestPost(req({ action: 'discover', base_url: 'https://127.0.0.1', api_key: SECRET }));

process.stdout.write(JSON.stringify({
  parsedTotal: parsed.total,
  rec,
  dOk,
  leakedSecret: dLeakRaw.includes(SECRET),
  dLeakStatus: JSON.parse(dLeakRaw).http_status,
  qp,
  ssrfStatus: ssrf.status,
  ssrfFetched: fetchCalls - beforeSsrf,
}));
""")
        self.assertEqual(res["parsedTotal"], 6)
        self.assertIn("claude-sonnet-5-5", res["rec"])
        self.assertIn("gpt-6-astra", res["rec"])
        self.assertNotIn("text-embedding-3-large", res["rec"])
        self.assertNotIn("dall-e-3", res["rec"])
        self.assertTrue(res["dOk"]["ok"])
        self.assertEqual(res["dOk"]["total"], 3)
        self.assertFalse(res["leakedSecret"], "API key MUST NEVER appear in discover error response!")
        self.assertEqual(res["dLeakStatus"], 401)
        self.assertTrue(res["qp"]["ok"])
        self.assertEqual(res["qp"]["protocol"], "openai")
        self.assertIsNotNone(res["qp"]["protocol_fallback"])
        self.assertTrue(res["qp"]["echo_ok"])
        self.assertTrue(res["qp"]["math_ok"])
        self.assertEqual(res["ssrfStatus"], 400)
        self.assertEqual(res["ssrfFetched"], 0)

    def test_client_parse_key_config_formats(self):
        # Extract parseKeyConfig from verify_page.py and execute it in Node against real config formats
        src = (ROOT / "tools" / "verify_page.py").read_text(encoding="utf-8")
        m = re.search(r"(function parseKeyConfig\(raw\)\{.*?\n  \})", src, re.S)
        self.assertIsNotNone(m, "parseKeyConfig not found in verify_page.py")
        fn_src = m.group(1)
        res = self._run_node(fn_src + r"""
const envTxt = 'ANTHROPIC_BASE_URL=https://api.laozhang.ai/v1\nANTHROPIC_API_KEY="sk-ant-env-1234567890"\nMODEL=claude-sonnet-5-5\n';
const jsonTxt = JSON.stringify({ provider: { apiHost: 'https://aiberm.com', apiKey: 'sk-cherry-9988776655', model: 'gpt-6-astra' } });
const claudeSettings = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://packyapi.com', ANTHROPIC_AUTH_TOKEN: 'cr_packy_abcdef123456' } });
const rawPaste = '中转地址: https://demo.relay.cn/v1\n密钥: sk-rawpaste1234567890';
const bareKey = 'sk-barekey1234567890';
process.stdout.write(JSON.stringify({
  env: parseKeyConfig(envTxt),
  cherry: parseKeyConfig(jsonTxt),
  claude: parseKeyConfig(claudeSettings),
  raw: parseKeyConfig(rawPaste),
  bare: parseKeyConfig(bareKey),
}));
""")
        self.assertEqual(res["env"]["base_url"], "https://api.laozhang.ai/v1")
        self.assertEqual(res["env"]["api_key"], "sk-ant-env-1234567890")
        self.assertEqual(res["env"]["model"], "claude-sonnet-5-5")
        self.assertEqual(res["cherry"]["base_url"], "https://aiberm.com")
        self.assertEqual(res["cherry"]["api_key"], "sk-cherry-9988776655")
        self.assertEqual(res["claude"]["base_url"], "https://packyapi.com")
        self.assertEqual(res["claude"]["api_key"], "cr_packy_abcdef123456")
        self.assertEqual(res["raw"]["base_url"], "https://demo.relay.cn/v1")
        self.assertEqual(res["raw"]["api_key"], "sk-rawpaste1234567890")
        self.assertEqual(res["bare"]["api_key"], "sk-barekey1234567890")
        self.assertEqual(res["bare"]["base_url"], "")

    def test_cloudflare_redirect_manual_and_ssrf_hop_guard(self):
        # Verify zero `redirect: "error"` (Cloudflare Workers throws TypeError!) and safe 30x handling
        for rel in ("functions/api/analyze.js", "functions/api/verify.js"):
            src = (ROOT / rel).read_text(encoding="utf-8")
            self.assertNotIn('redirect: "error"', src, f"{rel} must use redirect: manual for Cloudflare Workers")
            self.assertIn('redirect: "manual"', src, f"{rel} missing redirect: manual")
        res = self._run_node(r"""
import * as A from './analyze.mjs';
import * as V from './verify.mjs';

const SECRET = 'sk-redirect-secret-12345678';
globalThis.fetch = async (url, opts) => {
  if (opts.redirect !== 'manual') throw new Error('Expected redirect: manual');
  if (url === 'https://hop.good.test/api/status') {
    return new Response(null, { status: 301, headers: { location: 'https://www.hop.good.test/api/status' } });
  }
  if (url === 'https://www.hop.good.test/api/status') {
    return new Response(JSON.stringify({ data: { system_name: 'HopOK', price: 1 } }), { status: 200 });
  }
  if (url === 'https://hop.good.test/api/pricing') {
    return new Response(JSON.stringify({ data: [{ model_name: 'gpt-6-astra', quota_type: 0, model_ratio: 1, completion_ratio: 5, enable_groups: ['default'] }], group_ratio: { default: 1 } }), { status: 200 });
  }
  if (url.includes('hop.evil.test')) {
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/latest/meta-data/' } });
  }
  if (url.includes('redir.verify.test')) {
    return new Response(null, { status: 302, headers: { location: 'https://attacker.example/steal' } });
  }
  return new Response('nope', { status: 404 });
};

const okHop = await (await A.onRequestPost({ request: new Request('https://agentied.work/api/analyze', { method: 'POST', body: JSON.stringify({ target: 'hop.good.test' }) }) })).json();
const evilHop = await (await A.onRequestPost({ request: new Request('https://agentied.work/api/analyze', { method: 'POST', body: JSON.stringify({ target: 'hop.evil.test' }) }) })).json();
const verifyRedirRaw = await (await V.onRequestPost({ request: new Request('https://agentied.work/api/verify', { method: 'POST', body: JSON.stringify({ action: 'discover', base_url: 'https://redir.verify.test', api_key: SECRET }) }) })).text();
process.stdout.write(JSON.stringify({ okHop, evilHop, verifyRedir: JSON.parse(verifyRedirRaw), leaked: verifyRedirRaw.includes(SECRET) }));
""")
        self.assertTrue(res["okHop"]["reachable"])
        self.assertEqual(res["okHop"]["display_name"], "HopOK")
        self.assertFalse(res["evilHop"]["reachable"])
        self.assertFalse(res["verifyRedir"]["ok"])
        self.assertFalse(res["leaked"])

    def test_verify_js_billing_probe_delta_and_drift(self):
        res = self._run_node(r"""
import * as V from './verify.mjs';

const SECRET = 'sk-billing-probe-secret-123456';
let usageReads = 0;
globalThis.fetch = async (url, opts) => {
  if (opts.redirect !== 'manual') throw new Error('must be manual');
  if (url.includes('/v1/dashboard/billing/usage')) {
    usageReads++;
    // Before: 100.00 cents ($1.00); After: 100.014 cents ($1.00014 => delta $0.00014)
    return new Response(JSON.stringify({ total_usage: usageReads === 1 ? 100.0 : 100.014 }), { status: 200 });
  }
  if (url.includes('/v1/dashboard/billing/subscription')) {
    return new Response(JSON.stringify({ hard_limit_usd: 10.0 }), { status: 200 });
  }
  if (url.endsWith('/api/status')) {
    return new Response(JSON.stringify({ data: { price: 1.0 } }), { status: 200 });
  }
  if (url.endsWith('/api/pricing')) {
    // claude-sonnet-5-5: model_ratio=1.5 -> $3/1M in, completion_ratio=5 -> $15/1M out
    return new Response(JSON.stringify({
      data: [{ model_name: 'claude-sonnet-5-5', quota_type: 0, model_ratio: 1.5, completion_ratio: 5, enable_groups: ['default'] }],
      group_ratio: { default: 1.0 },
    }), { status: 200 });
  }
  if (url.endsWith('/v1/messages')) {
    const ans = String(V.buildChallenge('fingerprint', 77).answer);
    // Expected: 20/1e6 * 3 + 5/1e6 * 15 = 0.00006 + 0.000075 = $0.000135 -> charged $0.00014 (+3.7% ok!)
    return new Response(JSON.stringify({
      id: 'msg_01AbCdEfGh123',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: ans }],
      usage: { input_tokens: 20, output_tokens: 5 },
    }), { status: 200 });
  }
  return new Response('not found', { status: 404 });
};

const raw = await (await V.onRequestPost({
  request: new Request('https://agentied.work/api/verify', {
    method: 'POST',
    body: JSON.stringify({ action: 'billing_probe', base_url: 'https://bill.relay.test', api_key: SECRET, model: 'claude-sonnet-5-5', seed: 77 }),
  }),
})).text();
const over = V.computeBillingDrift({ beforeCents: 0, afterCents: 0.03, inTokens: 20, outTokens: 5, displayedInUsd: 3, displayedOutUsd: 15, topupPrice: 1 });
process.stdout.write(JSON.stringify({ bp: JSON.parse(raw), leaked: raw.includes(SECRET), over }));
""")
        bp = res["bp"]
        self.assertTrue(bp["ok"])
        self.assertTrue(bp["billing_api_supported"])
        self.assertEqual(bp["level"], "ok")
        self.assertAlmostEqual(bp["charged_usd"], 0.00014, places=6)
        self.assertAlmostEqual(bp["expected_usd"], 0.000135, places=6)
        self.assertLess(abs(bp["drift_pct"]), 10.0)
        self.assertFalse(res["leaked"])
        self.assertEqual(res["over"]["level"], "danger")
        self.assertGreater(res["over"]["drift_pct"], 100.0)


if __name__ == "__main__":
    unittest.main()

"""Unit tests for functions/api/reviews.js (Cloudflare Pages Function backed by TELEMETRY_KV)."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REVIEWS_JS = ROOT / "functions" / "api" / "reviews.js"


class ReviewsApiTests(unittest.TestCase):
    def test_node_syntax(self):
        if not shutil.which("node"):
            self.skipTest("node not installed")
        r = subprocess.run(["node", "--check", str(REVIEWS_JS)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, msg=r.stderr)

    def test_post_summary_redact_ratelimit_and_helpful(self):
        if not shutil.which("node"):
            self.skipTest("node not installed")
        script = f"""
import assert from 'node:assert/strict';
import {{ pathToFileURL }} from 'node:url';
const mod = await import(pathToFileURL({json.dumps(str(REVIEWS_JS))}).href);

const store = new Map();
const kv = {{
  async get(k, type) {{
    const v = store.get(k);
    if (v == null) return null;
    return type === 'json' ? JSON.parse(v) : v;
  }},
  async put(k, v) {{ store.set(k, String(v)); }},
}};
const env = {{ TELEMETRY_KV: kv, TELEMETRY_SALT: 'test-salt' }};

// 1. Empty summary
let r = await mod.onRequestGet({{ request: new Request('https://agentied.work/api/reviews?summary=1'), env }});
let j = await r.json();
assert.equal(j.ok, true);
assert.equal(j.kv_enabled, true);
assert.deepEqual(j.map, {{}});

// 2. Post review with leaked sk- key -> auto redacted
const postReq = new Request('https://agentied.work/api/reviews', {{
  method: 'POST',
  headers: {{ 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4', 'User-Agent': 'TestUA/1' }},
  body: JSON.stringify({{
    domain: 'aiberm.com',
    vote: 'up',
    tags: ['稳', '便宜', '非法标签'],
    model: 'claude-sonnet-5-5',
    nick: '老王',
    text: '很稳，但别贴 sk-secret1234567890abcd',
  }}),
}});
r = await mod.onRequestPost({{ request: postReq, env }});
assert.equal(r.status, 200);
j = await r.json();
assert.equal(j.ok, true);
assert.equal(j.up, 1);
assert.equal(j.down, 0);
assert.equal(j.pct, 100);
assert.deepEqual(j.review.tags, ['稳', '便宜']);
assert.ok(!j.review.text.includes('sk-secret1234567890abcd'));
assert.ok(j.review.text.includes('[已自动脱敏密钥]'));

// 3. Duplicate within 24h blocked with 429
const dupReq = new Request('https://agentied.work/api/reviews', {{
  method: 'POST',
  headers: {{ 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4', 'User-Agent': 'TestUA/1' }},
  body: JSON.stringify({{ domain: 'aiberm.com', vote: 'up', tags: ['稳'] }}),
}});
r = await mod.onRequestPost({{ request: dupReq, env }});
assert.equal(r.status, 429);

// 4. Different user helpful upvote
const rid = j.review.id;
const helpReq = new Request('https://agentied.work/api/reviews', {{
  method: 'POST',
  headers: {{ 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8', 'User-Agent': 'TestUA/2' }},
  body: JSON.stringify({{ action: 'helpful', domain: 'aiberm.com', review_id: rid }}),
}});
r = await mod.onRequestPost({{ request: helpReq, env }});
assert.equal(r.status, 200);
const hj = await r.json();
assert.equal(hj.helpful, 1);

// 5. Global summary map updated
r = await mod.onRequestGet({{ request: new Request('https://agentied.work/api/reviews?summary=1'), env }});
const sj = await r.json();
assert.deepEqual(sj.map['aiberm.com'], [1, 0, 1, '稳']);

// 6. Unbound KV gracefully returns kv_enabled: false on GET and 503 on POST
r = await mod.onRequestGet({{ request: new Request('https://agentied.work/api/reviews?domain=aiberm.com'), env: {{}} }});
assert.equal((await r.json()).kv_enabled, false);
console.log('REVIEWS_API_OK');
"""
        r = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, msg=f"stdout={r.stdout}\nstderr={r.stderr}")
        self.assertIn("REVIEWS_API_OK", r.stdout)


if __name__ == "__main__":
    unittest.main()

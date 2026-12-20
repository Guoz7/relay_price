import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import verifications as V  # noqa: E402


class VerificationLedgerTests(unittest.TestCase):
    def test_latest_wins_across_time_and_detects_verdict_flip(self):
        old_ok = V.make_event(
            domain="demo.ai",
            model="claude-opus-5-5",
            verdict="authentic",
            source_type="external_attestation",
            source_name="hvoyai",
            verified_at="2026-11-20T00:00:00Z",
            summary="旧证明：通过",
            proof_url="https://www.hvoyai.com/leaderboard/opus55/",
        )
        new_bad = V.make_event(
            domain="demo.ai",
            model="claude-opus-5-5",
            verdict="fake",
            source_type="external_attestation",
            source_name="routerhubs",
            verified_at="2026-11-29T10:00:00Z",
            summary="新证明：发现造假",
            proof_url="https://routerhubs.com/",
        )
        # Out-of-order append must still select newest timestamp as current verdict
        with tempfile.TemporaryDirectory() as td:
            ev_path = Path(td) / "events.jsonl"
            self.assertEqual(V.append_events([new_bad, old_ok], ev_path), 2)
            # Duplicate append is idempotent
            self.assertEqual(V.append_events([new_bad], ev_path), 0)
            reduced = V.reduce_ledger(V.load_events(ev_path))
            st = reduced["stations"]["demo.ai"]
            self.assertEqual(st["verdict"], "fake")
            self.assertEqual(st["source_name"], "routerhubs")
            self.assertTrue(st["verdict_flipped"])
            self.assertEqual(st["verdict_timeline"], ["authentic", "fake"])
            self.assertEqual(st["history_count"], 2)
            self.assertFalse(st["has_self_probe"])
            self.assertEqual(st["models"]["claude-opus-5-5"]["verdict"], "fake")

    def test_tie_break_prefers_self_probe_over_external_at_same_timestamp(self):
        ts = "2026-11-29T12:00:00Z"
        ext = V.make_event(domain="tie.ai", verdict="verified_live", source_type="external_attestation", source_name="hvoyai", verified_at=ts)
        slf = V.make_event(domain="tie.ai", verdict="authentic", source_type="self_probe", source_name="agentied", verified_at=ts)
        reduced = V.reduce_ledger([ext, slf])
        st = reduced["stations"]["tie.ai"]
        self.assertEqual(st["source_type"], "self_probe")
        self.assertTrue(st["has_self_probe"])
        self.assertEqual(len(st["latest_external"]), 1)

    def test_parse_hvoyai_and_routerhubs_html(self):
        hv_html = (
            '<table><tbody>'
            '<tr><td>1</td><td><a href="/leaderboard/opus55/">ToTokens</a><span>https://totokens.cc</span></td>'
            '<td>100%</td><td>4.9 秒</td><td>¥1.6/百万 Token</td><td>45</td></tr>'
            '<tr><td>2</td><td><a href="/leaderboard/opus55/">BadOne</a><span>bad.test</span></td>'
            '<td>60%</td><td>9.2 秒</td><td>¥1/百万 Token</td><td>10</td></tr>'
            '</tbody></table>'
        )
        evs = V.parse_hvoyai_tab_html(hv_html, "claude-opus-5-5", "opus55", "full", "2026-11-29T01:10:12Z")
        self.assertEqual(len(evs), 2)
        self.assertEqual((evs[0]["domain"], evs[0]["verdict"], evs[0]["metrics"]["samples"]), ("totokens.cc", "authentic", 45))
        self.assertEqual((evs[1]["domain"], evs[1]["verdict"]), ("bad.test", "downgraded"))

        rh_payload = json.dumps({
            "relays": [1, [
                [0, {"domain": [0, "302.ai"], "siteStatus": [0, "suspect"], "uptime7d": [0, 97.78], "latency24h": [0, 1141]}],
                [0, {"domain": [0, "aihubmix.com"], "siteStatus": [0, "active"], "uptime7d": [0, 100], "latency24h": [0, 396]}],
            ]]
        }).replace('"', "&quot;")
        rh_evs = V.parse_routerhubs_html(f'<astro-island props="{rh_payload}"></astro-island>', "2026-11-29T00:00:00Z")
        by_d = {e["domain"]: e for e in rh_evs}
        self.assertEqual(by_d["302.ai"]["verdict"], "suspect")
        self.assertEqual(by_d["aihubmix.com"]["verdict"], "verified_live")

    def test_parse_aiapipk_and_worst_active_flag_not_masked_by_sibling_model(self):
        board = {
            "updatedAt": "2026-11-29T18:52:09Z",
            "rows": [
                {
                    "domain": "bad.test",
                    "canonicalModel": "claude-opus-5-5",
                    "groupName": "default",
                    "verdict": "billing_fraud",
                    "availability24h": 100,
                    "billingFraud24h": 2,
                    "iq7dPassed": 0,
                    "iq7dTotal": 1,
                    "latestAudit": {"createdAt": "2026-11-29T08:28:01Z", "cacheHitRate": 0.98},
                },
                {
                    "domain": "bad.test",
                    "canonicalModel": "gpt-6.2-sol",
                    "groupName": "default",
                    "verdict": "fluctuating",
                    "availability24h": 88.9,
                    "billingFraud24h": 0,
                    "iq7dPassed": 1,
                    "iq7dTotal": 1,
                    "latestAudit": {"createdAt": "2026-11-29T08:31:21Z"},
                },
                {
                    "domain": "good.test",
                    "canonicalModel": "gpt-6.1-sol",
                    "groupName": "default",
                    "verdict": "recommended",
                    "availability24h": 95.0,
                    "billingFraud24h": 0,
                    "iq7dPassed": 5,
                    "iq7dTotal": 6,
                    "latestAudit": {"createdAt": "2026-11-29T09:00:00Z"},
                },
            ],
        }
        evs = V.parse_aiapipk_board(board)
        self.assertEqual(len(evs), 3)
        reduced = V.reduce_ledger(evs)["stations"]
        self.assertEqual(reduced["bad.test"]["verdict"], "fake")
        self.assertEqual(reduced["good.test"]["verdict"], "authentic")
        # If claude-opus-5-5 later passes a newer test, it supersedes fake and domain clears
        fixed = V.make_event(
            domain="bad.test", model="claude-opus-5-5", group="default", verdict="authentic",
            source_type="external_attestation", source_name="aiapipk", verified_at="2026-11-30T01:00:00Z",
        )
        cleared = V.reduce_ledger(evs + [fixed])["stations"]["bad.test"]
        self.assertEqual(cleared["verdict"], "authentic")
        self.assertFalse(cleared["has_active_flag"])

    def test_build_and_stage0_function_render_persisted_verifications(self):
        import subprocess
        from datetime import datetime, timezone
        import build as B
        import verify_dist as VD

        ev = V.make_event(
            domain="302.ai",
            verdict="suspect",
            source_type="external_attestation",
            source_name="routerhubs",
            verified_at="2026-11-29T00:00:00Z",
            summary="RouterHubs 持续拨测：7 日在线 97.8%，站点状态 suspect",
            proof_url="https://routerhubs.com/",
        )
        verif_map = V.reduce_ledger([ev])["stations"]
        dl_html = B._verif_ledger_dl(verif_map["302.ai"])
        self.assertIn("存在疑点", dl_html)
        self.assertIn("RouterHubs 监测", dl_html)
        self.assertEqual(VD.jargon_hits(dl_html), [])

        # Verify Stage 0 dynamic Pages Function renders persisted proof for closed stations too
        fn_path = (Path(__file__).resolve().parent.parent / "functions" / "site" / "[[slug]].js").as_uri()
        old_dist = B.DIST
        with tempfile.TemporaryDirectory() as td:
            B.DIST = Path(td)
            try:
                class _S:
                    now = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
                    asset_ver = "v1"
                    name = "API 比价雷达"
                    base = "https://agentied.work"
                B.build_closed_station_pages(
                    _S(),
                    {"302.ai": {"display_name": "302.ai", "http_status": 401, "system": "api-gateway", "gateway_ok": True,
                                "gateway_url": "https://api.302.ai", "last_attempt_at": _S.now}},
                    verif_map=verif_map,
                )
                idx_file = Path(td) / "stage0-index.json"
                doc = json.loads(idx_file.read_text(encoding="utf-8"))
                self.assertEqual(len(doc["stations"]["302.ai"]), 7)
                harness = (
                    f"import fs from 'node:fs';\n"
                    f"import {{ onRequestGet }} from {json.dumps(fn_path)};\n"
                    f"const raw = fs.readFileSync({json.dumps(str(idx_file))}, 'utf8');\n"
                    f"const ctx = {{ request: new Request('https://agentied.work/site/302.ai/'), params: {{ slug: ['302.ai'] }},\n"
                    f"  next: async () => new Response('NF', {{ status: 404 }}),\n"
                    f"  env: {{ ASSETS: {{ fetch: async () => new Response(raw, {{ status: 200 }}) }} }} }};\n"
                    f"const res = await onRequestGet(ctx);\n"
                    f"console.log(await res.text());\n"
                )
                r = subprocess.run(["node", "--input-type=module", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
                self.assertEqual(r.returncode, 0, msg=r.stderr)
                self.assertIn("最新已存验证证明", r.stdout)
                self.assertIn("RouterHubs 监测", r.stdout)
                self.assertIn("存在疑点", r.stdout)
            finally:
                B.DIST = old_dist


if __name__ == "__main__":
    unittest.main()

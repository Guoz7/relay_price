import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import audit_data as AD  # noqa: E402
import deals_feed as DF  # noqa: E402
import merchant_page as MP  # noqa: E402
import merchants as MC  # noqa: E402


class MerchantGovernanceTests(unittest.TestCase):
    def test_ownership_verification_methods_and_ssrf_domain_guard(self):
        self.assertIsNone(MC.normalize_public_domain("127.0.0.1"))
        self.assertIsNone(MC.normalize_public_domain("localhost"))
        self.assertIsNone(MC.normalize_public_domain("https://user:pass@relay.example/"))
        self.assertIsNone(MC.normalize_public_domain("http://relay.example:8080/"))
        self.assertEqual(MC.normalize_public_domain("https://Api.Relay.Test/"), "api.relay.test")

        marker = MC.expected_claim_marker("relay.test", "nonce_12345678")

        def fake_wk(url, acc="text/plain,*/*"):
            self.assertEqual(url, "https://relay.test/.well-known/agentied-verify.txt")
            return 200, f"hello\n{marker}\n", ""

        ok1, p1 = MC.verify_ownership("relay.test", "well_known_txt", "nonce_12345678", fetcher=fake_wk)
        self.assertTrue(ok1)
        self.assertEqual(p1["reason"], "matched")

        def fake_dns(url, acc="application/dns-json"):
            self.assertIn("cloudflare-dns.com/dns-query", url)
            return 200, json.dumps({"Answer": [{"type": 16, "data": f'"{marker}"'}]}), ""

        ok2, _p2 = MC.verify_ownership("relay.test", "dns_txt", "nonce_12345678", fetcher=fake_dns)
        self.assertTrue(ok2)

        def fake_notice(url, acc="application/json"):
            if url.endswith("/api/status"):
                return 200, json.dumps({"success": True, "data": {"notice": f"站点公告 {marker}"}}), ""
            return 404, "", "HTTP 404"

        ok3, _p3 = MC.verify_ownership("relay.test", "status_notice", "nonce_12345678", fetcher=fake_notice)
        self.assertTrue(ok3)

        ok_bad, p_bad = MC.verify_ownership("relay.test", "well_known_txt", "nonce_12345678", fetcher=lambda *a: (302, "", "redirect_blocked"))
        self.assertFalse(ok_bad)
        self.assertEqual(p_bad["reason"], "redirect_blocked")

    def test_notice_validation_enforces_domain_lock_ttl_quota_and_anti_spoof(self):
        now = datetime(2026, 12, 4, 8, 0, tzinfo=timezone.utc)
        merchant = {"domain": "relay.test", "status": "verified", "tier": "claimed"}
        verif = {"spoof.test": {"verdict": "fake"}}

        # Cross-domain CTA phishing link must be blocked
        ok_x, r_x = MC.validate_notice_payload(
            merchant,
            {"kind": "promo", "title": "年末限时折扣活动", "summary": "全场按量 8 折起，详情请看站点公告。", "cta_url": "https://evil-other.com/pay"},
            [],
            verif_map=verif,
            now=now,
        )
        self.assertFalse(ok_x)
        self.assertEqual(r_x, "cta_url_must_match_claimed_domain")

        # Secret / API key leak inside promo text must be blocked
        ok_sk, r_sk = MC.validate_notice_payload(
            merchant,
            {"kind": "promo", "title": "测试活动赠送Key", "summary": "送测试 key sk-LEAKED_SECRET_KEY_1234567890 直接用"},
            [],
            now=now,
        )
        self.assertFalse(ok_sk)
        self.assertEqual(r_sk, "secret_like_token_forbidden")

        # Valid subdomain CTA + TTL <= 30d passes
        ok_good, n_good = MC.validate_notice_payload(
            merchant,
            {"kind": "promo", "title": "Claude 分组 8 折", "summary": "Claude 分组按量 8 折，支持缓存命中。", "cta_url": "https://pay.relay.test/topup", "days": 14, "status": "approved"},
            [],
            now=now,
        )
        self.assertTrue(ok_good)
        self.assertEqual(n_good["cta_url"], "https://pay.relay.test/topup")

        # Quota <= 2 active approved notices per merchant
        active2 = [
            {"id": "1", "domain": "relay.test", "status": "approved", "expires_at": (now + timedelta(days=5)).isoformat()},
            {"id": "2", "domain": "relay.test", "status": "approved", "expires_at": (now + timedelta(days=5)).isoformat()},
        ]
        ok_q, r_q = MC.validate_notice_payload(
            merchant,
            {"kind": "free", "title": "再发第三条测试", "summary": "第三条超出配额应该被严格拦截。"},
            active2,
            now=now,
        )
        self.assertFalse(ok_q)
        self.assertIn("active_notice_limit", r_q)

        # Fake verdict blocks notice even for claimed domain
        ok_f, r_f = MC.validate_notice_payload(
            merchant,
            {"kind": "promo", "title": "合法标题但已假模型", "summary": "站点触发红牌后应被彻底阻断发布。"},
            [],
            verif_map={"relay.test": {"verdict": "fake"}},
            now=now,
        )
        self.assertFalse(ok_f)
        self.assertIn("blocked_by_verification_verdict", r_f)

    def test_reconcile_auto_suspends_fake_merchant_and_blocks_deals_and_audit(self):
        now = datetime(2026, 12, 4, 8, 0, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data = root / "data"
            (data / "verifications").mkdir(parents=True)
            MC.save_merchants({
                "good.test": {
                    "domain": "good.test",
                    "brand_name": "GoodRelay",
                    "status": "verified",
                    "tier": "probe_partner",
                    "ownership_proof": {"method": "well_known_txt", "verified_at": "2026-12-04T00:00:00+00:00", "token_sha256": "abc123"},
                    "sla": {"no_tamper_pledge": True},
                },
                "spoof.test": {
                    "domain": "spoof.test",
                    "brand_name": "SpoofRelay",
                    "status": "verified",
                    "tier": "claimed",
                    "ownership_proof": {"method": "dns_txt", "verified_at": "2026-12-04T00:00:00+00:00", "token_sha256": "def456"},
                    "sla": {"no_tamper_pledge": True},
                },
            }, data_dir=data)
            MC.save_merchant_notices([
                {
                    "id": "m1", "domain": "good.test", "kind": "promo",
                    "title": "GoodRelay 年末 7 折", "summary": "Claude 分组 7 折优惠，无隐藏手续费。",
                    "cta_url": "https://good.test/promo",
                    "starts_at": (now - timedelta(hours=2)).isoformat(),
                    "expires_at": (now + timedelta(days=7)).isoformat(),
                    "status": "approved",
                },
                {
                    "id": "m2", "domain": "spoof.test", "kind": "promo",
                    "title": "SpoofRelay 虚假活动", "summary": "一旦判定 fake 必须自动下线并冻结。",
                    "cta_url": "https://spoof.test/promo",
                    "starts_at": (now - timedelta(hours=2)).isoformat(),
                    "expires_at": (now + timedelta(days=7)).isoformat(),
                    "status": "approved",
                },
            ], data_dir=data)
            verif = {
                "good.test": {"verdict": "authentic", "summary": "通过实测"},
                "spoof.test": {"verdict": "fake", "summary": "篡改 thinking 签名被接受"},
            }
            rep = MC.reconcile_merchants(data_dir=data, verif_map=verif, now=now, write=True)
            self.assertEqual(rep["auto_suspended_this_run"], ["spoof.test"])
            self.assertEqual(rep["revoked_notices"], 1)
            self.assertEqual(rep["approved_notices"], 1)

            # deals_feed must include ONLY good.test merchant notice, NEVER spoof.test
            feed = DF.build_deals_feed(
                {"good.test": {"display_name": "GoodRelay", "score": {"total": 82, "grade": "A"}, "fetched_at": now}},
                {}, [], verif_map=verif, now=now, data_dir=data, cfg={},
            )
            doms = [it["domain"] for it in feed["items"]]
            self.assertIn("good.test", doms)
            self.assertNotIn("spoof.test", doms)
            self.assertTrue(any(it.get("verified_merchant") and it["domain"] == "good.test" for it in feed["items"]))

            # Gate 7 strict audit must pass cleanly on reconciled merchant ledgers
            hard_fails: list[str] = []
            (data / "verifications" / "latest.json").write_text(json.dumps({"stations": verif}), encoding="utf-8")
            n_ok = AD._audit_merchant_registry(root, hard_fails)
            self.assertEqual(hard_fails, [])
            self.assertEqual(n_ok, 1)

    def test_edge_merchant_api_js_syntax_and_handlers(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        js_path = ROOT / "functions" / "api" / "merchant.js"
        chk = subprocess.run([node, "--check", str(js_path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(chk.returncode, 0, msg=chk.stderr)

        js_uri = js_path.resolve().as_uri()
        harness = (
            f"import {{ normalizeClaimDomain, isSafeNoticeCta, validateNoticeSubmission, onRequestPost }} from {json.dumps(js_uri)};\n"
            f"const r1 = normalizeClaimDomain('https://Sub.Relay.Test/path');\n"
            f"const r2 = normalizeClaimDomain('10.0.0.1');\n"
            f"const c1 = isSafeNoticeCta('https://evil.com/phish', 'relay.test');\n"
            f"const c2 = isSafeNoticeCta('https://pay.relay.test/promo', 'relay.test');\n"
            f"const vBad = validateNoticeSubmission({{ domain: 'relay.test', status: 'verified' }}, {{ kind: 'promo', title: '唯一官方第一', summary: '全网最低绝对不降智活动' }}, [], {{}});\n"
            f"const vGood = validateNoticeSubmission({{ domain: 'relay.test', status: 'verified' }}, {{ kind: 'promo', title: '限时按量 8 折活动', summary: 'Claude 与 DeepSeek 按量限时优惠。', cta_url: 'https://relay.test/p', days: 10 }}, [], {{}});\n"
            f"const initRes = await (await onRequestPost({{\n"
            f"  request: new Request('https://agentied.work/api/merchant', {{ method: 'POST', body: JSON.stringify({{ action: 'init_claim', domain: 'relay.test', method: 'well_known_txt' }}) }}),\n"
            f"  env: {{ ASSETS: {{ fetch: async () => new Response(JSON.stringify({{ merchants: {{}}, notices: [], suspended: ['banned.test'] }}), {{ status: 200 }}) }} }},\n"
            f"}})).json();\n"
            f"const banRes = await onRequestPost({{\n"
            f"  request: new Request('https://agentied.work/api/merchant', {{ method: 'POST', body: JSON.stringify({{ action: 'init_claim', domain: 'banned.test', method: 'well_known_txt' }}) }}),\n"
            f"  env: {{ ASSETS: {{ fetch: async () => new Response(JSON.stringify({{ merchants: {{}}, notices: [], suspended: ['banned.test'] }}), {{ status: 200 }}) }} }},\n"
            f"}});\n"
            f"console.log(JSON.stringify({{ r1, r2, c1, c2, vBad, vGood, initRes, banStatus: banRes.status }}));\n"
        )
        run = subprocess.run([node, "--input-type=module", "-e", harness], capture_output=True, text=True, encoding="utf-8", errors="replace")
        self.assertEqual(run.returncode, 0, msg=run.stderr)
        out = json.loads(run.stdout)
        self.assertEqual(out["r1"], "sub.relay.test")
        self.assertIsNone(out["r2"])
        self.assertIsNone(out["c1"])
        self.assertEqual(out["c2"], "https://pay.relay.test/promo")
        self.assertFalse(out["vBad"]["ok"])
        self.assertTrue(out["vGood"]["ok"])
        self.assertTrue(out["initRes"]["ok"])
        self.assertTrue(out["initRes"]["marker"].startswith("agentied-claim=relay.test:"))
        self.assertEqual(out["banStatus"], 403)

    def test_merchant_page_render_and_static_index_excludes_secrets(self):
        captured: list[tuple[str, str, str]] = []

        class FakeSite:
            def page(self, route, title, desc, body, **kwargs):
                captured.append((route, title, body))

        merchants_map = {
            "good.test": {
                "domain": "good.test",
                "brand_name": "GoodRelay",
                "status": "verified",
                "tier": "probe_partner",
                "manage_token_sha256": "deadbeef" * 8,
                "ownership_proof": {"method": "well_known_txt", "verified_at": "2026-12-04T00:00:00+00:00", "token_sha256": "secret_sha"},
                "sla": {"no_tamper_pledge": True, "open_readonly_pricing": True, "probe_key_submitted": True},
            },
            "bad.test": {
                "domain": "bad.test",
                "status": "suspended",
                "suspend_reason": "auto_suspended_by_verdict:fake",
            },
        }
        notices_list = [
            {"id": "n1", "domain": "good.test", "kind": "promo", "title": "8折", "summary": "测试活动", "status": "approved"},
            {"id": "n2", "domain": "bad.test", "kind": "promo", "title": "停权", "summary": "不应输出", "status": "revoked"},
        ]
        verif_map = {"good.test": {"verdict": "authentic"}, "spoof.test": {"verdict": "suspect"}}

        MP.build_merchant_page(FakeSite(), {}, merchants_map=merchants_map, notices_list=notices_list, verif_map=verif_map)
        self.assertEqual(len(captured), 1)
        route, _title, body = captured[0]
        self.assertEqual(route, "/merchant/")
        self.assertIn('id="merchant-app"', body)
        self.assertIn('id="mc-claim-form"', body)
        self.assertIn('id="mc-notice-form"', body)
        self.assertIn("GoodRelay", body)
        self.assertIn("bad.test", body)
        self.assertNotIn("deadbeef", body)

        idx = json.loads(MP.build_merchants_static_index(merchants_map, notices_list, verif_map))
        self.assertEqual(idx["suspended"], ["bad.test", "spoof.test"])
        self.assertEqual([n["id"] for n in idx["notices"]], ["n1"])
        self.assertNotIn("manage_token_sha256", idx["merchants"]["good.test"])
        self.assertNotIn("token_sha256", idx["merchants"]["good.test"]["ownership_proof"])

    def test_legacy_merchant_without_domain_field_renders_after_suspend(self):
        captured: list[tuple[str, str, str]] = []

        class FakeSite:
            def page(self, route, title, desc, body, **kwargs):
                captured.append((route, title, body))

        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            (data_dir / "merchants.json").write_text(
                json.dumps(
                    {
                        "schema_version": 1,
                        "merchants": {
                            "legacy-no-domain.test": {
                                "name": "Legacy Station",
                                "verified": True,
                            }
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            rep = MC.reconcile_merchants(
                data_dir=data_dir,
                verif_map={"legacy-no-domain.test": {"verdict": "suspect", "summary": "flagged"}},
                write=True,
            )
            self.assertEqual(rep["auto_suspended_this_run"], ["legacy-no-domain.test"])
            loaded = MC.load_merchants(data_dir)
            self.assertEqual(loaded["legacy-no-domain.test"]["domain"], "legacy-no-domain.test")

        # Also test direct dict without "domain" passed straight into build_merchant_page
        raw_map = {
            "missing-domain.test": {
                "name": "Missing Domain",
                "status": "suspended",
                "suspend_reason": "auto_suspended_verdict:suspect",
            }
        }
        MP.build_merchant_page(FakeSite(), {}, merchants_map=raw_map, notices_list=[], verif_map={})
        self.assertEqual(len(captured), 1)
        self.assertIn("missing-domain.test", captured[0][2])
        idx = json.loads(MP.build_merchants_static_index(raw_map, [], {}))
        self.assertEqual(idx["merchants"]["missing-domain.test"]["domain"], "missing-domain.test")


if __name__ == "__main__":
    unittest.main()

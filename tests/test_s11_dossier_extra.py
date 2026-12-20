"""Sprint 11 tests: station-contacts.csv NUL cleaning, fullNotice, pay backfill, SECRET_RE guard, tokenPath & sidecar."""
from __future__ import annotations

import gzip
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "v2" / "scripts"))
import build_model_evidence as BME  # noqa: E402


class S11DossierExtraUnitTests(unittest.TestCase):
    def test_load_station_contacts_csv_strips_nul_bom_and_excludes_personal_pii(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "station-contacts.csv"
            raw_csv = (
                "\ufeffdomain,first_seen,last_seen,qq_groups,qq_accounts,qq_link_sharers,"
                "telegram,wechat,discord,emails,docs_urls,support_urls,shop_urls,notice_excerpt\n"
                "alpha.test,2026-12-01,2026-12-16,"
                '"12345678; 23456789; 34567890",99887766,11223344,'
                '"https://t.me/alpha_ch; @alpha_bot; https://t.me/third_ignored",'
                '"wx_alpha1; VX:wx_alpha2; wx_third",'
                '"https://discord.gg/alpha1; https://discord.gg/alpha2",'
                '"owner@private.test",'
                '"javascript:alert(1); http://127.0.0.1/docs; http://alpha.test/http-doc; https://docs.alpha.test/guide",'
                '"https://support.alpha.test/help?token=leaked123; https://support.alpha.test/help",'
                '"https://shop.alpha.test/pay?api_key=abc; https://pay.ldxp.cn/shop/alpha",'
                '"<b>欢迎</b>使用\x00本站点，\x00支持支付宝与微信支付。"\n'
                "bad\x00host.test,2026-12-01,2026-12-16,,,,,,,,,,,\n"
            )
            csv_path.write_bytes(raw_csv.encode("utf-8"))
            parsed = BME.load_station_contacts_csv(csv_path)

            self.assertIn("alpha.test", parsed)
            rec = parsed["alpha.test"]
            # Must never retain personal emails or qq_accounts
            self.assertNotIn("emails", rec)
            self.assertNotIn("qq_accounts", rec)
            self.assertNotIn("owner@private.test", json.dumps(rec, ensure_ascii=False))
            self.assertNotIn("99887766", json.dumps(rec, ensure_ascii=False))

            # Capped counts & https preference & secret-URL rejection
            self.assertEqual(rec["qqGroups"], ["12345678", "23456789"])
            self.assertEqual(rec["telegram"], ["https://t.me/alpha_ch", "https://t.me/alpha_bot"])
            self.assertEqual(rec["wechat"], ["wx_alpha1", "wx_alpha2"])
            self.assertEqual(rec["discord"], "https://discord.gg/alpha1")
            self.assertEqual(rec["docsUrl"], "https://docs.alpha.test/guide")
            self.assertEqual(rec["supportUrl"], "https://support.alpha.test/help")
            self.assertEqual(rec["shopUrl"], "https://pay.ldxp.cn/shop/alpha")
            self.assertNotIn("\x00", rec["noticeExcerpt"])
            self.assertIn("支持支付宝与微信支付", rec["noticeExcerpt"])

    def test_full_notice_html_strip_length_600_and_secret_redaction(self):
        html_notice = (
            "<style>.x{color:red}</style><script>alert(1)</script>"
            "<div><h2>站点公告</h2><p>支持&nbsp;Claude &amp; DeepSeek 稳定直连。</p>"
            "<p>请勿泄漏密钥 sk-proj-1234567890abcdef 或 Bearer abcdefghijkl123456 "
            "或 token=supersecret999 或管理员邮箱 admin@secret.test</p></div>"
        )
        cleaned = BME.clean_full_notice([html_notice], max_len=600)
        assert cleaned is not None
        self.assertNotIn("<", cleaned)
        self.assertNotIn("alert(1)", cleaned)
        self.assertNotIn("color:red", cleaned)
        self.assertNotIn("sk-proj", cleaned)
        self.assertNotIn("Bearer", cleaned)
        self.assertNotIn("supersecret999", cleaned)
        self.assertNotIn("admin@secret.test", cleaned)
        self.assertNotIn("@", cleaned)
        self.assertIsNone(BME.CPT.SECRET_RE.search(cleaned))
        self.assertIn("站点公告", cleaned)
        self.assertIn("Claude & DeepSeek", cleaned)

        # Length boundary: keeps up to 600 chars (5x old 120-char excerpt) and truncates cleanly
        long_text = "稳定直连通道说明：" + ("极速响应无卡顿，" * 100)
        trimmed = BME.clean_full_notice([long_text], max_len=600)
        assert trimmed is not None
        self.assertEqual(len(trimmed), 600)
        self.assertTrue(trimmed.endswith("…"))

        # Pure boilerplate or pure secret returns None
        self.assertIsNone(BME.clean_full_notice(["<p>欢迎使用</p>", "sk-1234567890abcdef"]))

    def test_sanitize_public_url_rejects_unsafe_schemes_private_hosts_and_secret_params(self):
        rejected = [
            "javascript:alert(1)",
            "data:text/html,<script>1</script>",
            "http://localhost:3000/docs",
            "http://127.0.0.1/docs",
            "http://10.0.0.1/shop",
            "http://192.168.1.5/shop",
            "http://172.16.0.2/shop",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/docs",
            "https://internal.local/docs",
            "https://user:pass@docs.example.com/",
            "https://shop.example.com/pay?user_id=2&token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyIjoxfQ.sig",
            "https://shop.example.com/pay?api_key=abc123",
            "https://qun.qq.com/share?authKey=abc123",
            "https://docs.example.com/" + "a" * 52,
        ]
        for url in rejected:
            self.assertIsNone(BME.sanitize_public_url(url), f"Should reject {url!r}")

        self.assertEqual(
            BME.pick_public_url("http://docs.example.com/a", "https://docs.example.com/b"),
            "https://docs.example.com/b",
        )
        self.assertEqual(
            BME.pick_public_url("http://docs.example.com/only-http"),
            "http://docs.example.com/only-http",
        )

    def test_pay_method_backfill_negation_guard(self):
        self.assertEqual(
            BME.extract_pay_methods_from_notice("本平台支持支付宝充值，暂不支持微信支付与USDT，已停止卡密兑换"),
            ["alipay"],
        )
        self.assertEqual(
            BME.extract_pay_methods_from_notice("暂不支持支付宝和微信支付；已停止USDT充值"),
            [],
        )
        self.assertEqual(
            BME.extract_pay_methods_from_notice("支持支付宝、微信支付、TRC20 USDT 和发卡网购买卡密"),
            ["alipay", "wechat_pay", "usdt", "card"],
        )
        # Non-payment WeChat mention must NOT false-positive as wechat_pay
        self.assertEqual(
            BME.extract_pay_methods_from_notice("遇到问题请加微信客服联系，关注微信公众号获取通知"),
            [],
        )

    def test_token_path_and_login_methods_and_checked_json_secret_block(self):
        self.assertEqual(BME.derive_token_path("sub2api"), "/keys")
        self.assertEqual(BME.derive_token_path(None, {"version": "sub2api-v1.4"}), "/keys")
        self.assertEqual(BME.derive_token_path(None, None, "Sub2API v1.2"), "/keys")
        self.assertEqual(BME.derive_token_path("new-api"), "/console/token")
        self.assertEqual(BME.derive_token_path("one-api"), "/console/token")
        self.assertEqual(BME.derive_token_path("done-hub"), "/console/token")
        self.assertEqual(BME.derive_token_path("voapi"), "/console/token")
        self.assertEqual(BME.derive_token_path(None), "/console/token")

        self.assertEqual(
            BME.extract_login_methods({
                "email_verification": True,
                "github_oauth": True,
                "linuxdo_oauth": True,
                "telegram_oauth": True,
                "wechat_login": True,
                "oidc_enabled": True,
            }),
            ["email", "github", "linuxdo", "telegram", "wechat", "oidc"],
        )
        self.assertEqual(BME.extract_login_methods({}), [])

        # CPT.checked_json hard gate blocks any raw secret that bypasses field builders
        with self.assertRaises(ValueError):
            BME.serialize_station_dossier_extra({
                "leak.test": {"fullNotice": "raw key sk-abcdefghij123456"},
            })


class S11DossierExtraIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.ops = self.data / "ops"
        self.ops.mkdir()
        self.raw = self.data / "raw"
        self.raw.mkdir()
        self.snap = self.data / "snap"
        self.snap.mkdir()
        self.enterContext(
            mock.patch.multiple(
                BME,
                DATA_DIR=self.data,
                RAW_DIR=self.raw,
                SNAP_DIR=self.snap,
                POSTLOGIN_FACTS_FILE=self.ops / "postlogin-l1-l2-facts.json",
                SIGNUP_BONUS_FACTS_FILE=self.ops / "signup-bonus-facts.json",
                OVERALL_STABILITY_FACTS_FILE=self.ops / "overall-stability-facts.json",
                PUBLIC_TELEMETRY_FACTS_FILE=self.ops / "public-telemetry-facts.json",
                MODEL_TRAFFIC_FACTS_FILE=self.ops / "model-traffic-facts.json",
                PIPELINE_MANIFEST_FILE=self.ops / "pipeline-manifest.json",
                EXTERNAL_MONITORS_FACTS_FILE=self.ops / "external-monitors-facts.json",
            )
        )
        self.log = self.enterContext(redirect_stdout(io.StringIO()))

    def test_main_emits_sidecar_backfills_pay_and_preserves_29_tuple_schema(self):
        rows = [
            ["sub.test", "SubStation", "A", 90, 1, "active", 0] + [None] * 11,
            ["new.test", "NewStation", "A", 88, 1, "active", 0] + [None] * 11,
        ]
        (self.snap / "stations.json").write_text(json.dumps({"rows": rows}), encoding="utf-8")

        (self.ops / "station-contacts.csv").write_bytes(
            (
                "\ufeffdomain,qq_groups,qq_accounts,telegram,wechat,discord,emails,docs_urls,support_urls,shop_urls,notice_excerpt\n"
                "sub.test,100200300,555666,https://t.me/sub_group,wx_sub,https://discord.gg/sub1,me@sub.test,"
                "https://docs.sub.test,https://help.sub.test,https://shop.sub.test,\x00Sub公告\n"
                "new.test,200300400,,https://t.me/new_group,,,me@new.test,https://docs.new.test,,https://shop.new.test,\n"
            ).encode("utf-8")
        )

        with gzip.open(self.raw / "sub.test.json.gz", "wt", encoding="utf-8") as fh:
            json.dump({
                "domain": "sub.test",
                "system": "sub2api",
                "status": {
                    "notice": "<p>支持支付宝和USDT充值，暂不支持微信支付。密钥 sk-hidden12345678</p>",
                    "github_oauth": True,
                    "oidc_enabled": True,
                    "email_verification": True,
                    "top_up_link": "https://pay.sub.test/topup",
                },
                "pricing": {"data": []},
            }, fh)

        with gzip.open(self.raw / "new.test.json.gz", "wt", encoding="utf-8") as fh:
            json.dump({
                "domain": "new.test",
                "system": "new-api",
                "status": {
                    "version": "v0.6.1",
                    "footer_html": "<footer>官方发卡网购卡密，支持微信支付，已停止支付宝</footer>",
                    "linuxdo_oauth": True,
                    "telegram_oauth": True,
                    "wechat_login": True,
                },
                "pricing": {"data": []},
            }, fh)

        BME.main()

        # 1. Original 29-tuple evidence-stations.json preserved & payMethods backfilled
        ev_doc = json.loads((self.snap / "evidence-stations.json").read_text(encoding="utf-8"))
        self.assertEqual(ev_doc["schema"], 3)
        self.assertTrue(all(len(v) == 29 for v in ev_doc["s"].values()))
        self.assertEqual(ev_doc["s"]["sub.test"][9], ["alipay", "usdt", "online"])
        self.assertEqual(ev_doc["s"]["new.test"][9], ["wechat_pay", "card"])

        # 2. Sidecar station-dossier-extra.json written, compact, secret-free, schema-valid
        sidecar_path = self.snap / "station-dossier-extra.json"
        self.assertTrue(sidecar_path.is_file())
        sidecar_raw = sidecar_path.read_text(encoding="utf-8")
        self.assertLessEqual(len(sidecar_raw.encode("utf-8")), BME.DOSSIER_EXTRA_MAX_BYTES)
        self.assertIsNone(BME.CPT.SECRET_RE.search(sidecar_raw))
        self.assertNotIn("me@sub.test", sidecar_raw)
        self.assertNotIn("555666", sidecar_raw)

        sidecar = json.loads(sidecar_raw)
        self.assertEqual(sidecar["schema"], "station_dossier_extra_v1")
        self.assertIn("generatedAt", sidecar)

        sub = sidecar["byDomain"]["sub.test"]
        self.assertEqual(sub["tokenPath"], "/keys")
        self.assertEqual(sub["shopUrl"], "https://pay.sub.test/topup")
        self.assertEqual(sub["docsUrl"], "https://docs.sub.test")
        self.assertEqual(sub["supportUrl"], "https://help.sub.test")
        self.assertEqual(sub["qqGroups"], ["100200300"])
        self.assertEqual(sub["telegram"], ["https://t.me/sub_group"])
        self.assertEqual(sub["wechat"], ["wx_sub"])
        self.assertEqual(sub["discord"], "https://discord.gg/sub1")
        self.assertEqual(sub["loginMethods"], ["email", "github", "oidc"])
        self.assertIn("支持支付宝和USDT充值", sub["fullNotice"])
        self.assertNotIn("sk-hidden", sub["fullNotice"])

        new_st = sidecar["byDomain"]["new.test"]
        self.assertEqual(new_st["tokenPath"], "/console/token")
        self.assertEqual(new_st["loginMethods"], ["email", "linuxdo", "telegram", "wechat"])


if __name__ == "__main__":
    unittest.main()

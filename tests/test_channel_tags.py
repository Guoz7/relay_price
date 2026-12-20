"""Unit & integration tests for tools/channel_tags.py and Schema 3 build_model_evidence.py."""
from __future__ import annotations

import gzip
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import channel_tags as CT  # noqa: E402


def _load_build_model_evidence():
    mod_path = ROOT / "v2" / "scripts" / "build_model_evidence.py"
    spec = importlib.util.spec_from_file_location("build_model_evidence_mod", mod_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


BME = _load_build_model_evidence()


class LockedBitmaskContractTests(unittest.TestCase):
    def test_channel_tag_bits_locked_0_to_14(self):
        expected = [
            ("official_direct", 1),
            ("cloud_enterprise", 2),
            ("aistudio", 4),
            ("ccmax_pool", 8),
            ("codex_pool", 16),
            ("kiro", 32),
            ("ide_proxy", 64),
            ("antigravity", 128),
            ("cli_channel", 256),
            ("official_reverse", 512),
            ("promo_mix", 1024),
            ("welfare_free", 2048),
            ("high_cache", 4096),
            ("anti_trunc", 8192),
            ("no_distill", 16384),
        ]
        self.assertEqual(len(CT.CHANNEL_TAG_BITS), 15)
        self.assertEqual(list(CT.CHANNEL_TAG_BITS.items()), expected)
        self.assertEqual(list(CT.CHANNEL_TAG_ORDER), [k for k, _ in expected])

    def test_feature_flags_locked_0_to_10(self):
        expected = [
            ("github_oauth", 1),
            ("linuxdo_oauth", 2),
            ("telegram_oauth", 4),
            ("wechat_login", 8),
            ("checkin_enabled", 16),
            ("web_playground", 32),
            ("enable_drawing", 64),
            ("enable_task", 128),
            ("purchase_subscription_enabled", 256),
            ("self_use_mode_enabled", 512),
            ("hasShot", 1024),
        ]
        self.assertEqual(len(CT.FEATURE_FLAGS), 11)
        self.assertEqual(list(CT.FEATURE_FLAGS.items()), expected)

    def test_mask_and_tag_roundtrip_and_invalid_inputs(self):
        tags = ["official_direct", "kiro", "no_distill"]
        mask = CT.tags_to_mask(tags + ["unknown_tag", ""])
        self.assertEqual(mask, 1 | 32 | 16384)
        self.assertEqual(CT.mask_to_tags(mask), tags)
        self.assertEqual(CT.mask_to_tags(0), [])
        self.assertEqual(CT.mask_to_tags(-1), [])
        self.assertEqual(CT.mask_to_tags(True), [])  # type: ignore[arg-type]
        self.assertEqual(CT.extract_channel_mask(None), 0)
        self.assertEqual(CT.extract_channel_mask(""), 0)
        self.assertEqual(CT.extract_channel_tags("   "), [])


class ChannelTaxonomyMatchersTests(unittest.TestCase):
    def test_all_15_channel_bits_positive_matches(self):
        cases = [
            ("official_direct", ["官转", "官方直连", "官方key", "官key", "原生直连", "官网直连", "Official API", "正价通道", "企业专属", "企业直连", "Enterprise Claude", "独享", "官号", "国内直连", "官方中转", "官方编程", "自部署"]),
            ("cloud_enterprise", ["AWS Bedrock", "Vertex-Claude", "Verter-gemini", "Verterx渠道Claude", "GCP通道", "Azure-GPT", "az资源", "az渠道", "az-1", "谷歌云", "亚马逊云", "微软云"]),
            ("aistudio", ["Aistudio-Gemini-1", "AI Studio", "ai_studio", "ai-studio", "ais-1", "ais渠道"]),
            ("ccmax_pool", ["ccmax", "cc-max", "cmax", "Claude Max", "claude_code_max", "max池", "max号池", "cc号池", "cc池", "cc-pro", "cc专属", "claude-pro池", "anthropic-pool", "claude-code-only"]),
            ("codex_pool", ["codex", "codex-pro", "codex专属", "不降智Codex(带检测)", "gpt-plus", "gpt-pro池", "plus池", "pro池", "team池", "订阅池", "号池", "账号池", "拼车", "家庭组", "oauth池", "cookie池", "特殊供应", "ChatGPT-Plus", "chatgpt_pro"]),
            ("kiro", ["kiro", "krio", "Claude krio 0.3x", "正价kiro", "正价krio"]),
            ("ide_proxy", ["cursor", "Cline", "cline-api", "composer", "windsurf", "augment", "copilot", "trae", "warp", "qoder", "roo-code", "ide反代"]),
            ("antigravity", ["Antigravity", "反重力", "anti和kiro渠道", "anti渠道", "anti-gemini", "ag渠道", "ag反代"]),
            ("cli_channel", ["gemini-cli", "claude_cli", "codex cli", "grok-cli", "gpt-cli", "cli-gemini", "cli渠道", "cli反代", "cli-1"]),
            ("official_reverse", ["官逆", "官方逆向", "逆向", "反代", "reverse", "web逆向", "网页版", "web-proxy", "cookie反代", "镜像反代"]),
            ("promo_mix", ["特惠", "特价", "特供", "限时", "促销", "超低价", "低价", "跑量", "混池", "活动", "秒杀", "不稳定", "很不稳定", "无兜底", "不补", "promo-1", "cheap", "折价", "特卖"]),
            ("welfare_free", ["公益", "福利", "免费", "白嫖", "体验", "试用", "测试", "free", "free-tier", "welfare"]),
            ("high_cache", ["高缓存", "原生缓存", "缓存折扣", "90%缓存", "高命中缓存"]),
            ("anti_trunc", ["抗截断", "防截断", "无注入", "不注入"]),
            ("no_distill", ["禁止蒸馏", "严禁蒸馏", "请勿蒸馏", "勿蒸馏", "反蒸馏"]),
        ]
        for expected_tag, samples in cases:
            bit = CT.CHANNEL_TAG_BITS[expected_tag]
            for sample in samples:
                mask = CT.extract_channel_mask(sample)
                self.assertTrue(
                    mask & bit,
                    f"Expected {expected_tag} (bit {bit}) for {sample!r}, got tags={CT.mask_to_tags(mask)}",
                )

    def test_wild_real_world_combos(self):
        self.assertEqual(
            set(CT.extract_channel_tags("anti和kiro渠道")),
            {"antigravity", "kiro"},
        )
        self.assertEqual(
            set(CT.extract_channel_tags("Verter-gemini 抗截断 高缓存")),
            {"cloud_enterprise", "anti_trunc", "high_cache"},
        )
        self.assertEqual(
            set(CT.extract_channel_tags("Claude krio 0.3x 特惠")),
            {"kiro", "promo_mix"},
        )
        self.assertEqual(
            set(CT.extract_channel_tags("不降智Codex(带检测) 禁止蒸馏")),
            {"codex_pool", "no_distill"},
        )
        self.assertEqual(
            set(CT.extract_channel_tags("Claude-Vertex官逆渠道")),
            {"cloud_enterprise", "official_reverse"},
        )

    def test_strict_negative_guards(self):
        # MiniMax must NEVER trigger ccmax_pool
        for sample in ["MiniMax", "minimax-h3", "MiniMax-M1", "mini_max", "MiniMax池"]:
            tags = CT.extract_channel_tags(sample)
            self.assertNotIn("ccmax_pool", tags, f"False positive ccmax_pool on {sample!r}")

        # 官逆 / 官方逆向 must trigger official_reverse, NOT official_direct
        for sample in ["官逆", "官方逆向", "Claude官逆", "official-reverse"]:
            tags = CT.extract_channel_tags(sample)
            self.assertIn("official_reverse", tags, f"Missing official_reverse on {sample!r}")
            self.assertNotIn("official_direct", tags, f"False positive official_direct on {sample!r}")

        # 正价kiro / 正价krio must trigger kiro, NOT official_direct
        for sample in ["正价kiro", "正价 kiro", "正价krio", "C2-Claude组【正价kiro】"]:
            tags = CT.extract_channel_tags(sample)
            self.assertIn("kiro", tags, f"Missing kiro on {sample!r}")
            self.assertNotIn("official_direct", tags, f"False positive official_direct on {sample!r}")

        # 可蒸馏 / 蒸馏专用 must NOT trigger no_distill
        for sample in ["可蒸馏", "cc max（可蒸馏）", "蒸馏专用", "允许蒸馏"]:
            tags = CT.extract_channel_tags(sample)
            self.assertNotIn("no_distill", tags, f"False positive no_distill on {sample!r}")

        # 有注入 / 微注入 must NOT trigger anti_trunc
        for sample in ["有注入", "微注入", "提示词注入"]:
            tags = CT.extract_channel_tags(sample)
            self.assertNotIn("anti_trunc", tags, f"False positive anti_trunc on {sample!r}")

        # Word-boundary false-positive guards
        self.assertNotIn("cloud_enterprise", CT.extract_channel_tags("image-converter"))
        self.assertNotIn("cloud_enterprise", CT.extract_channel_tags("claws-draws"))
        self.assertNotIn("cloud_enterprise", CT.extract_channel_tags("bazaar crazy"))
        self.assertNotIn("official_direct", CT.extract_channel_tags("unofficial-proxy"))
        self.assertNotIn("aistudio", CT.extract_channel_tags("raise aisle"))
        self.assertNotIn("antigravity", CT.extract_channel_tags("antivirus anthropic"))
        self.assertNotIn("welfare_free", CT.extract_channel_tags("freedom freelance"))
        self.assertNotIn("promo_mix", CT.extract_channel_tags("promotion cheaper"))


class FeatureFlagsAndHelpersTests(unittest.TestCase):
    def test_compute_feature_flags_all_11_bits(self):
        status = {
            "github_oauth": True,
            "linuxdo_oauth": False,
            "telegram_oauth": True,
            "wechat_login": True,
            "checkin_enabled": True,
            "web_playground": True,
            "enable_drawing": True,
            "enable_task": True,
            "self_use_mode_enabled": True,
        }
        enrichment = {
            "linuxdo_oauth_enabled": True,
            "purchase_subscription_enabled": True,
        }
        flags = CT.compute_feature_flags(status, enrichment, has_shot=True)
        self.assertEqual(flags, (1 << 11) - 1)
        self.assertEqual(CT.decode_feature_flags(flags), list(CT.FEATURE_FLAG_ORDER))
        self.assertEqual(CT.compute_feature_flags({}, {}, has_shot=False), 0)

    def test_system_label_formatting(self):
        self.assertEqual(
            BME.build_system_label("new-api", {}, {"version": "v1.0.0-rc.51-codex-20261207-wallet-cache"}),
            "New API v1.0.0-rc.51",
        )
        self.assertEqual(
            BME.build_system_label("new-api", {}, {"version": "0.5.8"}),
            "New API v0.5.8",
        )
        self.assertEqual(
            BME.build_system_label("new-api", {}, {"version": "v0.0.0"}),
            "New API",
        )
        self.assertEqual(
            BME.build_system_label("sub2api", {}, {}),
            "Sub2API",
        )
        self.assertEqual(
            BME.build_system_label("", {}, {"system_name": "RixAPI Pro", "version": ""}),
            "RixAPI",
        )
        lbl = BME.build_system_label("new-api", {}, {"version": "v1.0.0-rc.999999999999999"})
        self.assertIsNotNone(lbl)
        self.assertLessEqual(len(lbl), 24)

    def test_notice_excerpt_cleaning_and_boilerplate_skip(self):
        raw_html = "<p>欢迎使用！</p>"
        real = "### **重要公告** [点此查看](https://example.com) 支持 Claude 官转 & sk-abcdef1234567890 稳定运行"
        cleaned = BME.clean_notice_excerpt([raw_html, real], max_len=120)
        self.assertIsNotNone(cleaned)
        self.assertNotIn("<p>", cleaned)
        self.assertNotIn("https://", cleaned)
        self.assertNotIn("sk-abcdef", cleaned)
        self.assertIn("重要公告", cleaned)
        self.assertIn("点此查看", cleaned)
        self.assertIsNone(BME.clean_notice_excerpt(["欢迎使用", "暂无公告", "   "]))

    def test_parse_last_announcement_at(self):
        self.assertEqual(
            BME.parse_last_announcement_at({"last_announcement_at": "2026-12-08T05:30:00Z"}),
            "2026-12-08",
        )
        self.assertEqual(
            BME.parse_last_announcement_at(
                {"announcements": [{"publishDate": "2026-11-19"}, {"created_at": "2026-12-01T10:00:00Z"}]}
            ),
            "2026-12-01",
        )
        self.assertIsNone(BME.parse_last_announcement_at({}))

    def test_contact_badges_formatting_and_caps(self):
        badges = BME.build_contact_badges(
            {
                "qq_groups": ["123456789"],
                "telegram": ["https://t.me/myrelaybot"],
                "wechat": ["wxid_123"],
                "docs_urls": ["https://docs.example.com"],
                "shop_urls": ["https://shop.example.com"],
            },
            {},
            {"url": "https://status.example.com"},
        )
        self.assertEqual(badges, ["QQ群:123456789", "TG:@myrelaybot", "微信客服", "文档", "发卡网"])
        self.assertLessEqual(len(badges), 5)
        for b in badges:
            self.assertLessEqual(len(b), 22)

        tg_invite = BME.build_contact_badges({"telegram": ["https://t.me/+abcdef123"]}, {}, {"url": "https://s.example"})
        self.assertEqual(tg_invite, ["TG群", "状态页"])


class Schema3EvidenceBuilderIntegrationTests(unittest.TestCase):
    def test_schema3_end_to_end_and_missing_optional_files(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            raw_dir = data_dir / "raw"
            snap_dir = root / "snap"
            raw_dir.mkdir(parents=True)
            snap_dir.mkdir(parents=True)

            # Two stations in stations.json: alpha.example (has shot + rich groups) and beta.example (empty shots list)
            row_alpha = ["alpha.example", "Alpha", "A", 90.0, 1, "active", 2, "", 100.0, 50, 50, "llll", None, 50, 100, 1.0, 90.0, 1.0] + [None] * 24
            row_beta = ["beta.example", "Beta", "B", 80.0, 1, "active", 0, "", 100.0, 20, 20, "llll", None, 20, 100, 1.0, 80.0, 7.3] + [None] * 24
            (snap_dir / "stations.json").write_text(
                json.dumps({"schema": 2, "rows": [row_alpha, row_beta]}, ensure_ascii=False),
                encoding="utf-8",
            )
            (snap_dir / "core.json").write_text(
                json.dumps({"flagships": [{"slug": "claude-sonnet-5-5"}, {"slug": "deepseek-v3.2"}]}, ensure_ascii=False),
                encoding="utf-8",
            )
            (data_dir / "deep-enrichment.json").write_text(
                json.dumps({
                    "stations": {
                        "alpha.example": {
                            "system": "new-api",
                            "site_name": "Alpha Relay",
                            "registration_enabled": True,
                            "email_verify_enabled": True,
                            "turnstile_enabled": False,
                            "linuxdo_oauth_enabled": True,
                            "purchase_subscription_enabled": True,
                            "notice_excerpt": "<p>欢迎使用</p>",
                            "enriched_at": "2026-12-10T01:00:00Z",
                        }
                    }
                }, ensure_ascii=False),
                encoding="utf-8",
            )
            (data_dir / "station-contacts.json").write_text(
                json.dumps({
                    "stations": {
                        "alpha.example": {
                            "qq_groups": ["88886666"],
                            "telegram": ["https://t.me/alpha_relay"],
                            "docs_urls": ["https://docs.alpha.example"],
                            "business": {"pay_methods": ["alipay", "wechat"]},
                        }
                    }
                }, ensure_ascii=False),
                encoding="utf-8",
            )
            (data_dir / "status-pages.json").write_text(
                json.dumps({"stations": {"alpha.example": {"url": "https://status.alpha.example"}}}, ensure_ascii=False),
                encoding="utf-8",
            )
            (data_dir / "shots").mkdir(parents=True)
            (data_dir / "shots" / "manifest.json").write_text(
                json.dumps({
                    "stations": {
                        "alpha.example": {"shots": [{"kind": "pricing", "file": "alpha.example/pricing.webp"}]},
                        "beta.example": {"shots": []},
                    }
                }, ensure_ascii=False),
                encoding="utf-8",
            )

            alpha_raw = {
                "domain": "alpha.example",
                "system": "new-api",
                "fetched_at": "2026-12-10T08:00:00Z",
                "status": {
                    "version": "v1.0.0-rc.51-custom",
                    "github_oauth": True,
                    "checkin_enabled": True,
                    "web_playground": True,
                    "announcements": [
                        {
                            "date": "2026-12-09",
                            "title": "全线升级通知",
                            "excerpt": "新增 AWS 官转分组与高缓存通道，欢迎体验 https://alpha.example/news",
                        }
                    ],
                },
                "pricing": {
                    "usable_group": {
                        "default": "默认通道",
                        "aws-official": "AWS 官转直连 高缓存",
                        "kiro-cheap": "正价kiro 特惠渠道",
                        "ccmax": "Claude Max 禁止蒸馏",
                        "minimax": "MiniMax 国产模型",
                        "anti": "反重力 抗截断",
                        "extra-plain": "普通分组",
                    },
                    "group_ratio": {
                        "default": 1.0,
                        "aws-official": 1.5,
                        "kiro-cheap": 0.2,
                        "ccmax": 0.8,
                        "minimax": 0.5,
                        "anti": 0.4,
                        "extra-plain": 1.2,
                    },
                    "data": [
                        {
                            "model_name": "claude-sonnet-5-5",
                            "enable_groups": ["default", "aws-official", "kiro-cheap", "ccmax", "anti", "extra-plain"],
                            "supported_endpoint_types": ["anthropic", "openai"],
                        }
                    ],
                },
            }
            with gzip.open(raw_dir / "alpha.example.json.gz", "wt", encoding="utf-8") as fh:
                json.dump(alpha_raw, fh, ensure_ascii=False)

            with (
                mock.patch.object(BME, "DATA_DIR", data_dir),
                mock.patch.object(BME, "POSTLOGIN_FACTS_FILE", data_dir / "ops" / "postlogin-l1-l2-facts.json"),
                mock.patch.object(BME, "RAW_DIR", raw_dir),
                mock.patch.object(BME, "SNAP_DIR", snap_dir),
            ):
                BME.main()

            st_doc = json.loads((snap_dir / "evidence-stations.json").read_text(encoding="utf-8"))
            self.assertEqual(st_doc["schema"], 3)
            self.assertIn("alpha.example", st_doc["s"])
            self.assertIn("beta.example", st_doc["s"])

            a_tup = st_doc["s"]["alpha.example"]
            self.assertEqual(len(a_tup), 29)
            self.assertEqual(a_tup[25:], [None, None, None, None])
            # Indices 0..14 preserved
            self.assertEqual(a_tup[1], "2026-12-10T08:00:00Z")
            self.assertEqual(a_tup[2], "UNKNOWN")
            self.assertEqual(a_tup[8], 1 | 2 | 4)  # regKnown + regEnabled + emailVerify
            self.assertEqual(a_tup[9], ["alipay", "wechat"])
            self.assertEqual(a_tup[10], "FULL")
            self.assertEqual(a_tup[12], "https://status.alpha.example")

            # Indices 15..21 Schema 3 fields
            a_mask = a_tup[15]
            a_tags = set(CT.mask_to_tags(a_mask))
            for expected_tag in (
                "official_direct",
                "cloud_enterprise",
                "kiro",
                "promo_mix",
                "ccmax_pool",
                "no_distill",
                "antigravity",
                "anti_trunc",
                "high_cache",
            ):
                self.assertIn(expected_tag, a_tags)

            a_flags = a_tup[16]
            self.assertTrue(a_flags & CT.FEATURE_FLAGS["github_oauth"])
            self.assertTrue(a_flags & CT.FEATURE_FLAGS["linuxdo_oauth"])
            self.assertTrue(a_flags & CT.FEATURE_FLAGS["checkin_enabled"])
            self.assertTrue(a_flags & CT.FEATURE_FLAGS["web_playground"])
            self.assertTrue(a_flags & CT.FEATURE_FLAGS["purchase_subscription_enabled"])
            self.assertTrue(a_flags & CT.FEATURE_FLAGS["hasShot"])

            self.assertEqual(a_tup[17], "New API v1.0.0-rc.51")
            # Boilerplate "欢迎使用" skipped -> fell back to announcement excerpt without URL
            self.assertIn("新增 AWS 官转分组", a_tup[18])
            self.assertNotIn("https://", a_tup[18])
            self.assertEqual(a_tup[19], "2026-12-09")
            self.assertEqual(a_tup[20], ["QQ群:88886666", "TG:@alpha_relay", "文档", "状态页"])
            self.assertLessEqual(len(a_tup[21]), 6)
            for grp in a_tup[21]:
                self.assertEqual(len(grp), 4)
                self.assertLessEqual(len(grp[0]), 28)
                if grp[3] is not None:
                    self.assertLessEqual(len(grp[3]), 36)

            # beta.example has shots: [] -> hasShot MUST be False!
            b_tup = st_doc["s"]["beta.example"]
            self.assertEqual(len(b_tup), 29)
            self.assertEqual(b_tup[25:], [None, None, None, None])
            self.assertFalse(b_tup[16] & CT.FEATURE_FLAGS["hasShot"])

            # Verify evidence-m-claude-sonnet-5-5.json 5-element tuple
            m_doc = json.loads((snap_dir / "evidence-m-claude-sonnet-5-5.json").read_text(encoding="utf-8"))
            self.assertIn("alpha.example", m_doc)
            m_tup = m_doc["alpha.example"]
            self.assertEqual(len(m_tup), 5)
            self.assertEqual(m_tup[0], "claude-sonnet-5-5")
            self.assertEqual(m_tup[1], 1)
            self.assertEqual(m_tup[2], ["anthropic", "openai"])
            # Union across all 6 enable_groups (even though modelGroups caps at 5!)
            m_tags = set(CT.mask_to_tags(m_tup[3]))
            self.assertTrue({"official_direct", "cloud_enterprise", "kiro", "ccmax_pool", "antigravity", "anti_trunc", "no_distill", "high_cache"}.issubset(m_tags))
            self.assertEqual(len(m_tup[4]), 5)
            self.assertIn("default", [g[0] for g in m_tup[4]])
            # Ensure `正价kiro` group entry itself does NOT have official_direct
            kiro_entry = next(g for g in m_tup[4] if g[0] == "kiro-cheap")
            self.assertNotIn("official_direct", CT.mask_to_tags(kiro_entry[2]))
            self.assertIn("kiro", CT.mask_to_tags(kiro_entry[2]))

            # Re-run with optional files completely missing (CI fallback safety)
            (data_dir / "shots" / "manifest.json").unlink()
            (data_dir / "deep-enrichment.json").unlink()
            (data_dir / "station-contacts.json").unlink()
            (data_dir / "status-pages.json").unlink()
            with (
                mock.patch.object(BME, "DATA_DIR", data_dir),
                mock.patch.object(BME, "POSTLOGIN_FACTS_FILE", data_dir / "ops" / "postlogin-l1-l2-facts.json"),
                mock.patch.object(BME, "RAW_DIR", raw_dir),
                mock.patch.object(BME, "SNAP_DIR", snap_dir),
            ):
                BME.main()
            st_doc2 = json.loads((snap_dir / "evidence-stations.json").read_text(encoding="utf-8"))
            self.assertEqual(st_doc2["schema"], 3)
            self.assertFalse(st_doc2["s"]["alpha.example"][16] & CT.FEATURE_FLAGS["hasShot"])


if __name__ == "__main__":
    unittest.main()

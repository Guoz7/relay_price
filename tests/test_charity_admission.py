import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "v2" / "scripts"))

import pricing as P  # noqa: E402
import consumer as C  # noqa: E402
import build_snapshots as BS  # noqa: E402


class CharityFalsePositiveRegressionTests(unittest.TestCase):
    def test_pricing_missing_prices_and_paid_call_placeholder_never_free(self):
        # 1. All-None missing prices must NOT be marked free
        cands, _ = P._collect_ratio_groups(
            ["default"], {}, {}, {}, None, None, None, None, "token", False
        )
        self.assertFalse(cands[0]["free"])

        cands2, _ = P._collect_ratio_groups(
            ["free"], {"free": 0.0}, {"free": "free"}, {}, None, None, None, None, "token", False
        )
        self.assertFalse(cands2[0]["free"])

        # 2. quota_type=1 call placeholder ($0) in paid/non-zero groups (ratio=0.8, 1.0, 3.3) must NOT be marked free
        for ratio_val in (0.8, 1.0, 3.3):
            pricing = {
                "data": [
                    {
                        "model_name": "claude-sonnet-5-5",
                        "quota_type": 1,
                        "model_price": 0,
                        "enable_groups": ["grp"],
                    }
                ],
                "group_ratio": {"grp": ratio_val},
                "usable_group": {"grp": "G"},
            }
            qs, _ = P.normalize_station("tu-zi.test", pricing, {"price": 1.0})
            self.assertEqual(len(qs), 1)
            self.assertFalse(qs[0].free, f"call $0 placeholder at ratio={ratio_val} must not be free")

        # 2b. quota_type=1 call quote at explicit ratio=0.0 IS free
        pricing_call_zero = {
            "data": [
                {
                    "model_name": "claude-sonnet-5-5",
                    "quota_type": 1,
                    "model_price": 0,
                    "enable_groups": ["free"],
                }
            ],
            "group_ratio": {"free": 0.0},
        }
        qs_cz, _ = P.normalize_station("free-call.test", pricing_call_zero, {"price": 1.0})
        self.assertTrue(qs_cz[0].free)

        # 3. Genuine explicit $0 token quote in ratio<=1 group IS free
        pricing_ok = {
            "data": [
                {
                    "model_name": "deepseek-v4.1-flash",
                    "quota_type": 0,
                    "model_ratio": 0.0,
                    "completion_ratio": 1.0,
                    "enable_groups": ["default"],
                }
            ],
            "group_ratio": {"default": 1.0},
        }
        qs_ok, _ = P.normalize_station("charity.test", pricing_ok, {"price": 1.0})
        self.assertTrue(qs_ok[0].free)

    def test_consumer_rejects_paid_test_groups_media_zero_and_closed_or_self_use(self):
        # Paid groups named 测试 / trial (ratio != 0) or ratio==0 package/vip groups must NOT emit free_group
        st_paid = {
            "groups": [
                {"name": "测试", "ratio": 1.8, "selectable": True, "caveats": []},
                {"name": "trial", "ratio": 1.33, "selectable": True, "caveats": []},
                {"name": "vip-free", "ratio": 0.0, "selectable": True, "caveats": []},
                {"name": "包月免费", "ratio": 0.0, "selectable": True, "caveats": []},
                {"name": "token plan free", "ratio": 0.0, "selectable": True, "caveats": []},
            ]
        }
        qs_fake = [
            P.Quote(domain="x", model="mj_inpaint", canonical="mj_inpaint", family="other", kind="token",
                    group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="dreamina-seedance-2-0", canonical="dreamina-seedance-2-0", family="other", kind="token",
                    group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="bge-reranker-v2-m3", canonical="bge-reranker-v2-m3", family="other", kind="token",
                    group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="minimax-h3", canonical="minimax-h3", family="minimax", kind="token",
                    group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="claude-sonnet-5-5", canonical="claude-sonnet-5-5", family="claude", kind="call",
                    group="default", group_ratio=1.0, group_desc=None, call_usd=0.0, free=True),
            P.Quote(domain="x", model="deepseek-v4.1-flash", canonical="deepseek-v4.1-flash", family="deepseek", kind="token",
                    group="paid", group_ratio=2.5, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="deepseek-v4.1-flash", canonical="deepseek-v4.1-flash", family="deepseek", kind="token",
                    group="月卡套餐", group_ratio=0.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
        ]
        keys = {t["key"] for t in C.station_tags(st_paid, qs_fake)}
        self.assertNotIn("free_group", keys)
        self.assertNotIn("free_model", keys)

        # Closed registration & self-use stations must NOT emit FREE_TAGS
        real_q = P.Quote(
            domain="x", model="deepseek-v4.1-flash", canonical="deepseek-v4.1-flash", family="deepseek",
            kind="token", group="fairuse", group_ratio=0.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True
        )
        base_st = {
            "checkin_enabled": True,
            "new_user_usd": 2.0,
            "groups": [{"name": "fairuse", "ratio": 0.0, "selectable": True, "caveats": []}],
        }
        for blocked_flag in ({"register_enabled": False}, {"self_use_mode_enabled": True}):
            st_blocked = dict(base_st, **blocked_flag)
            bkeys = {t["key"] for t in C.station_tags(st_blocked, [real_q])}
            self.assertFalse(bkeys & {"free_model", "free_group", "checkin", "new_user_gift"}, bkeys)

    def test_build_charity_proof_filters_strictly(self):
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            (out / "models.json").write_text(json.dumps({
                "schema": 1,
                "rows": [
                    ["deepseek-v3.2", "deepseek-v3.2", "DeepSeek V3.2", "deepseek", 1],
                    ["mj_inpaint", "mj_inpaint", "MJ", "other", 0],
                    ["claude-sonnet-5-5", "claude-sonnet-5-5", "Claude", "claude", 1],
                    ["deepseek-chat-latest", "deepseek-chat-latest", "DS Latest", "deepseek", 0],
                ],
            }), encoding="utf-8")
            (out / "site-quotes-00.json").write_text(json.dumps({
                "schema": 1,
                "shard": "00",
                "byDomain": {
                    "good.example": [
                        [0, "fairuse", 0.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],
                        [3, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],
                    ],
                    "bad.example": [
                        [1, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],  # media plugin
                        [2, "Claude-Code", 3.3, 2, 1, None, None, None, 0.0, None, None, 1],  # call placeholder
                        [0, "vip", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],  # vip group
                        [0, "default", 1.0, 2, 0, None, None, None, None, None, None, 1],  # all-None missing
                    ],
                },
            }), encoding="utf-8")
            es_tup_good = [None] * 22
            es_tup_good[21] = [
                ["fairuse", 0, 0, "公益免费"],
                ["测试", 1.8, 0, "测试组"],
                ["包月", 0, 0, "包月免费"],
            ]
            (out / "evidence-stations.json").write_text(json.dumps({
                "schema": 3,
                "s": {"good.example": es_tup_good},
            }), encoding="utf-8")

            path, size, by_dom = BS.build_charity_proof(out)
            self.assertTrue(path.is_file())
            self.assertGreater(size, 0)
            self.assertEqual(by_dom, {"good.example": [["deepseek-v3.2", "deepseek-chat-latest"], ["fairuse"]]})

    def test_bulk_zero_placeholder_ultra_flagship_and_per_call_test_groups_rejected(self):
        # 1. Consumer rejects 'Gemini 假流式 按次', 'AlgoVideo-test', 'Codex专属', 'ssvip', ultra-flagship at ratio>0, and bulk-zero tables
        st = {
            "groups": [
                {"name": "Gemini 假流式 按次", "ratio": 0.0, "selectable": True, "caveats": []},
                {"name": "AlgoVideo-test", "ratio": 0.0, "selectable": True, "caveats": []},
                {"name": "Codex专属", "ratio": 0.0, "selectable": True, "caveats": []},
                {"name": "ssvip", "ratio": 0.0, "selectable": True, "caveats": []},
            ]
        }
        qs_noise = [
            P.Quote(domain="x", model="gemini-4-carbon-high", canonical="gemini-4-carbon-high", family="gemini",
                    kind="token", group="Gemini 假流式 按次", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="deepseek-v4.1-flash", canonical="deepseek-v4.1-flash", family="deepseek",
                    kind="token", group="AlgoVideo-test", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="o1-pro", canonical="o1-pro", family="openai",
                    kind="token", group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
            P.Quote(domain="x", model="claude-opus-5-5", canonical="claude-opus-5-5", family="claude",
                    kind="token", group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True),
        ]
        keys = {t["key"] for t in C.station_tags(st, qs_noise)}
        self.assertNotIn("free_group", keys)
        self.assertNotIn("free_model", keys)

        # Bulk-zero placeholder station (9/10 = 90% zero quotes in default group without -free suffix)
        bulk_qs = [
            P.Quote(domain="x", model=f"deepseek-v{i}", canonical=f"deepseek-v{i}", family="deepseek",
                    kind="token", group="default", group_ratio=1.0, group_desc=None, input_usd=0.0, output_usd=0.0, free=True)
            for i in range(9)
        ] + [
            P.Quote(domain="x", model="gpt-6-astra", canonical="gpt-6-astra", family="openai",
                    kind="token", group="default", group_ratio=1.0, group_desc=None, input_usd=2.0, output_usd=8.0, free=False)
        ]
        bulk_keys = {t["key"] for t in C.station_tags({}, bulk_qs)}
        self.assertNotIn("free_model", bulk_keys)

        # 2. build_charity_proof rejects api.tu-zi.com-like 89% zero table, Gemini 假流式 按次, AlgoVideo-test, o1-pro at ratio=1.0
        #    while preserving explicit -free slugs and verified ratio===0 charity groups
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            (out / "models.json").write_text(json.dumps({
                "schema": 1,
                "rows": [
                    ["o1-pro", "o1-pro", "o1-pro", "openai", 0],
                    ["deepseek-v4.1-flash", "deepseek-v4.1-flash", "DS", "deepseek", 1],
                    ["gemini-4-carbon-high", "gemini-4-carbon-high", "Gem", "gemini", 0],
                    ["qwen3.5-35b-free", "qwen3.5-35b-free", "Qwen Free", "qwen", 0],
                    ["mj_imagine", "mj_imagine", "MJ", "other", 0],
                ],
            }), encoding="utf-8")
            tuzi_rows = [[4, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1]] * 44
            tuzi_rows.append([0, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1])  # o1-pro
            tuzi_rows.append([1, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1])  # ds in 89% bulk-zero table
            tuzi_rows.extend([[1, "default", 1.0, 0, 0, 1.0, 2.0, None, None, 5.0, 50.0, 0]] * 4)

            (out / "site-quotes-00.json").write_text(json.dumps({
                "schema": 1,
                "shard": "00",
                "byDomain": {
                    "tuzi-like.example": tuzi_rows,
                    "percall-test.example": [
                        [2, "Gemini 假流式 按次", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],
                        [1, "AlgoVideo-test", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],
                        [1, "Codex专属", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],
                        [0, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1],
                    ],
                    "explicit-free.example": (
                        [[4, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1]] * 45
                        + [[3, "default", 1.0, 2, 0, 0.0, 0.0, None, None, 0.0, 100.0, 1]]
                    ),
                },
            }), encoding="utf-8")
            (out / "evidence-stations.json").write_text(json.dumps({"schema": 3, "s": {}}), encoding="utf-8")
            _, _, by_dom = BS.build_charity_proof(out)
            self.assertNotIn("tuzi-like.example", by_dom)
            self.assertNotIn("percall-test.example", by_dom)
            self.assertEqual(by_dom.get("explicit-free.example"), [["qwen3.5-35b-free"], []])

    def test_ingest_d1_preserves_zero_group_ratio(self):
        src = (ROOT / "tools" / "ingest_d1.py").read_text(encoding="utf-8")
        self.assertNotIn("float(q.group_ratio or 1.0)", src)
        self.assertIn("q.group_ratio if q.group_ratio is not None else 1.0", src)


if __name__ == "__main__":
    unittest.main()

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import adapters as A  # noqa: E402
import pricing as P  # noqa: E402


class AdapterTests(unittest.TestCase):
    def test_wrapped_newapi(self):
        j = {"success": True, "data": {"data": [{"model_name": "m", "quota_type": 0, "model_ratio": 1}], "group_ratio": {"default": 1}}}
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "new-api")
        self.assertEqual(pr["data"][0]["model_name"], "m")

    def test_legacy_maps(self):
        j = {"data": {"ModelRatio": {"a": 1.5, "b": 37.5}, "CompletionRatio": {"a": 4}, "ModelFixedPrice": {"img": 0.02},
                      "GroupRatio": {"default": 1, "vip": 0.5}, "Models": ["a", "b", "img"]}}
        pr, _, sysname = A.adapt(j)
        self.assertEqual(sysname, "one-api-legacy")
        qs, meta = P.normalize_station("x.com", pr, {"price": 1})
        a = next(q for q in qs if q.model == "a")
        self.assertAlmostEqual(a.input_cny, 1.5)  # 1.5*2*0.5
        self.assertAlmostEqual(a.output_cny, 6.0)
        self.assertEqual(meta["dropped_placeholder"], 1)
        self.assertEqual(next(q for q in qs if q.model == "img").kind, "call")

    def test_voapi(self):
        j = {"data": {"group_info": {"default": {"GroupRatio": 1, "DisplayName": "默认"}, "cheap": {"GroupRatio": 0.5, "DisplayName": "便宜"}},
                      "model_info": [{"model_name": "gpt-x", "price_info": {
                          "default": {"default": {"quota_type": 1, "model_price": 0, "model_ratio": 0.125, "model_completion_ratio": 8}},
                          "cheap": {"default": {"quota_type": 1, "model_price": 0, "model_ratio": 0.125, "model_completion_ratio": 8}}}}]}}
        pr, _, sysname = A.adapt(j)
        self.assertEqual(sysname, "voapi")
        qs, _ = P.normalize_station("x.com", pr, {"price": 7.3})
        self.assertEqual(qs[0].group, "cheap")
        self.assertAlmostEqual(qs[0].input_usd, 0.125)  # 0.125*2*0.5
        self.assertAlmostEqual(qs[0].output_usd, 1.0)

    def test_public_schema_cny(self):
        j = {"data": {"currency": "CNY", "price_unit": "per_1m_tokens", "models": [
            {"group_name": "A", "model_name": "m", "input_price": 0.3, "output_price": 1.5, "cache_input_price": 0.03},
            {"group_name": "B", "model_name": "m", "input_price": 0.2, "output_price": 1.2}]}}
        pr, st, sysname = A.adapt(j)
        self.assertEqual(st, {"price": 1.0})
        qs, _ = P.normalize_station("x.com", pr, st)
        self.assertEqual(qs[0].group, "B")
        self.assertAlmostEqual(qs[0].input_cny, 0.2)
        self.assertAlmostEqual(qs[0].output_cny, 1.2)

    def test_sub2api(self):
        j = {
            "code": 0,
            "message": "success",
            "data": {
                "config": {"enabled": True, "default_currency": "CNY"},
                "groups": [
                    {"id": 1, "name": "Claude_官方", "rate_multiplier": 0.8, "description": "官方原生"},
                    {"id": 2, "name": "生图组", "rate_multiplier": 1.0},
                ],
                "models": [
                    {
                        "model_id": "claude-sonnet-5-5",
                        "group_id": 1,
                        "group_name": "Claude_官方",
                        "input_price": 2.0,
                        "output_price": 10.0,
                        "cache_read_price": 0.1,
                        "cache_creation_price": 2.5,
                        "pricing_type": "token",
                        "status": "active",
                    },
                    {
                        "model_id": "gpt-image-2",
                        "group_id": 2,
                        "group_name": "生图组",
                        "image_price": 0.04,
                        "pricing_type": "image",
                        "status": "active",
                    },
                ],
            },
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "sub2api")
        self.assertEqual(st["system_name"], "Sub2API")
        qs, _ = P.normalize_station("sub2.test", pr, {"price": 1.0, **st})
        c = next(q for q in qs if q.model == "claude-sonnet-5-5")
        self.assertAlmostEqual(c.input_cny, 1.6)
        self.assertAlmostEqual(c.output_cny, 8.0)
        self.assertAlmostEqual(c.cache_cny, 0.08)
        img = next(q for q in qs if q.model == "gpt-image-2")
        self.assertEqual(img.kind, "call")
        self.assertAlmostEqual(img.call_cny, 0.04)

    def test_sub2api_nested_groups_schema_b(self):
        j = {
            "code": 0,
            "data": {
                "groups": [
                    {
                        "id": 25,
                        "name": "0.06 ChatGPT-福利",
                        "platform": "openai",
                        "rate_multiplier": 0.06,
                        "description": "轻量 GPT",
                        "models": [
                            {
                                "name": "gpt-5.4-mini",
                                "platform": "openai",
                                "pricing": {
                                    "billing_mode": "token",
                                    "input_price": 7.5e-7,
                                    "output_price": 4.5e-6,
                                    "cache_read_price": 7.5e-8,
                                },
                            },
                            {
                                "name": "gpt-image-2",
                                "platform": "openai",
                                "pricing": {"billing_mode": "per_request", "per_request_price": 0.04},
                            },
                        ],
                    }
                ]
            },
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "sub2api")
        qs, _ = P.normalize_station("sub2b.test", pr, {"price": 1.0, **st})
        m = next(q for q in qs if q.model == "gpt-5.4-mini")
        self.assertAlmostEqual(m.input_cny, 0.75 * 0.06, places=5)
        self.assertAlmostEqual(m.output_cny, 4.5 * 0.06, places=5)
        self.assertAlmostEqual(m.cache_cny, 0.075 * 0.06, places=6)
        self.assertEqual(m.endpoints, ["openai"])
        img = next(q for q in qs if q.model == "gpt-image-2")
        self.assertEqual(img.kind, "call")
        self.assertAlmostEqual(img.call_cny, 0.04 * 0.06, places=5)

    def test_unknown_returns_none(self):
        self.assertIsNone(A.adapt({"data": None, "group_ratio": {"a": 1}}))
        self.assertIsNone(A.adapt("<html>"))


if __name__ == "__main__":
    unittest.main()

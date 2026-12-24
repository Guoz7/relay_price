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
        self.assertNotIn("system_name", st)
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

    def test_sub2api_extended_plaza_schemas_and_skip_reference_only(self):
        # B2: display_pricing + official_pricing with group multiplier
        j_b2 = {
            "code": 0,
            "data": {
                "groups": [
                    {
                        "id": 1,
                        "name": "Pro",
                        "platform": "openai",
                        "rate_multiplier": 0.5,
                        "models": [
                            {
                                "name": "gpt-5.6-sol",
                                "pricing": None,
                                "official_pricing": {"input_price": 4e-6, "output_price": 2e-5, "cache_read_price": 4e-7},
                            },
                            {
                                "name": "hy3-free",
                                "display_pricing": {"billing_mode": "token", "input_price": 8e-6, "output_price": 1.6e-5},
                            },
                        ],
                    }
                ]
            },
        }
        pr, st, sysname = A.adapt(j_b2)
        self.assertEqual(sysname, "sub2api")
        qs, _ = P.normalize_station("b2.test", pr, {"price": 1.0, **st})
        m_sol = next(q for q in qs if q.model == "gpt-5.6-sol")
        self.assertAlmostEqual(m_sol.input_cny, 2.0)
        self.assertAlmostEqual(m_sol.output_cny, 10.0)
        m_hy = next(q for q in qs if q.model == "hy3-free")
        self.assertAlmostEqual(m_hy.input_cny, 4.0)

        # C: kitool items schema with sale_*_cny_per_million
        j_c = {
            "code": 0,
            "data": {
                "exchange_rate": 6.8,
                "items": [
                    {
                        "group_name": "Codex - 特惠",
                        "platform": "openai",
                        "rate_multiplier": 0.3,
                        "model_id": "gpt-6.2-astra",
                        "pricing_available": True,
                        "sale_input_cny_per_million": 2.4,
                        "sale_output_cny_per_million": 12.0,
                        "sale_cache_read_cny_per_million": 0.12,
                    }
                ],
            },
        }
        pr_c, st_c, _ = A.adapt(j_c)
        self.assertEqual(st_c["price"], 1.0)
        qs_c, _ = P.normalize_station("kitool.test", pr_c, st_c)
        self.assertAlmostEqual(qs_c[0].input_cny, 2.4)
        self.assertAlmostEqual(qs_c[0].output_cny, 12.0)

        # D: flat input_usd_per_million schema
        j_d = {
            "code": 0,
            "data": {
                "models": [
                    {"name": "claude-fable-5-2", "billing_unit": "token", "input_usd_per_million": 4.8, "output_usd_per_million": 24.0},
                    {"name": "claude-haiku-4-5", "billing_unit": "credit", "starting_unit_usd": 0.05},
                ]
            },
        }
        pr_d, st_d, _ = A.adapt(j_d)
        qs_d, _ = P.normalize_station("apiconn.test", pr_d, st_d)
        self.assertAlmostEqual(next(q for q in qs_d if q.model == "claude-fable-5-2").input_usd, 4.8)
        self.assertEqual(next(q for q in qs_d if q.model == "claude-haiku-4-5").kind, "call")

        # E: CNY per_million nested pricing
        j_e = {
            "code": 0,
            "data": {
                "currency": "CNY",
                "groups": [{"id": 36, "name": "vibedev"}],
                "models": [
                    {"id": "MiniMax-M3.1-Flash", "pricing": {"status": "available", "currency": "CNY", "billing_mode": "token", "input_per_million": 0.693, "output_per_million": 2.772, "cache_read_per_million": 0.0693}},
                ],
            },
        }
        pr_e, st_e, _ = A.adapt(j_e)
        qs_e, _ = P.normalize_station("vibe.test", pr_e, st_e)
        self.assertAlmostEqual(qs_e[0].input_cny, 0.693)

        # Guard: ungrouped system_reference must NOT be treated as station pricing
        j_ref = {
            "code": 0,
            "data": {
                "groups": [],
                "pricing_basis": "system_reference",
                "models": [{"name": "claude-fable-5-2", "pricing": {"input_price": 8e-6, "output_price": 4e-5}}],
            },
        }
        self.assertIsNone(A.adapt(j_ref))

        # F: /api/v1/channels/available nested platforms[].supported_models + groups
        j_f = {
            "code": 0,
            "data": [
                {
                    "name": "deepseek",
                    "description": "",
                    "platforms": [
                        {
                            "platform": "deepseek",
                            "groups": [{"id": 107, "name": "deepseek", "platform": "deepseek", "rate_multiplier": 0.15}],
                            "supported_models": [
                                {
                                    "name": "deepseek-v4.1-flash",
                                    "platform": "deepseek",
                                    "pricing": {"billing_mode": "token", "input_price": 1e-6, "output_price": 4e-6, "cache_read_price": 2e-8},
                                }
                            ],
                        }
                    ],
                }
            ],
        }
        pr_f, st_f, sys_f = A.adapt(j_f)
        self.assertEqual(sys_f, "sub2api")
        qs_f, _ = P.normalize_station("chan.test", pr_f, {"price": 1.0, **st_f})
        self.assertAlmostEqual(qs_f[0].input_cny, 0.15)
        self.assertAlmostEqual(qs_f[0].output_cny, 0.60)
        self.assertAlmostEqual(qs_f[0].cache_cny, 0.003)

        # G: /api/v1/pricing/models billing catalog (and system_reference guard)
        j_g = {
            "code": 0,
            "data": {
                "currency": "USD",
                "unit": "per_1m_tokens",
                "pricing_basis": "billing",
                "sellable_groups": [],
                "catalog": [
                    {
                        "platform": "anthropic",
                        "models": [
                            {
                                "model": "claude-sonnet-5-5",
                                "input_per_m": 2,
                                "output_per_m": 10,
                                "price": {"input_per_m": 6, "output_per_m": 30, "cache_read_per_m": 0.3},
                                "group_prices": {},
                            }
                        ],
                    }
                ],
            },
        }
        pr_g, st_g, sys_g = A.adapt(j_g)
        self.assertEqual(sys_g, "sub2api")
        qs_g, _ = P.normalize_station("cat.test", pr_g, {"price": 1.0, **st_g})
        self.assertAlmostEqual(qs_g[0].input_usd, 6.0)
        self.assertAlmostEqual(qs_g[0].output_usd, 30.0)
        self.assertAlmostEqual(qs_g[0].cache_usd, 0.3)

        j_g_ref = {
            "code": 0,
            "data": {
                "currency": "USD",
                "pricing_basis": "system_reference",
                "sellable_groups": [],
                "catalog": j_g["data"]["catalog"],
            },
        }
        self.assertIsNone(A.adapt(j_g_ref))

    def test_gateway_models_variants(self):
        j_cf = {"quotaPerUsd": 500000, "cnyPerUsd": 0.2, "models": [{"model": "claude-fable-5", "inputPricePerMillionTokens": 10, "outputPricePerMillionTokens": 50, "cachedInputPricePerMillionTokens": 1}]}
        pr, st, sysname = A.adapt(j_cf)
        self.assertEqual(sysname, "api-gateway")
        qs, _ = P.normalize_station("cf.test", pr, st)
        self.assertAlmostEqual(qs[0].input_cny, 2.0)
        self.assertAlmostEqual(qs[0].cache_cny, 0.2)

        j_mt = {"models": [{"id": "claude-fable-5-1", "usd_per_mtok": {"input": "2.39", "output": "11.95", "cache_read": "0.05975"}}]}
        pr2, st2, _ = A.adapt(j_mt)
        qs2, _ = P.normalize_station("mt.test", pr2, st2)
        self.assertAlmostEqual(qs2[0].input_usd, 2.39)

        j_it = {"data": [{"name": "deepseek/deepseek-v4-flash", "input_price": 0.14, "output_price": 0.28, "cache_price": 0.028, "current_discount": 0.8}]}
        pr3, st3, _ = A.adapt(j_it)
        qs3, _ = P.normalize_station("it.test", pr3, st3)
        self.assertAlmostEqual(qs3[0].input_usd, 0.112)

        j_fl = {"ok": True, "currency": "USD", "unit": "1M tokens", "models": [{"id": "deepseek-v4-flash", "input": 0.6, "output": 2.0}]}
        pr4, st4, _ = A.adapt(j_fl)
        qs4, _ = P.normalize_station("fl.test", pr4, st4)
        self.assertAlmostEqual(qs4[0].input_usd, 0.6)

        j_tw = {"fx": {"rate": 6.66}, "vendors": [{"id": "openai"}], "models": [{"model": "claude-opus-5-5", "kind": "fixed", "price": {"input": 7.5429, "output": 37.7143, "cacheRead": 0.33, "cacheWrite": 13.2}}]}
        pr5, st5, _ = A.adapt(j_tw)
        qs5, _ = P.normalize_station("tw.test", pr5, st5)
        self.assertAlmostEqual(qs5[0].input_cny, 7.5429)

    def test_sub2api_items_micros_cny(self):
        j = {
            "code": 0,
            "data": {
                "items": [
                    {
                        "name": "deepseek-flash",
                        "display_name": "deepseek-flash",
                        "platform": "openai",
                        "billing_mode": 1,
                        "billing_expr": "",
                        "input_price_micros": 1000000,
                        "output_price_micros": 4000000,
                        "cache_read_price_micros": 20000,
                        "cache_write_price_micros": 1000000,
                        "price_micros": 0,
                        "current_fixed_micros": 0,
                        "current_tier_name": "谷价",
                        "current_input_price_micros": 1000000,
                        "current_output_price_micros": 4000000,
                        "current_cache_read_price_micros": 20000,
                        "current_cache_write_price_micros": 1000000,
                        "tiers": [
                            {"tier_name": "谷价", "input_price_micros": 1000000, "output_price_micros": 4000000, "current": True},
                            {"tier_name": "峰价", "input_price_micros": 2000000, "output_price_micros": 8000000, "current": False},
                        ],
                    },
                    {
                        "name": "current-tier-wins",
                        "platform": "openai",
                        "input_price_micros": 1000000,
                        "output_price_micros": 4000000,
                        "current_input_price_micros": 2000000,
                        "current_output_price_micros": 8000000,
                    },
                ]
            },
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "sub2api")
        self.assertEqual(st["price"], 1.0)
        self.assertEqual(st["quota_display_type"], "CNY")
        qs, _ = P.normalize_station("s686.test", pr, st)
        m = next(q for q in qs if q.model == "deepseek-flash")
        self.assertAlmostEqual(m.input_cny, 1.0)
        self.assertAlmostEqual(m.output_cny, 4.0)
        self.assertAlmostEqual(m.cache_cny, 0.02)
        self.assertAlmostEqual(m.cache_write_cny, 1.0)
        self.assertEqual(m.endpoints, ["openai"])
        m2 = next(q for q in qs if q.model == "current-tier-wins")
        self.assertAlmostEqual(m2.input_cny, 2.0)
        self.assertAlmostEqual(m2.output_cny, 8.0)
        # Items without any sale/micros price fields stay unsupported.
        self.assertIsNone(A.adapt({"code": 0, "data": {"items": [{"name": "m", "display_name": "m"}]}}))

    def test_pricing_feed_top_level_currency_unit(self):
        j_usd = {
            "currency": "USD",
            "unit": "每百万 Token",
            "pricing": [
                {
                    "id": "x",
                    "model": "claude-fable-5",
                    "currency": "USD",
                    "official": {
                        "input": {"micros": "10000000", "amount": "10.00", "currency": "USD"},
                        "cached_input": {"micros": "1000000", "amount": "1.00", "currency": "USD"},
                        "cache_write": {"micros": "20000000", "amount": "20.00", "currency": "USD"},
                        "output": {"micros": "50000000", "amount": "50.00", "currency": "USD"},
                        "reasoning": {"micros": "50000000", "amount": "50.00", "currency": "USD"},
                        "per_request": None,
                    },
                    "long_context": None,
                }
            ],
        }
        pr, st, sysname = A.adapt(j_usd)
        self.assertEqual(sysname, "api-gateway")
        self.assertEqual(st.get("quota_display_type"), "USD")
        self.assertNotIn("price", st)
        qs, _ = P.normalize_station("fleetcode.test", pr, st)
        self.assertEqual(len(qs), 1)
        q = qs[0]
        self.assertAlmostEqual(q.input_usd, 10.0)
        self.assertAlmostEqual(q.output_usd, 50.0)
        self.assertAlmostEqual(q.cache_usd, 1.0)
        self.assertAlmostEqual(q.cache_write_usd, 20.0)
        self.assertIsNone(q.input_cny)  # no station topup price -> do not guess CNY

        j_cny = {
            "currency": "CNY",
            "unit": "每百万Token",
            "pricing": [
                {
                    "model": "deepseek-v4.1-flash",
                    "official": {
                        "input": {"micros": "1000000"},
                        "output": {"amount": "4.0"},
                        "cached_input": {"amount": "0.02"},
                    },
                }
            ],
        }
        pr2, st2, _ = A.adapt(j_cny)
        self.assertEqual(st2["price"], 1.0)
        qs2, _ = P.normalize_station("fleetcode-cny.test", pr2, st2)
        self.assertAlmostEqual(qs2[0].input_cny, 1.0)
        self.assertAlmostEqual(qs2[0].output_cny, 4.0)
        self.assertAlmostEqual(qs2[0].cache_cny, 0.02)
        # IDR and non-per-million units are not adapted.
        self.assertIsNone(A.adapt({"currency": "IDR", "unit": "每百万 Token", "pricing": [{"model": "m", "official": {"input": {"amount": "1"}}}]}))
        self.assertIsNone(A.adapt({"currency": "USD", "unit": "每千 Token", "pricing": [{"model": "m", "official": {"input": {"amount": "1"}}}]}))
        self.assertIsNone(A.adapt({"currency": "USD", "unit": "per_request", "pricing": [{"model": "m", "official": {"per_request": {"amount": "1", "currency": "USD"}}}]}))

    def test_explicit_price_currency_per_million(self):
        j = {
            "data": [
                {
                    "model_name": "deepseek-v4-pro",
                    "quota_type": 0,
                    "model_price": 0,
                    "pricing_configured": True,
                    "price_currency": "CNY",
                    "input_price_per_million": 2,
                    "output_price_per_million": 8,
                    "cache_price_per_million": 1,
                    "enable_groups": ["default"],
                    "supported_endpoint_types": ["openai"],
                },
                {
                    "model_name": "unconfigured",
                    "quota_type": 0,
                    "pricing_configured": False,
                    "price_currency": "CNY",
                    "input_price_per_million": 0,
                    "output_price_per_million": 0,
                },
                {
                    "model_name": "GLM-5.3",
                    "quota_type": 0,
                    "pricing_configured": True,
                    "price_currency": "CNY",
                    "input_price_per_million": 1,
                    "output_price_per_million": 3,
                    "cache_price_per_million": 0,
                    "enable_groups": ["default", "vip"],
                },
            ],
            "group_ratio": {"default": 1, "vip": 0.5},
            "usable_group": {"default": "默认分组", "vip": "VIP"},
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "new-api")
        self.assertEqual(st["price"], 1.0)
        qs, _ = P.normalize_station("atlas.test", pr, st)
        names = {q.model for q in qs}
        self.assertIn("deepseek-v4-pro", names)
        self.assertNotIn("unconfigured", names)
        m = next(q for q in qs if q.model == "deepseek-v4-pro")
        self.assertAlmostEqual(m.input_cny, 2.0)
        self.assertAlmostEqual(m.output_cny, 8.0)
        self.assertAlmostEqual(m.cache_cny, 1.0)
        glm = next(q for q in qs if q.model == "GLM-5.3")
        self.assertEqual(glm.group, "vip")
        self.assertAlmostEqual(glm.input_cny, 0.5)
        self.assertEqual(len([g for g in glm.all_groups if g["group"] == "vip"]), 1)

        j_usd = {
            "data": [
                {
                    "model_name": "claude-opus-5",
                    "price_currency": "USD",
                    "pricing_configured": True,
                    "input_price_per_million": 9,
                    "output_price_per_million": 100,
                    "cache_price_per_million": 1,
                    "enable_groups": ["default"],
                }
            ],
            "group_ratio": {"default": 1},
        }
        pr2, st2, _ = A.adapt(j_usd)
        qs2, _ = P.normalize_station("atlas-usd.test", pr2, st2)
        self.assertAlmostEqual(qs2[0].input_usd, 9.0)
        self.assertAlmostEqual(qs2[0].output_usd, 100.0)
        self.assertIsNone(qs2[0].input_cny)

    def test_route_prices_per_million_tokens(self):
        j = {
            "data": [
                {
                    "route_prices": {
                        "auto": {
                            "unit": "per_million_tokens",
                            "input": 0.4,
                            "output": 2,
                            "cache_read": 0.04,
                            "cache_write": 0.5,
                            "cache_write_1h": 0.8,
                        }
                    },
                    "model_name": "topx-pip",
                    "quota_type": 0,
                    "enable_groups": ["auto"],
                    "supported_endpoint_types": ["openai"],
                },
                {
                    "route_prices": {"auto": {"unit": "per_second", "seconds": 0.1}},
                    "model_name": "bad-unit",
                    "quota_type": 0,
                    "enable_groups": ["auto"],
                },
            ],
            "usable_group": {"auto": "Auto route"},
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "new-api")
        self.assertEqual(st.get("quota_display_type"), "USD")
        qs, _ = P.normalize_station("topx.test", pr, st)
        self.assertEqual(len(qs), 1)
        q = qs[0]
        self.assertEqual(q.model, "topx-pip")
        self.assertEqual(q.group, "auto")
        self.assertAlmostEqual(q.input_usd, 0.4)
        self.assertAlmostEqual(q.output_usd, 2.0)
        self.assertAlmostEqual(q.cache_usd, 0.04)
        self.assertAlmostEqual(q.cache_write_usd, 0.5)
        self.assertIsNone(q.input_cny)
        j_guard = {"data": [{"model_name": "m", "route_prices": {"auto": {"unit": "per_request", "price": 1}}}]}
        self.assertIsNone(A.route_prices(j_guard))
        qs_guard, _ = P.normalize_station("topx-guard.test", *A.adapt(j_guard)[:2])
        self.assertEqual(qs_guard, [])

    def test_direct_billing_fork(self):
        j = {
            "data": [
                {
                    "billing_mode": "direct",
                    "model_name": "claude-haiku-5-5",
                    "billing_type": "tokens",
                    "quota_type": 0,
                    "configured": True,
                    "input_price": 0.6707,
                    "output_price": 3.3537,
                    "cache_read_price": 0.0671,
                    "cache_write_price": 0.8357,
                    "image_price": 0,
                    "request_price": 0,
                    "enable_groups": ["default", "Token Plan User"],
                    "supported_endpoint_types": ["openai"],
                },
                {
                    "billing_mode": "direct",
                    "model_name": "gpt-image-3",
                    "billing_type": "request",
                    "quota_type": 1,
                    "configured": True,
                    "request_price": 0.5,
                    "enable_groups": ["default"],
                    "supported_endpoint_types": ["image-generation"],
                },
                {
                    "billing_mode": "ratio",
                    "model_name": "ratio-skip",
                    "billing_type": "tokens",
                    "quota_type": 0,
                    "configured": True,
                    "input_price": 0.04,
                    "output_price": 0.04,
                    "enable_groups": ["default"],
                },
            ],
            "group_ratio": {"default": 1, "Token Plan User": 0.8},
            "usable_group": {"default": "默认分组", "Token Plan User": "Token Plan 订阅用户"},
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "new-api")
        self.assertEqual(st["price"], 1.0)
        qs, _ = P.normalize_station("acomb.test", pr, st)
        self.assertNotIn("ratio-skip", {q.model for q in qs})
        haiku = next(q for q in qs if q.model == "claude-haiku-5-5")
        self.assertEqual(haiku.group, "Token Plan User")
        self.assertAlmostEqual(haiku.input_cny, 0.6707 * 0.8, places=5)
        self.assertAlmostEqual(haiku.output_cny, 3.3537 * 0.8, places=5)
        self.assertAlmostEqual(haiku.cache_cny, 0.0671 * 0.8, places=5)
        self.assertAlmostEqual(haiku.cache_write_cny, 0.8357 * 0.8, places=5)
        img = next(q for q in qs if q.model == "gpt-image-3")
        self.assertEqual(img.kind, "call")
        self.assertAlmostEqual(img.call_cny, 0.5)

    def test_rate_card_usd_per_million_single_tier(self):
        j = {
            "data": [
                {
                    "rate_card": {
                        "currency": "USD",
                        "tiers": [
                            {
                                "name": "base",
                                "unit": "USD_per_million_tokens",
                                "unit_prices": {
                                    "input": 13.9656,
                                    "output": 23.0736,
                                    "cached_input": 13.9656,
                                    "cache_write": 13.9656,
                                },
                            }
                        ],
                    },
                    "model_name": "MiniMax-H3-Image",
                    "input_price": 15.87,
                    "output_price": 26.22,
                    "cache_hit_price": 15.87,
                    "model_discount": 0.88,
                },
                {
                    "rate_card": {
                        "currency": "USD",
                        "tiers": [
                            {"name": "base", "unit": "USD_per_million_tokens", "unit_prices": {"input": 0.5, "output": 2}},
                            {"name": "large", "unit": "USD_per_million_tokens", "unit_prices": {"input": 1.0, "output": 4}},
                        ],
                    },
                    "model_name": "multi-tier-skip",
                    "input_price": 0.5,
                    "output_price": 2,
                    "model_discount": 1,
                },
                {
                    "rate_card": {
                        "currency": "USD",
                        "tiers": [{"name": "720p", "unit": "expression", "expression": "tier(...)"}],
                    },
                    "model_name": "video-skip",
                    "input_price": None,
                    "output_price": None,
                    "model_discount": 0.6,
                },
            ]
        }
        pr, st, sysname = A.adapt(j)
        self.assertEqual(sysname, "new-api")
        self.assertEqual(st.get("quota_display_type"), "USD")
        self.assertNotIn("price", st)
        qs, _ = P.normalize_station("tokenapi.test", pr, st)
        self.assertEqual([q.model for q in qs], ["MiniMax-H3-Image"])
        q = qs[0]
        self.assertAlmostEqual(q.input_usd, 13.9656)
        self.assertAlmostEqual(q.output_usd, 23.0736)
        self.assertAlmostEqual(q.cache_usd, 13.9656)
        self.assertAlmostEqual(q.cache_write_usd, 13.9656)
        self.assertIsNone(q.input_cny)

    def test_poixe_price_v2_single_and_multi_upstream(self):
        payload = {
            "claude": {
                "anthropic": {
                    "claude-sonnet-5-5": {
                        "price_config": {"input": 2, "cache": 0.1, "output": 10},
                        "level_config": {"2000": 0.8},
                        "billing": {
                            "type": "claude",
                            "rows": [
                                {
                                    "condition": "标准",
                                    "components": [
                                        {"name": "输入", "price": 2},
                                        {"name": "缓存读取", "price": 0.1},
                                        {"name": "缓存写入(5m)", "price": 2.5},
                                        {"name": "缓存写入(1h)", "price": 4},
                                        {"name": "输出", "price": 10},
                                    ],
                                }
                            ],
                        },
                    }
                },
                "default": {
                    "claude-sonnet-5-5": {
                        "price_config": {"input": 2, "cache": 0.1, "output": 10},
                        "level_config": {"2000": 0.8},
                        "billing": {
                            "type": "claude",
                            "rows": [
                                {
                                    "condition": "标准",
                                    "components": [
                                        {"name": "缓存写入(5m)", "price": 2.5},
                                    ],
                                }
                            ],
                        },
                    }
                },
                "cli2api": {
                    "claude-sonnet-5-5": {
                        "price_config": {"input": 2, "cache": 0.1, "output": 10},
                        "level_config": {"2000": 0.6},
                        "billing": {
                            "type": "claude",
                            "rows": [
                                {
                                    "condition": "标准",
                                    "components": [
                                        {"name": "缓存写入(5m)", "price": 2.5},
                                    ],
                                }
                            ],
                        },
                    }
                },
            },
            "deepseek": {
                "aliyun": {
                    "deepseek-v4-flash": {
                        "price_config": {"input": 0, "cache": 0, "output": 0},
                        "level_config": {"2000": 0.8},
                        "billing": {"type": "", "rows": None},
                    }
                },
                "deepseek": {
                    "deepseek-v4-flash": {
                        "price_config": {"input": 0.3, "cache": 0.006, "output": 1.2},
                        "level_config": {"2000": 0.8},
                    }
                },
                "default": {
                    "deepseek-v4-flash": {
                        "price_config": {"input": 0.3, "cache": 0.006, "output": 1.2},
                        "level_config": {"2000": 0.8},
                    }
                },
            },
            "qwen": {
                "default": {
                    "qwen3-235b-a22b": {
                        "price_config": {"input": 0.27, "cache": 0, "output": 1.1},
                        "level_config": {"2000": 0.8},
                    },
                    "no-level-discount": {
                        "price_config": {"input": 1.0, "cache": 0, "output": 4.0},
                        "level_config": {},
                    },
                    "bad-level-discount": {
                        "price_config": {"input": 1.0, "cache": 0, "output": 4.0},
                        "level_config": {"2000": 0},
                    },
                    "ambiguous-level-key": {
                        "price_config": {"input": 1.0, "cache": 0, "output": 4.0},
                        "level_config": {"9999": 0.5},
                    },
                },
                "siliconflow": {
                    "qwen3-235b-a22b": {
                        "price_config": {"input": 0.27, "cache": 0, "output": 1.1},
                        "level_config": {"2000": 1},
                    },
                },
            },
            "chatgpt": {
                "openai": {
                    "gpt-custom": {
                        "price_config": {"input": 4.0, "cache": 0.4, "output": 16.0},
                        "level_config": {"2000": 0.5},
                    }
                },
                "azure": {
                    "gpt-custom": {
                        "price_config": {"input": 4.0, "cache": 0.4, "output": 16.0},
                        "level_config": {"2000": 0.8},
                    }
                },
            },
        }
        pr, st, sysname = A.adapt(payload)
        self.assertEqual(sysname, "poixe-price-v2")
        self.assertEqual(st, {"quota_display_type": "USD", "quota_per_unit": 500000})
        self.assertEqual(pr["group_ratio"], {"default": 1.0, "cli2api": 1.0, "siliconflow": 1.0, "azure": 1.0})

        # Single-price model deduplicates into one clean default row
        ds_row = next(r for r in pr["data"] if r["model_name"] == "deepseek-v4-flash")
        self.assertEqual(ds_row["enable_groups"], ["default"])
        self.assertNotIn("group_price", ds_row)

        qs, meta = P.normalize_station("poixe.com", pr, st)
        self.assertEqual(meta["dropped_placeholder"], 0)
        self.assertEqual(meta["dropped_unknown"], 0)
        models = {q.model for q in qs}
        self.assertEqual(models, {"claude-sonnet-5-5", "deepseek-v4-flash", "qwen3-235b-a22b", "no-level-discount", "gpt-custom"})
        self.assertNotIn("bad-level-discount", models)
        self.assertNotIn("ambiguous-level-key", models)

        # Claude has 0.8x standard default + 0.6x cli2api promo lane, including cache_write
        c_std = next(q for q in qs if q.model == "claude-sonnet-5-5" and q.lane == "standard")
        self.assertEqual(c_std.group, "default")
        self.assertAlmostEqual(c_std.input_usd, 1.6)
        self.assertAlmostEqual(c_std.output_usd, 8.0)
        self.assertAlmostEqual(c_std.cache_usd, 0.08)
        self.assertAlmostEqual(c_std.cache_write_usd, 2.0)
        self.assertIsNone(c_std.input_cny)

        c_cli = next(q for q in qs if q.model == "claude-sonnet-5-5" and q.lane == "promo")
        self.assertEqual(c_cli.group, "cli2api")
        self.assertAlmostEqual(c_cli.input_usd, 1.2)
        self.assertAlmostEqual(c_cli.output_usd, 6.0)
        self.assertAlmostEqual(c_cli.cache_usd, 0.06)
        self.assertAlmostEqual(c_cli.cache_write_usd, 1.5)
        self.assertIn("自称CLI渠道", c_cli.caveats)

        # DeepSeek single-price 0.8x
        ds = next(q for q in qs if q.model == "deepseek-v4-flash")
        self.assertEqual(ds.group, "default")
        self.assertAlmostEqual(ds.input_usd, 0.24)
        self.assertAlmostEqual(ds.output_usd, 0.96)
        self.assertAlmostEqual(ds.cache_usd, 0.0048)

        # Qwen multi-upstream: default 0.8x wins standard, siliconflow 1.0x kept in all_groups
        qw = next(q for q in qs if q.model == "qwen3-235b-a22b")
        self.assertEqual(qw.group, "default")
        self.assertAlmostEqual(qw.input_usd, 0.216)
        self.assertAlmostEqual(qw.output_usd, 0.88)
        self.assertEqual({g["group"] for g in qw.all_groups}, {"default", "siliconflow"})
        sf = next(g for g in qw.all_groups if g["group"] == "siliconflow")
        self.assertAlmostEqual(sf["in_usd"], 0.27)

        # Empty level_config defaults to 1.0
        nl = next(q for q in qs if q.model == "no-level-discount")
        self.assertAlmostEqual(nl.input_usd, 1.0)
        self.assertAlmostEqual(nl.output_usd, 4.0)

        # Multi-upstream without 'default' assigns lowest price to 'default' and keeps higher upstream
        gc = next(q for q in qs if q.model == "gpt-custom")
        self.assertEqual(gc.group, "default")
        self.assertAlmostEqual(gc.input_usd, 2.0)
        self.assertEqual({g["group"] for g in gc.all_groups}, {"default", "azure"})

        # Strict structure guards
        self.assertIsNone(A.adapt_poixe_price_v2({"chatgpt": {"default": {"m": {"price_config": {"input": 1}}}}}))
        self.assertIsNone(A.adapt_poixe_price_v2({"data": {"default": {"m": {"price_config": {"input": 1}, "level_config": {"2000": 0.8}}}}}))
        self.assertIsNone(A.adapt_poixe_price_v2({"chatgpt": {"default": {"m": {"price_config": {"input": 0}, "level_config": {"2000": 0.8}}}}}))

    def test_non_token_plan_schemas_stay_unsupported(self):
        self.assertIsNone(A.adapt({"currency": "IDR", "methods": ["qris"], "plans": [{"id": "weekly", "price": 15000}]}))
        self.assertIsNone(A.adapt({"data": {"subscription_plans": [{"name": "weekly", "price": 9.9}]}}))
        self.assertIsNone(A.adapt({"points": 100, "rules": {"image": 5}}))

    def test_unknown_returns_none(self):
        self.assertIsNone(A.adapt({"data": None, "group_ratio": {"a": 1}}))
        self.assertIsNone(A.adapt("<html>"))


if __name__ == "__main__":
    unittest.main()

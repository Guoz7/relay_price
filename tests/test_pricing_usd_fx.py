import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import pricing as P  # noqa: E402


class UsdExchangeRatePricingTests(unittest.TestCase):
    def test_openlux_and_rixapi_usd_settlement_multiplies_by_live_fx(self):
        status = {
            "system_name": "OpenLux",
            "price": 1,
            "usd_exchange_rate": 6.68274,
            "quota_per_unit": 500000,
            "display_in_currency": True,
            "custom_currency_symbol": "",
            "version": "20261207-202425",
            "enable_online_topup": True,
            "pay_online": True,
            "payment_methods": ["online"],
        }
        tp, note = P.topup_price(status)
        self.assertAlmostEqual(tp, 6.6827, places=4)
        self.assertIn("美元实汇", note)

    def test_rixapi_already_in_cny_does_not_double_multiply(self):
        status = {
            "system_name": "TestCNY",
            "price": 6.68,
            "usd_exchange_rate": 6.68274,
            "version": "20261207-202425",
        }
        tp, _ = P.topup_price(status)
        self.assertAlmostEqual(tp, 6.68, places=4)

    def test_agentied_and_llm_all_1to1_rmb_untouched(self):
        agentied = {"price": 1, "usd_exchange_rate": 1, "quota_display_type": "USD", "version": "v1.0.0-rc.45"}
        tp1, _ = P.topup_price(agentied)
        self.assertEqual(tp1, 1.0)

        llm_all = {"price": 1, "usd_exchange_rate": 1, "quota_display_type": "CNY", "version": "v1.0.0-rc.51"}
        tp2, _ = P.topup_price(llm_all)
        self.assertEqual(tp2, 1.0)

    def test_odys_untouched_73_on_cny_1to1_still_maps_to_1(self):
        odys = {"price": 7.3, "usd_exchange_rate": 1, "quota_display_type": "CNY", "version": "v1.0.0-rc.44"}
        tp, _ = P.topup_price(odys)
        self.assertEqual(tp, 1.0)

    def test_banban_cny_divided_by_73_scales_z_image_to_0_44(self):
        status = {
            "system_name": "办办API",
            "price": 1,
            "usd_exchange_rate": 7.3,
            "quota_per_unit": 500000,
            "quota_display_type": "CNY",
            "version": "v1.0.0-rc.52",
        }
        pricing = {
            "group_ratio": {"Z 生图-无审-无限制": 1, "Z 生图-seedream": 1},
            "data": [
                {"model_name": "Z-Image", "quota_type": 1, "model_price": 0.06027397260273973, "enable_groups": ["Z 生图-无审-无限制"]},
                {"model_name": "seedream-5.5", "quota_type": 1, "model_price": 0.013698630136986302, "enable_groups": ["Z 生图-seedream"]},
                {"model_name": "demo-img", "quota_type": 1, "model_price": 0.01643835616438356, "enable_groups": ["Z 生图-seedream"]},
            ],
        }
        quotes, meta = P.normalize_station("cn-api.banban.plus", pricing, status)
        self.assertAlmostEqual(meta["topup_price"], 7.3, places=4)
        self.assertTrue(meta["fx_ambiguous"])
        z_q = next(q for q in quotes if q.model == "Z-Image")
        self.assertAlmostEqual(z_q.call_cny, 0.44, places=4)
        sd_q = next(q for q in quotes if q.model == "seedream-5.5")
        self.assertAlmostEqual(sd_q.call_cny, 0.10, places=4)

        # Clean decimals like 0.45 / 0.50 MUST NOT be falsely multiplied
        clean_pricing = {
            "group_ratio": {"default": 1},
            "data": [
                {"model_name": "m1", "quota_type": 1, "model_price": 0.45, "enable_groups": ["default"]},
                {"model_name": "m2", "quota_type": 1, "model_price": 0.50, "enable_groups": ["default"]},
                {"model_name": "m3", "quota_type": 1, "model_price": 0.30, "enable_groups": ["default"]},
            ],
        }
        _, clean_meta = P.normalize_station("clean.example", clean_pricing, status)
        self.assertEqual(clean_meta["topup_price"], 1.0)


if __name__ == "__main__":
    unittest.main()

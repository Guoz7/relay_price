import unittest
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import pricing as P


class TopupPriceCnyDefaultTests(unittest.TestCase):
    def test_vsllm_custom_cny_with_untouched_default_73_and_quota_display(self):
        status = {
            "system_name": "VSLLM",
            "price": 7.3,
            "usd_exchange_rate": 1,
            "quota_per_unit": 500000,
            "quota_display_type": "CUSTOM",
            "custom_currency_symbol": "¥",
            "custom_currency_exchange_rate": 1,
            "model_plaza_quota_display": True,
        }
        p, note = P.topup_price(status)
        self.assertEqual(p, 1.0)
        self.assertIn("配额", note)
        self.assertIn("7.3", note)

    def test_cny_fx1_with_untouched_default_73_uses_1to1(self):
        status = {
            "price": 7.3,
            "usd_exchange_rate": 1,
            "quota_display_type": "CNY",
        }
        p, note = P.topup_price(status)
        self.assertEqual(p, 1.0)
        self.assertIn("1:1", note)

    def test_normal_usd_site_with_73_keeps_73(self):
        status = {
            "price": 7.3,
            "usd_exchange_rate": 7.3,
            "quota_display_type": "USD",
        }
        p, _ = P.topup_price(status)
        self.assertEqual(p, 7.3)

    def test_normal_cny_site_with_fx_73_keeps_73(self):
        status = {
            "price": 7.3,
            "usd_exchange_rate": 7.3,
            "quota_display_type": "CNY",
        }
        p, _ = P.topup_price(status)
        self.assertEqual(p, 7.3)

    def test_verified_real_bill_never_overridden(self):
        status = {
            "price": 7.3,
            "usd_exchange_rate": 1,
            "quota_display_type": "CNY",
            "verified_topup_cny": True,
        }
        p, _ = P.topup_price(status)
        self.assertEqual(p, 7.3)

    def test_enable_online_topup_true_keeps_declared_73(self):
        status = {
            "price": 7.3,
            "usd_exchange_rate": 1,
            "quota_display_type": "CNY",
            "enable_online_topup": True,
        }
        p, _ = P.topup_price(status)
        self.assertEqual(p, 7.3)

    def test_vsllm_gemini_4_carbon_per_call_normalizes_to_0_002_cny(self):
        pricing = {
            "group_ratio": {"default": 2},
            "usable_group": {"default": "默认分组"},
            "data": [
                {
                    "model_name": "gemini-4-carbon",
                    "quota_type": 1,
                    "model_ratio": 0,
                    "model_price": 0.001,
                    "completion_ratio": 0,
                    "enable_groups": ["default"],
                }
            ],
        }
        status = {
            "price": 7.3,
            "usd_exchange_rate": 1,
            "quota_per_unit": 500000,
            "quota_display_type": "CUSTOM",
            "custom_currency_symbol": "¥",
            "custom_currency_exchange_rate": 1,
            "model_plaza_quota_display": True,
        }
        quotes, meta = P.normalize_station("vsllm.com", pricing, status)
        self.assertEqual(meta["topup_price"], 1.0)
        self.assertTrue(meta.get("model_plaza_quota_display"))
        self.assertEqual(len(quotes), 1)
        self.assertAlmostEqual(quotes[0].call_cny, 0.002, places=6)


if __name__ == "__main__":
    unittest.main()

"""Regression tests preventing New API factory-default stripe_unit_price=8.0 from creating false Stripe tags."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))
if str(ROOT / "v2" / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "v2" / "scripts"))

import build_model_evidence as BME  # noqa: E402
import contacts as CTS  # noqa: E402
import refresh as REF  # noqa: E402


class StripeDefaultFalsePositiveTests(unittest.TestCase):
    def test_refresh_ignores_factory_default_stripe_unit_price(self) -> None:
        self.assertNotIn("stripe", REF._extract_payment_methods({"stripe_unit_price": 8.0}, None))
        self.assertNotIn("stripe", REF._extract_payment_methods({"stripe_unit_price": 1.0}, True))
        self.assertIn("stripe", REF._extract_payment_methods({"stripe_unit_price": 8.0, "stripe_enabled": True}, None))
        self.assertIn("stripe", REF._extract_payment_methods({"stripe_unit_price": 8.0, "enable_stripe_topup": 1}, None))
        self.assertIn("stripe", REF._extract_payment_methods({"stripe_unit_price": 8.0, "enable_stripe_topup": "true"}, None))

    def test_contacts_ignores_factory_default_stripe_unit_price(self) -> None:
        biz_off = CTS._extract_business_profile({"stripe_unit_price": 8.0}, [], [], "a.test")
        self.assertNotIn("stripe", biz_off.get("pay_methods") or [])
        biz_on = CTS._extract_business_profile({"stripe_unit_price": 8.0, "enable_stripe_topup": True}, [], [], "a.test")
        self.assertIn("stripe", biz_on.get("pay_methods") or [])

    def test_evidence_strips_unbacked_stripe_and_honors_explicit_false_veto(self) -> None:
        self.assertEqual(
            BME.build_pay_methods(None, None, {"payment_methods": ["stripe", "alipay"], "stripe_unit_price": 8.0}),
            ["alipay"],
        )
        self.assertEqual(
            BME.build_pay_methods(None, None, {"payment_methods": ["stripe"], "stripe_enabled": True}),
            ["stripe"],
        )
        # Explicit False must veto legacy enr_pay string even if "stripe" lingered in pay_methods_raw
        self.assertEqual(
            BME.build_pay_methods(
                {"business": {"pay_methods": ["stripe", "alipay"]}},
                {"enable_stripe_topup": False, "pay_methods_raw": ["stripe"]},
                None,
            ),
            ["alipay"],
        )

    def test_credit_card_token_not_mapped_to_card_shop(self) -> None:
        out: list[str] = []
        BME._extract_pay_tokens(["credit card", "bank card", "Visa Card"], out)
        self.assertNotIn("card_shop", out)
        out2: list[str] = []
        BME._extract_pay_tokens(["card_shop", "发卡网", "cdk"], out2)
        self.assertEqual(out2, ["card_shop"])


if __name__ == "__main__":
    unittest.main()

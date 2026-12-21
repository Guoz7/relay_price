import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import model_specs as MS  # noqa: E402


class TestOfficialPricesSync(unittest.TestCase):
    def test_deepseek_v32_and_cn_official_prices(self) -> None:
        reg = MS.load_official_prices(ROOT / "data" / "official-prices.json")
        self.assertEqual(MS.official_cny(reg["deepseek-v3.2"]), (2.0, 3.0, 0.2))
        self.assertEqual(MS.official_cny(reg["deepseek-reasoner"]), (2.0, 3.0, 0.2))
        self.assertEqual(MS.official_cny(reg["deepseek-r1"]), (4.0, 16.0, 1.0))
        self.assertEqual(MS.official_cny(reg["deepseek-v3"]), (2.0, 8.0, 0.5))
        self.assertEqual(MS.official_cny(reg["deepseek-v4-flash-0731"]), (1.0, 4.0, 0.02))
        self.assertEqual(MS.official_cny(reg["qwen3.5-plus"]), (0.8, 4.8, None))
        self.assertEqual(MS.official_cny(reg["qwen-plus"]), (0.8, 2.0, 0.16))

    def test_snapshots_deepseek_v32_official_and_median_sane(self) -> None:
        core_path = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "core.json"
        models_path = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "models.json"
        if not core_path.exists() or not models_path.exists():
            self.skipTest("internal snapshot files not present")
        core = json.loads(core_path.read_text(encoding="utf-8"))
        ds32 = next((f for f in core.get("flagships", []) if f.get("slug") == "deepseek-v3.2"), None)
        self.assertIsNotNone(ds32)
        assert ds32 is not None
        self.assertEqual(ds32["officialInCny"], 2.0)
        self.assertEqual(ds32["officialOutCny"], 3.0)
        self.assertEqual(ds32["officialCacheCny"], 0.2)
        # Guard against off-by-one bug where stationCount (636) was stored in medianMonthlyCny
        self.assertIsNotNone(ds32["medianMonthlyCny"])
        self.assertLess(ds32["medianMonthlyCny"], 50.0)
        self.assertGreater(ds32["stationCount"], 100)

        models = json.loads(models_path.read_text(encoding="utf-8")).get("rows", [])
        by_slug = {r[0]: r for r in models if isinstance(r, list) and len(r) >= 10}
        self.assertEqual(by_slug["deepseek-v3.2"][5:8], [2.0, 3.0, 0.2])
        self.assertEqual(by_slug["deepseek-v4-flash-0731"][5:8], [1.0, 4.0, 0.02])
        self.assertEqual(by_slug["qwen3.5-plus"][5:7], [0.8, 4.8])
        self.assertEqual(by_slug["qwen-plus"][5:8], [0.8, 2.0, 0.16])
        for r in models:
            if len(r) >= 8 and r[5] is not None and r[6] is not None:
                self.assertLessEqual(r[5], r[6], f"officialIn > officialOut on {r[0]}")


if __name__ == "__main__":
    unittest.main()

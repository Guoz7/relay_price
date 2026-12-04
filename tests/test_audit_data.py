import json
import sys
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import audit_data as AD  # noqa: E402
import build as B  # noqa: E402
import calc_page as CP  # noqa: E402
import consumer as CM  # noqa: E402
import en_page as EP  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
import psl  # noqa: E402
import scoring as S  # noqa: E402
import timeseries as TS  # noqa: E402


def _make_clean_root(td: str) -> Path:
    root = Path(td)
    (root / "data" / "verifications").mkdir(parents=True)
    (root / "dist").mkdir(parents=True)
    (root / "config.json").write_text(json.dumps({"usd_cny_rate": 6.67}), encoding="utf-8")
    (root / "data" / "official-prices.json").write_text(json.dumps({
        "updated_at": "2026-11-30",
        "models": {
            "gemini-4-carbon": {
                "provider": "google", "currency": "USD", "in_usd": 2.0, "out_usd": 10.0,
                "promo_until": "2026-11-30", "post_promo_in_usd": 4.0, "post_promo_out_usd": 20.0,
            }
        },
    }), encoding="utf-8")

    required = list(dict.fromkeys(
        list(TS.TRACKED) + list(B.FLAGSHIP_MODELS) + [x[0] for x in CP.CALC_MODELS] + list(EP.EN_FLAGSHIPS)
    ))
    specs_models = {}
    for m in required:
        if m == "deepseek-v4.1-flash":
            specs_models[m] = {"provider": "deepseek", "source": "official-registry", "price_verified": True, "currency": "CNY", "in_cny": 1.0, "out_cny": 4.0}
        elif m == "deepseek-v4-pro":
            specs_models[m] = {"provider": "deepseek", "source": "official-registry", "price_verified": True, "currency": "CNY", "in_cny": 4.5, "out_cny": 13.5}
        elif m.startswith("gpt-"):
            specs_models[m] = {"provider": "openai", "source": "models.dev", "price_verified": True, "currency": "USD", "in_usd": 2.0, "out_usd": 10.0}
        elif m.startswith("claude-"):
            specs_models[m] = {"provider": "anthropic", "source": "models.dev", "price_verified": True, "currency": "USD", "in_usd": 2.0, "out_usd": 10.0}
        elif m.startswith("gemini-"):
            specs_models[m] = {"provider": "google", "source": "models.dev", "price_verified": True, "currency": "USD", "in_usd": 0.75, "out_usd": 3.75}
        elif m.startswith("kimi-"):
            specs_models[m] = {"provider": "moonshotai-cn", "source": "official-registry", "price_verified": True, "currency": "CNY", "in_cny": 13.0, "out_cny": 68.0}
    (root / "data" / "model-specs.json").write_text(json.dumps({"models": specs_models}), encoding="utf-8")
    (root / "data" / "intel.json").write_text(json.dumps({"good.test": {"domain_age_days": 500}}), encoding="utf-8")
    (root / "data" / "verifications" / "latest.json").write_text(json.dumps({
        "stations": {"spoof.test": {"verdict": "fake"}, "good.test": {"verdict": "verified_live"}}
    }), encoding="utf-8")
    (root / "dist" / "station-index.json").write_text(json.dumps({
        "rows": [{"d": "good.test", "n": "Good Relay", "age": 500}]
    }), encoding="utf-8")
    (root / "dist" / "search-index.json").write_text(json.dumps([{"m": "deepseek-v4.1-flash", "n": 100}]), encoding="utf-8")
    (root / "dist" / "index.html").write_text(
        '<html><script type="application/json" id="wiz-data">{"results":{"s1":{"main":[{"dom":"good.test"}]}}}</script>'
        '<table class="plain fx-tbl"><tr><td class="fx-rec"><a href="/site/good.test/">Good</a></td></tr></table></html>',
        encoding="utf-8",
    )
    return root


class DataAuditAndHygieneTests(unittest.TestCase):
    def test_clean_fixture_passes_zero_hard_fails_and_warns_on_promo_expiry(self):
        with tempfile.TemporaryDirectory() as td:
            root = _make_clean_root(td)
            rep = AD.run_audit(root, skip_raw=True, as_of=date(2026, 11, 30))
            self.assertTrue(rep["passed"], msg=rep["gates"])
            self.assertEqual(rep["hard_fail_count"], 0)
            g1 = rep["gates"][0]
            self.assertTrue(any("gemini-4-carbon" in w and "今日到期" in w for w in g1["warnings"]))

    def test_catches_3p_price_generic_name_shared_host_age_leak_and_fake_rec_leak(self):
        with tempfile.TemporaryDirectory() as td:
            root = _make_clean_root(td)
            sp = json.loads((root / "data" / "model-specs.json").read_text(encoding="utf-8"))
            sp["models"]["glm-5.3"] = {"provider": "302ai", "source": "models.dev", "price_verified": True, "in_usd": 1.4, "out_usd": 4.4}
            (root / "data" / "model-specs.json").write_text(json.dumps(sp), encoding="utf-8")

            (root / "dist" / "station-index.json").write_text(json.dumps({
                "rows": [
                    {"d": "sub2.test", "n": "Sub2API", "age": 300},
                    {"d": "tenant.pages.dev", "n": "Tenant", "sh": "pages.dev", "age": 2000},
                ]
            }), encoding="utf-8")

            (root / "dist" / "index.html").write_text(
                '<html><script type="application/json" id="wiz-data">{"results":{"s1":{"main":[{"dom":"spoof.test"}]}}}</script>'
                '<table class="plain fx-tbl"><tr><td class="fx-rec"><a href="/site/spoof.test/">Spoof</a></td></tr></table></html>',
                encoding="utf-8",
            )

            rep = AD.run_audit(root, skip_raw=True, as_of=date(2026, 11, 30))
            self.assertFalse(rep["passed"])
            by_g = {g["gate"]: g for g in rep["gates"]}
            self.assertTrue(by_g["1_official_pricing"]["hard_fails"])
            self.assertTrue(by_g["3_display_names"]["hard_fails"])
            self.assertTrue(by_g["4_domain_age_hygiene"]["hard_fails"])
            self.assertTrue(by_g["5_verification_anti_spoof"]["hard_fails"])

    def test_psl_eu_cc_pp_ua_and_pricing_pool_caveats_and_mark_anomalies_high_and_fake_rec_block(self):
        self.assertEqual(psl.multi_level_suffix_of("foo.eu.cc"), "eu.cc")
        self.assertEqual(psl.registrable_root("api.foo.pp.ua"), "foo.pp.ua")

        self.assertIn("自称账号/订阅池", P.extract_caveats("codex-plus", "GPT-Plus订阅号池"))
        self.assertIn("自称CLI渠道", P.extract_caveats("gemini-cli", ""))
        self.assertIn("特惠/限时分组", P.extract_caveats("claude-cheap", ""))
        self.assertEqual(CM.CAVEAT_TYPES["自称账号/订阅池"], "工具特惠线")

        # Extreme high misconfig / virtual currency must be marked anomaly=True
        med_q = [
            P.Quote("d1", "m", "m", "deepseek", "token", "default", 1.0, None, input_cny=1.0, output_cny=4.0, lane="standard"),
            P.Quote("d2", "m", "m", "deepseek", "token", "default", 1.0, None, input_cny=1.0, output_cny=4.0, lane="standard"),
            P.Quote("d3", "m", "m", "deepseek", "token", "default", 1.0, None, input_cny=1.0, output_cny=4.0, lane="standard"),
            P.Quote("d4", "m", "m", "deepseek", "token", "default", 1.0, None, input_cny=1.0, output_cny=4.0, lane="standard"),
        ]
        crazy_hi = P.Quote("coin.test", "m", "m", "deepseek", "token", "小叶币", 1.0, None, input_cny=500.0, output_cny=400.0, lane="standard")
        B.mark_anomalies({"m": [*med_q, crazy_hi]}, {"anomaly_factor": 30, "mix_input_weight": 3, "mix_output_weight": 1})
        self.assertTrue(crazy_hi.anomaly)

        # Fake / suspect station verdict blocked from is_reliable_rec
        now = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
        dims = [S.Dim("stability", 90, ""), S.Dim("longevity", 90, ""), S.Dim("transparency", 90, ""), S.Dim("reputation", 90, ""), S.Dim("latency", 90, "")]
        st_fake = {"fetched_at": now, "verdict": "fake", "score": S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)}
        st_ok = {"fetched_at": now, "verdict": "verified_live", "score": S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=10)}
        q_ok = P.Quote("good.test", "m", "m", "deepseek", "token", "default", 1.0, None, input_cny=1.0, output_cny=4.0, lane="standard")
        self.assertFalse(B.is_reliable_rec(med_q[0], st_fake, {"stale_days": 2, "mix_input_weight": 3, "mix_output_weight": 1}, now))
        self.assertTrue(B.is_reliable_rec(q_ok, st_ok, {"stale_days": 2, "mix_input_weight": 3, "mix_output_weight": 1}, now))

    def test_model_specs_thinking_and_xiaomi_1p(self):
        md = {
            "claude-opus-4-6": {"provider": "anthropic", "source": "models.dev", "in_usd": 5.0, "out_usd": 25.0, "cache_usd": 0.5},
            "claude-opus-4-6-thinking": {"provider": "302ai", "source": "models.dev", "in_usd": 9.9, "out_usd": 49.9, "context": 1000000},
            "gemini-3.1-flash-lite": {"provider": "google", "source": "models.dev", "in_usd": 0.25, "out_usd": 1.5, "cache_usd": 0.025},
            "gemini-3.1-flash-lite-preview": {"provider": "edenai", "source": "models.dev", "in_usd": 0.99, "out_usd": 3.99},
        }
        merged = MS.merge_specs(md, {})
        self.assertEqual(merged["claude-opus-4-6-thinking"]["in_usd"], 5.0)
        self.assertEqual(merged["claude-opus-4-6-thinking"]["provider"], "anthropic")
        self.assertEqual(merged["gemini-3.1-flash-lite-preview"]["in_usd"], 0.25)
        self.assertEqual(merged["gemini-3.1-flash-lite-preview"]["provider"], "google")
        self.assertTrue(MS.is_official_price_provider("mimo-v2.6-pro", "xiaomi"))
        self.assertFalse(MS.is_official_price_provider("mimo-v2.6-pro", "xiaomi-token-plan-sgp"))

    def test_gate7_allows_renewable_oauth_and_sub2api_jwt(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "data").mkdir()
            (root / "data" / "auth-targets.local.json").write_text(json.dumps({
                "sub_rt.test": {"system": "sub2api", "access_token": "eyJ_sub", "refresh_token": "rt_ok", "oauth_provider": "google"},
                "sub_pw.test": {"system": "sub2api", "access_token": "eyJ_pw", "email": "a@b.c", "password": "pw"},
                "bare.test": {"access_token": "eyJ_stale"},
            }), encoding="utf-8")
            g7 = AD.audit_gate7_secret_hygiene(root)
            self.assertEqual(g7["metrics"]["local_auth_targets_count"], 3)
            self.assertEqual(g7["metrics"]["expiring_jwt_or_cookie_count"], 1)

    def test_gate7_checks_closed_catalog_for_leaked_secrets(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "data").mkdir()
            cat_p = root / "data" / "closed-catalog.json"
            cat_p.write_text(json.dumps({
                "updated_at": "2026-12-04T00:00:00+00:00",
                "stations": {
                    "clean.test": {"domain": "clean.test", "model_count": 2, "models": ["gpt-4o-mini", "claude-sonnet-5-5"]},
                },
            }), encoding="utf-8")
            g_ok = AD.audit_gate7_secret_hygiene(root)
            self.assertEqual(g_ok["hard_fails"], [])
            self.assertEqual(g_ok["metrics"]["closed_catalog_stations"], 1)

            cat_p.write_text(json.dumps({
                "stations": {
                    "bad.test": {"domain": "bad.test", "password": "oops", "models": ["sk-LEAKED_KEY_0123456789ABCDEF"]},
                },
            }), encoding="utf-8")
            g_bad = AD.audit_gate7_secret_hygiene(root)
            self.assertEqual(g_bad["status"], "fail")
            self.assertGreaterEqual(len(g_bad["hard_fails"]), 2)


if __name__ == "__main__":
    unittest.main()

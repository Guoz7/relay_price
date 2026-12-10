"""P0/P1 data-truth regression locks (Python pipeline).

Covers: no guessed cache price in monthly estimates, official-API savings baseline, pure liveness pings never
promoted to L2+, and the conservative asymmetric rate corroboration (explicit-text evidence + 7.3 anchor).
"""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import build as B  # noqa: E402
import pricing_math as PM  # noqa: E402


def _load_bme():
    spec = importlib.util.spec_from_file_location("bme_truth_mod", ROOT / "v2" / "scripts" / "build_model_evidence.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


BME = _load_bme()


class PricingMathTruthTests(unittest.TestCase):
    def test_missing_cache_price_is_never_guessed(self):
        # 3.6M in + 0.9M out, NO cache hit credit when cache price is unknown
        exp = 3.6 * 2.0 + 0.9 * 8.0
        self.assertAlmostEqual(PM.monthly_estimate_cny(2.0, 8.0, None), exp, places=6)
        self.assertAlmostEqual(PM.monthly_estimate_cny(2.0, 8.0, None, cache_pct=90), exp, places=6)
        # must be strictly dearer than the old "input*0.10" fabrication
        old_guess = 3.6 * (0.5 * 2.0 + 0.5 * 0.2) + 0.9 * 8.0
        self.assertGreater(PM.monthly_estimate_cny(2.0, 8.0, None), old_guess)

    def test_published_cache_price_still_discounts(self):
        exp = 3.6 * (0.5 * 2.0 + 0.5 * 0.2) + 0.9 * 8.0
        self.assertAlmostEqual(PM.monthly_estimate_cny(2.0, 8.0, 0.2), exp, places=6)
        # an explicitly published zero cache price is a real price, not "missing"
        self.assertLess(PM.monthly_estimate_cny(2.0, 8.0, 0.0), PM.monthly_estimate_cny(2.0, 8.0, 0.2))

    def test_official_monthly_and_savings_vs_official(self):
        off = PM.calc_official_monthly_cny(2.0, 8.0, None)
        self.assertAlmostEqual(off, PM.monthly_estimate_cny(2.0, 8.0, None), places=6)
        self.assertEqual(PM.calc_savings_vs_official_pct(off / 2, off), 50)
        self.assertEqual(PM.calc_savings_vs_official_pct(off * 1.5, off), -50)
        self.assertEqual(PM.calc_savings_vs_official_pct(off * 0.001, off), 99)  # never rounds up to 100
        self.assertEqual(PM.calc_savings_vs_official_pct(0.0, off), 100)
        self.assertIsNone(PM.calc_savings_vs_official_pct(1.0, None))
        self.assertIsNone(PM.calc_savings_vs_official_pct(None, off))
        self.assertIsNone(PM.calc_savings_vs_official_pct(1.0, 0.0))


class VerifTelemetryTruthTests(unittest.TestCase):
    def test_pure_liveness_ping_is_not_l2plus(self):
        ping = {
            "verdict": "verified_live",
            "latest_self": {"model": "", "metrics": {"ttft_ms": 79, "latency_ms": 79}},
            "latest_external": [],
            "models": {},
        }
        vt = B._extract_verif_telemetry(ping)
        self.assertEqual(vt["vl"], "L1")
        self.assertIsNone(vt["ms"], "a bare ping latency must not masquerade as a model TTFT")

    def test_unknown_model_ping_is_l1(self):
        rec = {"verdict": "verified_live", "model": "unknown", "latest_external": [{"model": "Unknown"}]}
        self.assertEqual(B._extract_verif_telemetry(rec)["vl"], "L1")

    def test_real_model_level_probe_keeps_l2plus(self):
        rec = {
            "verdict": "verified_live",
            "latest_self": {"model": ""},
            "models": {"gpt-6-astra": {"verdict": "authentic"}},
        }
        self.assertEqual(B._extract_verif_telemetry(rec)["vl"], "L2+")
        self.assertEqual(B._extract_verif_telemetry({"verdict": "verified_live", "model": "gpt-6-astra"})["vl"], "L2+")

    def test_authentic_and_flagged_verdicts_unchanged(self):
        self.assertEqual(B._extract_verif_telemetry({"verdict": "authentic"})["vl"], "L2+")
        self.assertEqual(B._extract_verif_telemetry({"verdict": "fake"})["vl"], "L2!")
        self.assertEqual(B._extract_verif_telemetry(None)["vl"], "L0")

    def test_generic_latency_ms_is_not_ttft(self):
        rec = {"verdict": "authentic", "metrics": {"latency_ms": 900}}
        self.assertIsNone(B._extract_verif_telemetry(rec)["ms"])
        rec2 = {"verdict": "authentic", "metrics": {"ttft_ms": 450}}
        self.assertEqual(B._extract_verif_telemetry(rec2)["ms"], 450)


class ExplicitRateEvidenceTests(unittest.TestCase):
    def test_extracts_verbatim_excerpt_within_limit(self):
        txt = "欢迎使用本站。充值汇率 1元=1刀，欢迎选购。\n其他公告"
        hit = BME.extract_explicit_rate_evidence(txt)
        self.assertIsNotNone(hit)
        rate, ex = hit
        self.assertAlmostEqual(rate, 1.0)
        self.assertIn("1元=1刀", ex)
        self.assertLessEqual(len(ex), BME.RATE_EVIDENCE_MAX)

    def test_long_notice_excerpt_truncated_to_120(self):
        txt = ("公告" * 200) + "。汇率：7.3，请知悉" + ("补充" * 200)
        hit = BME.extract_explicit_rate_evidence(txt)
        self.assertIsNotNone(hit)
        self.assertLessEqual(len(hit[1]), 120)
        self.assertAlmostEqual(hit[0], 7.3)

    def test_noise_and_negation_rejected(self):
        for noise in (
            "警惕1元1美金的充值骗局",
            "本站模型价格每百万token 1000 元，请注意",
            "官方1.4折（1美金≈7.3元）",
            "因上游成本调整，Azure 分组价格下调 调整前 1元 / 1美金额度 ➜ 调整后 0.5元 / 1美金额度",
            "",
        ):
            self.assertIsNone(BME.extract_explicit_rate_evidence(noise), noise)

    def test_classify_rate_notice_only_is_l_c_flag_not_multi_source(self):
        flag, rate, _ = BME.classify_rate(
            "x.example", None, False, "本站汇率 1:1 人民币充值", [], "", None, None, ""
        )
        self.assertEqual(flag, "NOTICE_EXPLICIT_RATE")
        self.assertAlmostEqual(rate, 1.0)

    def test_circular_auto_topup_note_is_not_evidence(self):
        flag, rate, _ = BME.classify_rate("x.example", None, False, "", [], "¥1 = $1 额度", None, None, "")
        self.assertEqual(flag, "NULL_RATE")
        self.assertIsNone(rate)

    def test_refine_attaches_evidence_to_corroborated_multi_source(self):
        flag, rate, ev, note = BME.refine_rate_with_evidence("MULTI_SOURCE", 1.0, "充值比例 1元=1刀", None)
        self.assertEqual(flag, "MULTI_SOURCE")
        self.assertIn("1元=1刀", ev or "")

    def test_refine_drops_unverifiable_notice_upgrade(self):
        flag, rate, ev, note = BME.refine_rate_with_evidence("NOTICE_EXPLICIT_RATE", 1.0, "没有汇率信息", None)
        self.assertEqual(flag, "NULL_RATE")
        self.assertIsNone(ev)


def _quote(family, canon, pin, pout, group="default", ratio=1.0, **kw):
    base = dict(
        kind="token", lane="standard", free=False, welfare=False, caveats=[], group=group, group_ratio=ratio,
        family=family, canonical=canon, input_usd=pin, output_usd=pout,
    )
    base.update(kw)
    return SimpleNamespace(**base)


OFFICIAL = {
    "claude-sonnet-5-5": (13.34, 66.7),
    "gpt-6.1-sol": (10.0, 40.0),
    "deepseek-v4.1-flash": (2.0, 8.0),
}


class AnchorInferenceTests(unittest.TestCase):
    def _samples(self, u_by_fam):
        return {f: {"u": u, "n": 1} for f, u in u_by_fam.items()}

    def test_collect_excludes_welfare_caveat_free_and_high_ratio(self):
        qs = [
            _quote("claude", "claude-sonnet-5-5", 0.4, 2.0),
            _quote("claude", "claude-sonnet-5-5", 0.01, 0.05, welfare=True),
            _quote("gpt", "gpt-6.1-sol", 0.3, 1.2, caveats=["逆向"]),
            _quote("gpt", "gpt-6.1-sol", 0.3, 1.2, free=True),
            _quote("deepseek", "deepseek-v4.1-flash", 0.1, 0.4, group="vip", ratio=1.5),
            _quote("deepseek", "deepseek-v4.1-flash", 0.1, 0.4, kind="call"),
        ]
        out = BME.collect_anchor_samples(qs, OFFICIAL)
        self.assertEqual(set(out), {"claude"})

    def test_same_family_variants_count_once(self):
        qs = [
            _quote("claude", "claude-sonnet-5-5", 0.4, 2.0),
            _quote("claude", "claude-opus-5-5", 0.8, 4.0),
        ]
        off = dict(OFFICIAL, **{"claude-opus-5-5": (26.68, 133.4)})
        out = BME.collect_anchor_samples(qs, off)
        self.assertEqual(list(out), ["claude"])
        self.assertEqual(out["claude"]["n"], 2)

    def test_needs_two_families(self):
        self.assertIsNone(BME.evaluate_anchor_73(self._samples({"claude": 0.03})))

    def test_infers_73_only_when_1to1_absurd_and_73_plausible(self):
        v = BME.evaluate_anchor_73(self._samples({"claude": 0.03, "gpt": 0.04}))
        self.assertEqual(v, ("infer73", "anchor:2fam@7.3"))

    def test_one_dissenting_family_blocks_inference(self):
        self.assertIsNone(BME.evaluate_anchor_73(self._samples({"claude": 0.03, "gpt": 0.2})))
        self.assertIsNone(BME.evaluate_anchor_73(self._samples({"claude": 0.03, "gpt": 0.01})))  # 7.3x = 0.07 (<0.15)

    def test_never_promotes_to_one_to_one_from_prices_alone(self):
        # 7.3 reading ~7x official while 1:1 ~ official: only a review note, never an inference flag
        v = BME.evaluate_anchor_73(self._samples({"claude": 0.95, "gpt": 1.0}))
        self.assertEqual(v[0], "review")
        flag, rate, ev, note = BME.refine_rate_with_evidence(
            "AMBIGUOUS_73", None, "", self._samples({"claude": 0.95, "gpt": 1.0})
        )
        self.assertEqual(flag, "AMBIGUOUS_73")
        self.assertEqual(note, "anchor-review")
        self.assertIn("review", ev)

    def test_anchor_applies_to_ambiguous_73_only(self):
        s = self._samples({"claude": 0.03, "gpt": 0.04})
        for flag in ("USD_FX_CONFLICT", "SUSPECTED_DEFAULT_73", "NULL_RATE", "CLAIMED", "LIKELY_TRUE_USD", "VERIFIED"):
            out_flag, _, ev, _ = BME.refine_rate_with_evidence(flag, 1.0, "", s)
            self.assertEqual(out_flag, flag, flag)
            self.assertIsNone(ev, flag)
        out_flag, rate, ev, note = BME.refine_rate_with_evidence("AMBIGUOUS_73", None, "", s)
        self.assertEqual((out_flag, rate, ev, note), ("ANCHOR_INFERRED_73", 7.3, "anchor:2fam@7.3", "anchor-inferred"))


IDENTITIES = ("agentied.top", "api.odys.work", "thirdparty.example")


class IdentityNeutralRateTests(unittest.TestCase):
    """0 identity privilege: operator-owned and third-party domains get byte-identical rate verdicts."""

    def test_classify_rate_is_identical_across_identities(self):
        scenarios = [
            # (topup_price, verified_topup, notice, pay, note, ds_in, raw_status)
            (1.0, False, "", [], "", None, {"price": 1.0, "usd_exchange_rate": 1.0, "quota_display_type": "USD"}),
            (1.0, False, "本站汇率 1:1 人民币充值", [], "", None, None),
            (7.3, False, "", ["alipay"], "", 20.0, None),
            (7.3, False, "", [], "", None, None),
            (1.0, False, "", [], "", None, {"price": 1.0, "usd_exchange_rate": 7.2, "quota_display_type": "USD"}),
            (None, False, "", [], "", None, None),
            (1.0, True, "", [], "", None, None),
        ]
        for sc in scenarios:
            outs = {
                dom: BME.classify_rate(dom, sc[0], sc[1], sc[2], sc[3], sc[4], sc[5], sc[6], "same-site")
                for dom in IDENTITIES
            }
            self.assertEqual(len(set(map(repr, outs.values()))), 1, f"identity leak for {sc}: {outs}")
            if not sc[1]:
                for dom, out in outs.items():
                    self.assertNotEqual(out[0], "VERIFIED", f"{dom} got VERIFIED without verified_topup: {sc}")

    def _run_main(self, status: dict) -> dict:
        import gzip
        import json
        import tempfile
        from unittest import mock

        def row(d):
            return [d, "SameName", "B", 80.0, 1, "active", 0, "", 100.0, 50, 50, "llll", None, 50, 100, 1.0, 80.0, 1.0] + [None] * 24

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir, raw_dir, snap_dir = root / "data", root / "data" / "raw", root / "snap"
            for d in (raw_dir, data_dir / "ops", snap_dir):
                d.mkdir(parents=True, exist_ok=True)
            (snap_dir / "stations.json").write_text(json.dumps({"rows": [row(d) for d in IDENTITIES]}), encoding="utf-8")
            (snap_dir / "core.json").write_text(json.dumps({"flagships": [{"slug": "deepseek-v3.2"}]}), encoding="utf-8")
            for d in IDENTITIES:
                with gzip.open(raw_dir / f"{d}.json.gz", "wt", encoding="utf-8") as fh:
                    json.dump({"domain": d, "status": dict(status), "pricing": {"data": []}}, fh)
            with (
                mock.patch.object(BME, "DATA_DIR", data_dir),
                mock.patch.object(BME, "RAW_DIR", raw_dir),
                mock.patch.object(BME, "SNAP_DIR", snap_dir),
            ):
                BME.main()
            return json.loads((snap_dir / "evidence-stations.json").read_text(encoding="utf-8"))["s"]

    def test_full_builder_yields_same_flag_and_extracted_for_every_identity(self):
        # rateGrade is a pure function of (rateFlag, rateExtracted, rateEvidence, age) in the Worker's
        # evaluateRateEvidence, so identical tuples [5],[6],[14],[22] here imply identical grades downstream.
        for status, expect in (
            ({"price": 1.0, "usd_exchange_rate": 1.0, "quota_display_type": "USD"}, "CLAIMED"),
            ({"price": 1.0, "usd_exchange_rate": 7.2, "quota_display_type": "USD"}, "USD_FX_CONFLICT"),
            ({"price": 1.0, "verified_topup_cny": True}, "VERIFIED"),
        ):
            ev = self._run_main(status)
            sigs = {d: (ev[d][5], ev[d][6], ev[d][14], ev[d][22] if len(ev[d]) > 22 else None) for d in IDENTITIES}
            self.assertEqual(len(set(sigs.values())), 1, f"identity leak: {sigs}")
            for d in IDENTITIES:
                self.assertEqual(ev[d][5], expect, d)


if __name__ == "__main__":
    unittest.main()

import gzip
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import build_procurement_catalog as BPC  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402

CATALOG_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "procurement-catalog.json"
EV_STATIONS_PATH = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "evidence-stations.json"
OFFICIAL_PRICES_PATH = ROOT / "data" / "official-prices.json"


def _load_ev_map() -> dict[str, dict]:
    if not EV_STATIONS_PATH.is_file():
        return {}
    doc = json.loads(EV_STATIONS_PATH.read_text(encoding="utf-8"))
    raw = doc.get("s") if isinstance(doc.get("s"), dict) else (doc.get("stations") or {})
    out: dict[str, dict] = {}
    for k, v in raw.items():
        dom = str(k).strip().lower()
        if isinstance(v, dict):
            out[dom] = v
        elif isinstance(v, list):
            out[dom] = {
                "rateFlag": v[5] if len(v) > 5 else "",
                "rateExtracted": v[6] if len(v) > 6 else None,
                "payMethods": v[9] if len(v) > 9 and isinstance(v[9], list) else [],
            }
    return out


class TestProcurementDataIntegrityUnit(unittest.TestCase):
    def test_model_tier_mismatch_guard(self) -> None:
        # Must reject sibling / lower-tier leakage
        self.assertTrue(BPC._is_model_tier_mismatch("gpt-6.3-astra", "gpt-6.3-sol"))
        self.assertTrue(BPC._is_model_tier_mismatch("gpt-6.2-astra", "gpt-6.2-sol"))
        self.assertTrue(BPC._is_model_tier_mismatch("gpt-6-astra", "gpt-6.1-sol"))
        self.assertTrue(BPC._is_model_tier_mismatch("gpt-6.3-astra", "gpt-6.3-mini"))
        self.assertTrue(BPC._is_model_tier_mismatch("claude-opus-5-5", "claude-opus-4-6"))
        self.assertTrue(BPC._is_model_tier_mismatch("claude-opus-5-5", "claude-opus-4-7"))
        self.assertTrue(BPC._is_model_tier_mismatch("claude-opus-5-5", "claude-sonnet-5-5"))
        self.assertTrue(BPC._is_model_tier_mismatch("claude-sonnet-5-5", "claude-sonnet-4-6"))
        self.assertTrue(BPC._is_model_tier_mismatch("claude-sonnet-5-5", "claude-haiku-5-5"))
        self.assertTrue(BPC._is_model_tier_mismatch("mimo-v2.6-pro", "mimo-v2.6-flash"))
        self.assertTrue(BPC._is_model_tier_mismatch("qwen4-max", "qwen4-flash"))
        self.assertTrue(BPC._is_model_tier_mismatch("gemini-4-carbon", "gemini-4-argon"))
        self.assertTrue(BPC._is_model_tier_mismatch("gemini-4-carbon", "gemini-4-hydrogen"))
        self.assertTrue(BPC._is_model_tier_mismatch("gemini-4-carbon", "gemini-3.8-flash"))
        self.assertTrue(BPC._is_model_tier_mismatch("glm-5.3", "glm-5.3-flash"))
        self.assertTrue(BPC._is_model_tier_mismatch("glm-5.3", "glm-5.3-flashx"))
        self.assertTrue(BPC._is_model_tier_mismatch("glm-5.3", "glm-5.4"))

        # Must NOT false-positive on valid exact models or substrings like "mini" inside "gemini"
        self.assertFalse(BPC._is_model_tier_mismatch("gpt-6.3-astra", "gpt-6.3-astra"))
        self.assertFalse(BPC._is_model_tier_mismatch("gpt-6.3-astra", "openai/gpt-6.3-astra"))
        self.assertFalse(BPC._is_model_tier_mismatch("claude-opus-5-5", "anthropic/claude-opus-5-5"))
        self.assertFalse(BPC._is_model_tier_mismatch("gemini-3-pro-image", "gemini-3-pro-image-preview"))
        self.assertFalse(BPC._is_model_tier_mismatch("minimax-m4", "minimax-m4"))
        self.assertFalse(BPC._is_model_tier_mismatch("glm-5.3", "glm-5.3"))

    def test_wholesale_trap_regex(self) -> None:
        traps = [
            ("Claude-Kiro-低智商", "claude-opus-5-5"),
            ("默认降智商，但可鹈鹕", "gpt-6.3-astra"),
            ("降智分组", "gpt-6.3-astra"),
            ("Claude-AWSQ", "claude-opus-5-5"),
            ("AWS -Q满血克劳德", "claude-opus-5-5"),
            ("F5-AWS Quick", "claude-opus-5-5"),
            ("Aws_Quick Cluade", "claude-opus-5-5"),
            ("Claude AWS-Q #1", "claude-opus-5-5"),
            ("Claude逆向", "claude-opus-5-5"),
            ("国产特惠反代渠道", "deepseek-v4.1-flash"),
            ("default", "熊猫-特供-按量-满血逆-claude-opus-4-6"),
            ("default", "[官逆-量]gemini-3.8-flash"),
            ("Free", "gpt-6.3-astra"),
            ("GrokFree", "grok-4.7"),
            ("KiroFree", "claude-opus-5-5"),
            ("免费组", "deepseek-v4.1-flash"),
            ("公益", "deepseek-v4.1-flash"),
            ("福利分组", "gpt-6.3-astra"),
            ("测试分组", "gpt-6.3-astra"),
            ("cheap", "veo-3.1"),
            ("c-cheap-think-99", "claude-opus-5-5"),
            ("Claude【cursor反代】", "claude-opus-5-5"),
            ("windsurf-pool", "claude-sonnet-5-5"),
        ]
        for grp, rm in traps:
            self.assertTrue(BPC.is_wholesale_trap(grp, rm), f"Expected trap block for ({grp!r}, {rm!r})")

        clean = [
            ("default", "gpt-6.3-astra"),
            ("gpt-pro", "gpt-6.3-astra"),
            ("GPT不降智", "gpt-6.3-astra"),
            ("astra不降智", "gpt-6.3-astra"),
            ("GPT-Pro不降智分组", "gpt-6.3-astra"),
            ("claude-aws不降智", "claude-opus-5-5"),
            ("Claude AWS", "claude-opus-5-5"),
            ("nofree", "deepseek-v4.1-flash"),
        ]
        for grp, rm in clean:
            self.assertFalse(BPC.is_wholesale_trap(grp, rm), f"Unexpected trap false-positive for ({grp!r}, {rm!r})")

    def test_honest_pay_methods(self) -> None:
        # Notice-only hint must never appear as bare "alipay"
        self.assertEqual(
            BPC._format_honest_pay_methods("notice-only.example", ["alipay"], {}, {}),
            "公告提及:alipay(未核)",
        )
        # Verified status flag appears bare
        self.assertEqual(
            BPC._format_honest_pay_methods(
                "verified.example", ["alipay"], {}, {"AlipayFaceToFaceEnabled": True}
            ),
            "alipay",
        )
        # Verified post-login checkout pay_methods appear bare
        self.assertEqual(
            BPC._format_honest_pay_methods(
                "pl.example",
                [],
                {"pl.example": {"topup_info": {"pay_methods": [{"type": "alipay"}, {"type": "wxpay"}]}}},
                {},
            ),
            "alipay, wxpay",
        )
        # Unknown / fake legacy placeholder falls back to "支付待核"
        self.assertEqual(
            BPC._format_honest_pay_methods("unknown.example", ["支付宝/微信(待核)"], {}, {}),
            "支付待核",
        )
        self.assertEqual(BPC._format_honest_pay_methods("unknown.example", [], {}, {}), "支付待核")

    def test_usd_fx_conflict_fallback_scaling_without_raw_norm(self) -> None:
        # Non-L-A USD_FX_CONFLICT row lacking raw .json.gz (meta=None) MUST still scale conservatively
        row = {
            "domain": "no-raw.example",
            "rateGrade": "L-C",
            "walletRate": 1.0,
            "inCny": 0.12,
            "outCny": 0.60,
            "cacheCny": 0.006,
            "callCny": None,
            "verifiedNote": "",
        }
        ev = {"rateFlag": "USD_FX_CONFLICT", "rateExtracted": 7.3}
        fx_scaled, tp, orig_tp = BPC._apply_fx_conflict_scaling(row, ev, meta=None, st_topup=1.0)
        self.assertTrue(fx_scaled)
        self.assertEqual(tp, 7.3)
        BPC._scale_row_prices_fallback(row, tp, orig_tp)
        self.assertEqual(row["rateGrade"], "L-D")
        self.assertEqual(row["walletRate"], 7.3)
        self.assertAlmostEqual(row["inCny"], 0.876, places=3)
        self.assertAlmostEqual(row["outCny"], 4.38, places=2)
        self.assertIn("汇率歧义", row["verifiedNote"])

        # Verified L-A row must NOT be distorted
        row_la = {
            "domain": "verified-la.example",
            "rateGrade": "L-A",
            "walletRate": 1.0,
            "inCny": 1.0,
            "outCny": 5.0,
            "cacheCny": None,
            "callCny": None,
            "verifiedNote": "",
        }
        fx_scaled_la, _, _ = BPC._apply_fx_conflict_scaling(row_la, ev, meta=None, st_topup=1.0)
        self.assertFalse(fx_scaled_la)
        self.assertEqual(row_la["rateGrade"], "L-A")
        self.assertEqual(row_la["walletRate"], 1.0)


class TestCompiledProcurementCatalogIntegrity(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not CATALOG_PATH.is_file():
            raise unittest.SkipTest("procurement-catalog.json not present")
        cls.catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        cls.projects = cls.catalog.get("projects") or []
        cls.by_slug = {p["meta"]["modelSlug"]: p for p in cls.projects}
        cls.ev_map = _load_ev_map()
        cls.off_reg = MS.load_official_prices(OFFICIAL_PRICES_PATH)
        cls.mspecs = MS.load_model_specs(ROOT / "data")

    def test_zero_fake_pay_placeholder(self) -> None:
        bad = [
            (p["meta"]["modelSlug"], r["domain"], r.get("payMethods"))
            for p in self.projects
            for r in p["rows"]
            if "支付宝/微信(待核)" in str(r.get("payMethods") or "")
        ]
        self.assertEqual(bad, [], f"Found fake payMethods placeholder rows: {bad[:5]}")

    def test_zero_unscaled_usd_fx_conflict_rows(self) -> None:
        bad = []
        for p in self.projects:
            slug = p["meta"]["modelSlug"]
            for r in p["rows"]:
                dom = str(r.get("domain") or "").lower()
                ev = self.ev_map.get(dom) or {}
                if ev.get("rateFlag") != "USD_FX_CONFLICT":
                    continue
                if str(r.get("rateGrade") or "") == "L-A":
                    continue
                wr = r.get("walletRate")
                if wr is None or float(wr) <= 1.5:
                    bad.append((slug, dom, wr, r.get("rateGrade"), r.get("inCny"), r.get("callCny")))
        self.assertEqual(bad, [], f"Found unscaled USD_FX_CONFLICT rows: {bad[:10]}")

    def test_zero_sibling_model_mismatches(self) -> None:
        bad = []
        for p in self.projects:
            slug = p["meta"]["modelSlug"]
            for r in p["rows"]:
                rm = str(r.get("rawModel") or "")
                if BPC._is_model_tier_mismatch(slug, rm):
                    bad.append((slug, r["domain"], r.get("group"), rm))
        self.assertEqual(bad, [], f"Found sibling-model mismatches: {bad[:10]}")

    def test_zero_wholesale_trap_groups_or_models(self) -> None:
        bad = []
        for p in self.projects:
            slug = p["meta"]["modelSlug"]
            for r in p["rows"]:
                grp = str(r.get("group") or "")
                rm = str(r.get("rawModel") or "")
                if BPC.is_wholesale_trap(grp, rm):
                    bad.append((slug, r["domain"], grp, rm))
        self.assertEqual(bad, [], f"Found wholesale trap rows: {bad[:10]}")

    def test_zero_unconfigured_dollar_one_call_placeholders(self) -> None:
        bad = []
        for p in self.projects:
            m = p["meta"]
            oc = m.get("officialCallCny")
            mc = m.get("maxCallCny")
            for r in p["rows"]:
                if BPC._is_unconfigured_placeholder_price(
                    str(r.get("kind") or ""),
                    r.get("callCny") if r.get("kind") == "call" else r.get("inCny"),
                    oc,
                    mc,
                    r.get("walletRate"),
                ):
                    bad.append((m["id"], r["domain"], r.get("callCny"), oc, r.get("walletRate")))
        self.assertEqual(bad, [], f"Found unconfigured $1/extreme placeholder rows: {bad[:10]}")

    def test_uncensored_titled_projects_have_explicit_uncensored_rows(self) -> None:
        title_unc_re = re.compile(r"(?:无审查|无限制|破限|NSFW|uncensor)", re.I)
        row_unc_re = re.compile(r"(?:uncensor|nsfw|spicy|无限制|无审查|破限|破甲|宽审|成人|abliterat)", re.I)
        bad = []
        for p in self.projects:
            meta = p["meta"]
            title = str(meta.get("title") or "")
            if not title_unc_re.search(title):
                continue
            rows = p.get("rows") or []
            non_unc = [
                (r.get("domain"), r.get("rawModel"), r.get("group"))
                for r in rows
                if not row_unc_re.search(f"{r.get('rawModel') or ''} {r.get('group') or ''}")
            ]
            if rows and len(non_unc) == len(rows):
                bad.append((meta.get("id"), title, non_unc[:3]))
        self.assertEqual(bad, [], f"Projects titled uncensored but with zero uncensored rows: {bad}")

    def test_zero_nonpositive_call_prices(self) -> None:
        bad = [
            (p["meta"]["id"], r["domain"], r.get("callCny"))
            for p in self.projects
            for r in p["rows"]
            if r.get("kind") == "call" and r.get("callCny") is not None and float(r["callCny"]) <= 0
        ]
        self.assertEqual(bad, [], f"Found zero/negative callCny rows: {bad[:10]}")

    def test_kiosapi_and_tbtk_spot_checks(self) -> None:
        p63 = self.by_slug.get("gpt-6.3-astra")
        self.assertIsNotNone(p63)
        assert p63 is not None
        rows_by_dom = {r["domain"].lower(): r for r in p63["rows"]}

        if "kiosapi.com" in rows_by_dom:
            kios = rows_by_dom["kiosapi.com"]
            self.assertIsNotNone(kios["inCny"])
            self.assertGreaterEqual(float(kios["inCny"]), 0.80)
            self.assertNotEqual(str(kios.get("payMethods") or "").strip().lower(), "alipay")

        if "tbtk.asia" in rows_by_dom:
            tbtk = rows_by_dom["tbtk.asia"]
            self.assertEqual(str(tbtk.get("rawModel") or "").lower(), "gpt-6.3-astra")
            self.assertIsNotNone(tbtk["inCny"])
            self.assertGreaterEqual(float(tbtk["inCny"]), 0.90)
            self.assertNotEqual(str(tbtk.get("payMethods") or ""), "支付宝/微信(待核)")
            self.assertIn("仅限内部", str(tbtk.get("verifiedNote") or ""))

        # Also assert end-to-end reconciliation on raw snapshots even if honest repricing pushed them past top-120
        tdef63 = next(t for t in BPC.TRACK_DEFS if t["id"] == "gpt-6.3-astra")
        pl_path = ROOT / "data" / "ops" / "postlogin-l1-l2-facts.json"
        pl_doc = json.loads(pl_path.read_text(encoding="utf-8")) if pl_path.is_file() else {}
        pl_map = pl_doc.get("byDomain") or pl_doc.get("stations") or {}

        kios_gz = ROOT / "data" / "raw" / "kiosapi.com.json.gz"
        if kios_gz.is_file():
            doc = json.loads(gzip.open(kios_gz, "rt", encoding="utf-8", errors="replace").read())
            st = doc.get("status") or {}
            if isinstance(st.get("data"), dict):
                st = st["data"]
            norm = P.normalize_station("kiosapi.com", doc.get("pricing") or {}, st)
            picked = BPC._pick_clean_canonical_quote(tdef63, norm)
            self.assertIsNotNone(picked)
            assert picked is not None
            row = dict(picked)
            row.update({"domain": "kiosapi.com", "rateGrade": "L-B", "verifiedNote": ""})
            ev = self.ev_map.get("kiosapi.com") or {}
            fx_scaled, tp, orig_tp = BPC._apply_fx_conflict_scaling(row, ev, meta=norm[1], st_topup=1.0)
            self.assertTrue(fx_scaled)
            BPC._scale_row_prices_fallback(row, tp, orig_tp)
            self.assertGreaterEqual(float(row["inCny"]), 0.80)
            pay_s = BPC._format_honest_pay_methods("kiosapi.com", ev.get("payMethods") or [], pl_map, st)
            self.assertNotEqual(pay_s.strip().lower(), "alipay")

        tbtk_gz = ROOT / "data" / "raw" / "tbtk.asia.json.gz"
        if tbtk_gz.is_file():
            doc = json.loads(gzip.open(tbtk_gz, "rt", encoding="utf-8", errors="replace").read())
            st = doc.get("status") or {}
            if isinstance(st.get("data"), dict):
                st = st["data"]
            norm = P.normalize_station("tbtk.asia", doc.get("pricing") or {}, st)
            picked = BPC._pick_clean_canonical_quote(tdef63, norm)
            self.assertIsNotNone(picked)
            assert picked is not None
            self.assertEqual(str(picked["rawModel"]).lower(), "gpt-6.3-astra")
            self.assertGreaterEqual(float(picked["inCny"]), 0.90)
            ev = self.ev_map.get("tbtk.asia") or {}
            pay_s = BPC._format_honest_pay_methods("tbtk.asia", ev.get("payMethods") or [], pl_map, st)
            self.assertNotEqual(pay_s, "支付宝/微信(待核)")
            self.assertTrue(
                bool(st.get("self_use_mode_enabled") is True)
                or bool(BPC._CLOSED_NOTICE_RE.search(str(st.get("notice") or "")))
            )

    def test_text_official_prices_match_single_source_of_truth(self) -> None:
        flagships = [
            "gpt-6.3-astra",
            "deepseek-v3.2",
            "deepseek-v4.1-flash",
            "claude-opus-5-5",
            "claude-fable-5-2",
        ]
        for slug in flagships:
            self.assertIn(slug, self.by_slug, f"Missing flagship text track {slug}")
            meta = self.by_slug[slug]["meta"]
            exp_in, exp_out = BPC._resolve_canonical_official_cny(slug, self.off_reg, self.mspecs)
            self.assertIsNotNone(exp_in, f"Expected canonical official price for {slug}")
            self.assertEqual(meta["officialInputCny"], exp_in, f"officialInputCny mismatch for {slug}")
            self.assertEqual(meta["officialOutputCny"], exp_out, f"officialOutputCny mismatch for {slug}")

        # Verify ALL 27 text projects stay synced to official-prices.json / verified 1P specs
        for p in self.projects:
            meta = p["meta"]
            if meta.get("category") != "text":
                continue
            slug = meta["modelSlug"]
            exp_in, exp_out = BPC._resolve_canonical_official_cny(slug, self.off_reg, self.mspecs)
            self.assertEqual(meta["officialInputCny"], exp_in, f"officialInputCny drift on {slug}")
            self.assertEqual(meta["officialOutputCny"], exp_out, f"officialOutputCny drift on {slug}")
            if meta["officialInputCny"] is not None and meta["officialOutputCny"] is not None:
                self.assertLessEqual(meta["officialInputCny"], meta["officialOutputCny"], slug)

    def test_pr1_stop_bleed_invariants(self) -> None:
        self_rows = [
            (p["meta"]["modelSlug"], r["domain"])
            for p in self.projects
            for r in p["rows"]
            if str(r.get("domain") or "").strip().lower() == "agentied.top"
        ]
        self.assertEqual(self_rows, [], f"Self-domain agentied.top must never appear in procurement catalog: {self_rows}")

        empty_rows = [
            (p["meta"]["modelSlug"], r["domain"])
            for p in self.projects
            for r in p["rows"]
            if all(r.get(k) is None for k in ("callCny", "inCny", "outCny", "cacheCny"))
        ]
        self.assertEqual(empty_rows, [], f"All-empty-price rows found: {empty_rows[:10]}")

        zero_out = [
            (p["meta"]["modelSlug"], r["domain"], r.get("inCny"), r.get("outCny"))
            for p in self.projects
            for r in p["rows"]
            if r.get("kind") == "token" and (r.get("inCny") or 0) > 0 and r.get("outCny") is not None and float(r["outCny"]) <= 0
        ]
        self.assertEqual(zero_out, [], f"Broken zero-output token rows found: {zero_out}")

        fake_la = [
            (p["meta"]["modelSlug"], r["domain"], (self.ev_map.get(str(r["domain"]).lower()) or {}).get("rateFlag"))
            for p in self.projects
            for r in p["rows"]
            if r.get("rateGrade") == "L-A"
            and (self.ev_map.get(str(r["domain"]).lower()) or {}).get("rateFlag") != "VERIFIED"
        ]
        self.assertEqual(fake_la, [], f"Unverified L-A rows without VERIFIED flag: {fake_la[:10]}")

        ed_path = ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap" / "enterprise-delivery.json"
        if ed_path.is_file():
            ed = json.loads(ed_path.read_text(encoding="utf-8"))
            by_dom = ed.get("byDomain") or {}
            cluster_mismatch = [
                (dom, (rec.get("traffic") or {}).get("clusterSize"), (rec.get("verification") or {}).get("clusterSize"))
                for dom, rec in by_dom.items()
                if (rec.get("traffic") or {}).get("clusterSize")
                and (rec.get("verification") or {}).get("clusterSize")
                and (rec.get("traffic") or {}).get("clusterSize") != (rec.get("verification") or {}).get("clusterSize")
            ]
            self.assertEqual(cluster_mismatch, [], f"traffic vs verification clusterSize mismatches: {cluster_mismatch[:10]}")

            low_tier_ready = [
                (dom, (rec.get("verification") or {}).get("tier"))
                for dom, rec in by_dom.items()
                if (rec.get("delivery") or {}).get("verdict") == "enterprise_ready"
                and (rec.get("verification") or {}).get("tier") in ("T0", "T1")
            ]
            self.assertEqual(low_tier_ready, [], f"T0/T1 stations falsely marked enterprise_ready: {low_tier_ready[:10]}")


if __name__ == "__main__":
    unittest.main()

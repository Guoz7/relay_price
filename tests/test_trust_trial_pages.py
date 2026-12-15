import json
import re
import shutil
import subprocess
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import pricing as P  # noqa: E402
import scoring as S  # noqa: E402
import trust_trial_pages as TTP  # noqa: E402
import verify_dist as VD  # noqa: E402


class _DummySite:
    def __init__(self):
        self.now = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
        self.pages = {}

    def page(self, path, title, desc, body, **kwargs):
        self.pages[path] = {"title": title, "desc": desc, "body": body, "kwargs": kwargs}


def _mk_station(dom: str, *, sc_val: float = 70.0, verified_topup: bool = False, tp: float | None = 1.0,
                no_email: bool = False, free_model: bool = False, fails: int = 0, off: float = 25.0):
    pricing = {
        "data": [
            {
                "model_name": "claude-sonnet-5-5",
                "quota_type": 0,
                "model_ratio": 0.0 if free_model else 1.5,
                "completion_ratio": 5,
                "cache_ratio": 0.1,
                "enable_groups": ["default"],
                "supported_endpoint_types": ["anthropic", "openai"],
            },
        ],
        "group_ratio": {"default": 0.0 if free_model else 0.5},
        "usable_group": {"default": "常规"},
    }
    status = {
        "system_name": dom,
        "price": tp,
        "email_verification": not no_email,
        "checkin_enabled": no_email,
        "web_playground": True,
        "verified_topup_cny": verified_topup,
    }
    qs, meta = P.normalize_station(dom, pricing, status)
    dims = [S.Dim(k, sc_val, "ok") for k in S.DIM_ORDER]
    sc = S.station_score(dims, S.DEFAULT_STATION_WEIGHTS, attempts=20)
    st = dict(meta, display_name=dom, score=sc, fetched_at=datetime(2026, 11, 30, tzinfo=timezone.utc),
              consecutive_failures=fails, cm={"off_pct": off, "cheaper_pct": 80.0})
    return st, qs


class TrustTrialPagesTests(unittest.TestCase):
    def test_topup_provenance_distinguishes_verified_vs_declared(self):
        m_ver, _ = _mk_station("ver.test", verified_topup=True, tp=1.0)
        m_dec, _ = _mk_station("dec.test", verified_topup=False, tp=7.3)
        m_unk, _ = _mk_station("unk.test", verified_topup=False, tp=None)
        self.assertEqual(P.topup_provenance(m_ver, stage=1)[0], "实充已核实")
        self.assertEqual(P.topup_provenance(m_dec, stage=1)[0], "站内标称")
        self.assertEqual(P.topup_provenance(m_dec, stage=2)[0], "站内标称")
        self.assertEqual(P.topup_provenance(m_unk, stage=1)[0], "汇率未公开")

    def test_station_index_uses_only_confirmed_topup(self):
        import build
        for verified in (False, True):
            for reason in ("", "failed"):
                station, quotes = _mk_station("amount.test", verified_topup=verified)
                station["score"].stage = 2
                station["score"].cap_reason = reason
                index = build.build_station_index({"amount.test": station}, {"amount.test": quotes}, {}, {})
                self.assertEqual(index["rows"][0]["tpv"], int(verified))

    def test_wizard_enforces_independent_roots_and_excludes_flagged_and_offline(self):
        s_a1, q_a1 = _mk_station("api.alpha.com", sc_val=90.0, off=20.0)
        s_a2, q_a2 = _mk_station("bak.alpha.com", sc_val=88.0, off=18.0)  # same registrable root as api.alpha.com
        s_bad, q_bad = _mk_station("evil.test", sc_val=95.0, off=10.0)
        s_off, q_off = _mk_station("dead.test", sc_val=94.0, fails=5)
        s_b, q_b = _mk_station("beta.net", sc_val=75.0, no_email=True, free_model=False, off=25.0)
        stations = {"api.alpha.com": s_a1, "bak.alpha.com": s_a2, "evil.test": s_bad, "dead.test": s_off, "beta.net": s_b}
        by_station = {"api.alpha.com": q_a1, "bak.alpha.com": q_a2, "evil.test": q_bad, "dead.test": q_off, "beta.net": q_b}
        intel = {d: {"domain_age_days": 500} for d in stations}
        verif = {"evil.test": {"verdict": "fake", "source_name": "aiapipk"}}

        wiz = TTP.build_wizard_payload(stations, by_station, intel, verif, {"usd_cny_rate": 7.25})
        picks = wiz["picks"]["claude-code"]["stable"]
        doms = [p["d"] for p in picks]
        self.assertEqual(doms, ["api.alpha.com", "beta.net"])
        html = TTP.render_home_wizard(wiz)
        self.assertIn('id="wiz-app"', html)
        self.assertEqual(VD.jargon_hits(html), [])
        m = re.search(r'<script type="application/json" id="wiz-data">(.*?)</script>', html, re.S)
        self.assertIsNotNone(m)
        self.assertEqual(json.loads(m.group(1))["picks"]["claude-code"]["stable"][0]["d"], "api.alpha.com")

    def test_classify_risk_and_pages_render_without_jargon(self):
        s_old, q_old = _mk_station("good.ai", sc_val=80.0, verified_topup=True)
        s_new, q_new = _mk_station("fresh.top", sc_val=55.0, no_email=True, free_model=True)
        stations = {"good.ai": s_old, "fresh.top": s_new}
        by_station = {"good.ai": q_old, "fresh.top": q_new}
        intel = {
            "good.ai": {"domain_age_days": 400, "domain_registered_at": "2025-10-01"},
            "fresh.top": {"domain_age_days": 14, "domain_registered_at": "2026-11-16", "registrar": "TestReg"},
        }
        state = {
            "down.xyz": {"last_success_at": "2026-11-26T00:00:00Z", "consecutive_failures": 6, "last_error": "URLError"},
            "closed.cc": {"last_success_at": "2026-11-26T00:00:00Z", "consecutive_failures": 6, "last_error": "价格表为空"},
        }
        verif = {
            "good.ai": {"verdict": "authentic", "source_name": "hvoyai", "verified_at": "2026-11-29T00:00:00Z", "summary": "ok"},
            "sus.cc": {"verdict": "fake", "source_name": "aiapipk", "verified_at": "2026-11-29T00:00:00Z", "summary": "fraud"},
        }
        risk = TTP.classify_risk_stations(stations, {}, state, intel, verif)
        self.assertEqual([r["domain"] for r in risk["verified_ok"]], ["good.ai"])
        self.assertEqual([r["domain"] for r in risk["verified_warn"]], ["sus.cc"])
        self.assertEqual([r["domain"] for r in risk["outage_unreachable"]], ["down.xyz"])
        self.assertEqual([r["domain"] for r in risk["outage_closed_pricing"]], ["closed.cc"])
        self.assertEqual([r["domain"] for r in risk["young_domains"]], ["fresh.top"])

        site = _DummySite()
        TTP.build_trust_page(site, risk, stations)
        TTP.build_trial_page(site, stations, by_station, intel, verif, lambda h, rows, f, **kw: h + "".join(rows) + f)
        self.assertIn('id="trust-app"', site.pages["/trust/"]["body"])
        self.assertIn('id="trial-app"', site.pages["/trial/"]["body"])
        self.assertIn("free_model", site.pages["/trial/"]["body"])
        self.assertIn("no_email", site.pages["/trial/"]["body"])
        self.assertIn("实充已核实", site.pages["/trial/"]["body"])
        self.assertEqual(VD.jargon_hits(site.pages["/trust/"]["body"]), [])
        self.assertEqual(VD.jargon_hits(site.pages["/trial/"]["body"]), [])

    def test_app_js_syntax_is_valid(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        r = subprocess.run([node, "--check", str(ROOT / "assets" / "app.js")], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, msg=r.stderr)


if __name__ == "__main__":
    unittest.main()

"""Offline unit tests for Sprint #18-B: tools/build_enterprise_delivery_facts.py."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = ROOT / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import build_enterprise_delivery_facts as BED  # noqa: E402
import collect_postlogin_telemetry as CPT  # noqa: E402


def _make_station_row(
    domain: str,
    *,
    status: str = "active",
    uptime30d: float | None = 99.5,
    rank: int | None = 50_000,
    age_days: int | None = 400,
    score: float = 85.0,
    flags: int = 0,
) -> list:
    row = [None] * 42
    row[0] = domain
    row[1] = domain
    row[2] = "A"
    row[3] = score
    row[4] = 1
    row[5] = status
    row[6] = flags
    row[7] = ""
    row[8] = uptime30d
    row[12] = rank
    row[13] = age_days
    return row


def _write_json(path: Path, obj: object) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    return path


class TestTrafficTiering(unittest.TestCase):
    def test_tiers_and_glitched_week_tokens_guard(self) -> None:
        self.assertEqual(
            BED.classify_traffic_tier(rank=50_000, reqs24h=None, week_tokens=None, age_days=None, cluster_size=None)[0],
            "mega",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=None, reqs24h=60_000, week_tokens=None, age_days=None, cluster_size=None)[0],
            "mega",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=None, reqs24h=None, week_tokens=8_000_000_000, age_days=None, cluster_size=None)[0],
            "mega",
        )
        # Glitched > 500B weekTokens MUST NOT bump a young station to mega/large/medium
        self.assertEqual(
            BED.classify_traffic_tier(rank=None, reqs24h=None, week_tokens=15_000_000_000_000, age_days=45, cluster_size=None)[0],
            "small",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=300_000, reqs24h=None, week_tokens=None, age_days=30, cluster_size=None)[0],
            "large",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=None, reqs24h=None, week_tokens=None, age_days=400, cluster_size=3)[0],
            "large",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=2_000_000, reqs24h=None, week_tokens=None, age_days=50, cluster_size=None)[0],
            "medium",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=None, reqs24h=None, week_tokens=None, age_days=200, cluster_size=None)[0],
            "medium",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=None, reqs24h=None, week_tokens=None, age_days=90, cluster_size=2)[0],
            "small",
        )
        self.assertEqual(
            BED.classify_traffic_tier(rank=5_000_000, reqs24h=500, week_tokens=1_000_000, age_days=None, cluster_size=None)[0],
            "unknown",
        )


class TestEnterpriseDeliveryAggregator(unittest.TestCase):
    def test_missing_optional_inputs_never_crash(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            st_path = _write_json(
                tmp / "stations.json",
                {
                    "schema": 1,
                    "rows": [
                        _make_station_row("alpha.example.com", uptime30d=99.2, rank=80_000, age_days=500),
                        _make_station_row("empty.example.com", uptime30d=None, rank=None, age_days=None),
                        _make_station_row("closed.example.com", status="closed", uptime30d=99.0, rank=10_000),
                    ],
                },
            )
            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tmp / "missing-telemetry.json",
                dossier_extra_path=tmp / "missing-dossier.json",
                contacts_path=tmp / "missing-contacts.json",
                intel_dimensions_path=tmp / "missing-intel.json",
                postlogin_l1_path=tmp / "missing-l1.json",
                status_pages_path=tmp / "missing-sp.json",
                evidence_stations_path=tmp / "missing-ev.json",
                stress_results_path=tmp / "missing-stress.json",
                audit_dir_20261215=tmp / "missing-audit-15",
                audit_dir_20261214=tmp / "missing-audit-14",
                generated_at="2026-12-21T09:00:00Z",
            )
            self.assertEqual(doc["schema"], 1)
            self.assertEqual(doc["stats"]["totalStations"], 1)
            self.assertIn("alpha.example.com", doc["byDomain"])
            self.assertNotIn("empty.example.com", doc["byDomain"])
            self.assertNotIn("closed.example.com", doc["byDomain"])
            raw = BED.serialize_checked_document(doc)
            self.assertTrue(raw.startswith("{"))

    def test_full_six_dimensions_precedence_vetos_and_secret_hygiene(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            st_path = _write_json(
                tmp / "stations.json",
                {
                    "schema": 1,
                    "rows": [
                        _make_station_row("ready.example.com", uptime30d=99.6, rank=45_000, age_days=720),
                        _make_station_row("downgraded.example.com", uptime30d=99.0, rank=120_000, age_days=400),
                        _make_station_row("overbill.example.com", uptime30d=98.5, rank=200_000, age_days=300),
                        _make_station_row("errcharge.example.com", uptime30d=98.5, rank=200_000, age_days=300),
                        _make_station_row("rl429.example.com", uptime30d=99.0, rank=150_000, age_days=300),
                        _make_station_row("mildfail.example.com", uptime30d=86.0, rank=150_000, age_days=300),
                        _make_station_row("severefail.example.com", uptime30d=74.0, rank=150_000, age_days=300),
                        _make_station_row("auditpass.example.com", uptime30d=99.2, rank=80_000, age_days=500),
                        _make_station_row("errorfallback.example.com", uptime30d=99.1, rank=90_000, age_days=450),
                        _make_station_row("docs-only.example.com", uptime30d=98.0, rank=None, age_days=60),
                    ],
                },
            )

            tel_path = _write_json(
                tmp / "public-telemetry.json",
                {
                    "schema": 1,
                    "byDomain": {
                        "ready.example.com": {"perf24hReqs": 125_000, "perf24hSr": 99.4, "weekTokens": 8_500_000_000},
                        "auditpass.example.com": {"perf24hSr": 98.8},
                        "severefail.example.com": {"perf24hSr": 71.5},
                    },
                },
            )

            dossier_path = _write_json(
                tmp / "station-dossier-extra.json",
                {
                    "schema": "station_dossier_extra_v1",
                    "byDomain": {
                        "ready.example.com": {
                            "wechat": ["wx_owner_88"],
                            "qqGroups": ["1091206273"],
                            "telegram": ["https://t.me/owner_tg"],
                            "discord": "https://discord.gg/abc1234",
                            "supportUrl": "https://support.ready.example.com",
                            "shopUrl": "https://shop.ready.example.com",
                            "docsUrl": "https://docs.ready.example.com",
                        },
                        "docs-only.example.com": {
                            "docsUrl": "https://docs.only.example.com",
                            "supportUrl": "https://github.com/QuantumNous/new-api",
                        },
                    },
                },
            )

            # Inject dirty secrets into station-contacts.json to verify strict scrubbing!
            contacts_path = _write_json(
                tmp / "station-contacts.json",
                {
                    "stations": {
                        "ready.example.com": {
                            "emails": ["private-owner@gmail.com"],
                            "qq_accounts": ["887766554"],
                            "telegram": ["@ready_ops_channel"],
                            "shop_urls": [
                                "https://pay.bad.example/shop?token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1IjoxfQ.sig123",
                                "https://shop2.ready.example.com",
                            ],
                            "wechat": [
                                "https://weixin.qq.com/g/AwYAACw83cAicQqfWubbI3xMaZI_voDysGcc0ZJbi58fr2kaEjc3lqwxe_j4bdud",
                                "sk-live-secret123456",
                                "wx_backup_99",
                            ],
                        },
                        "auditpass.example.com": {
                            "qq_groups": ["123456789"],
                            "support_urls": ["https://github.com/songquanpeng/one-api"],
                        },
                    }
                },
            )

            intel_path = _write_json(
                tmp / "station-intel-dimensions.json",
                {
                    "schema": "station_intel_dimensions_v1",
                    "byDomain": {
                        "ready.example.com": {
                            "ownerCluster": {"clusterId": "C1", "size": 5, "siblings": ["a.com"]},
                            "timeOfDay": {
                                "peakRate": 98.5,
                                "peakSamples": 12,
                                "peakMedianMs": 620,
                                "offpeakRate": 100.0,
                                "offpeakSamples": 15,
                                "priceHikes90d": 0,
                            },
                            "capability": {
                                "probedAt": "2026-12-20T20:00:00Z",
                                "model": "deepseek-v4.1-flash",
                                "modelMatch": True,
                                "thinkingOk": True,
                                "billingConsistent": True,
                                "billingRatio": 1.0,
                                "context16kOk": True,
                                "toolCallOk": True,
                                "promptCacheHit": True,
                                "concurrencyOk": True,
                                "rateLimited429": False,
                                "ttftMs": 550,
                            },
                        },
                        "overbill.example.com": {
                            "timeOfDay": {"peakRate": 99.0, "peakSamples": 5, "offpeakRate": 99.0, "offpeakSamples": 5},
                            "capability": {
                                "probedAt": "2026-12-20T20:00:00Z",
                                "model": "deepseek-v4.1-flash",
                                "modelMatch": True,
                                "billingConsistent": False,
                                "billingRatio": 7.3,
                                "concurrencyOk": True,
                                "rateLimited429": False,
                            },
                        },
                        "errcharge.example.com": {
                            "capability": {
                                "probedAt": "2026-12-20T20:00:00Z",
                                "model": "gpt-6-sol",
                                "errorStillCharged": True,
                                "concurrencyOk": False,
                                "rateLimited429": False,
                            },
                        },
                        "rl429.example.com": {
                            "capability": {
                                "probedAt": "2026-12-20T20:00:00Z",
                                "model": "gpt-6-sol",
                                "concurrencyOk": False,
                                "rateLimited429": True,
                            },
                        },
                        "mildfail.example.com": {
                            "timeOfDay": {
                                "peakRate": 90.0,
                                "peakSamples": 2,  # below 3-sample gate -> ignored!
                                "offpeakRate": 100.0,
                                "offpeakSamples": 5,
                                "priceHikes90d": 2,
                            },
                            "capability": {
                                "probedAt": "2026-12-20T20:00:00Z",
                                "model": "gpt-6-sol",
                                "billingConsistent": True,
                                "billingRatio": 1.0,
                            },
                        },
                        "errorfallback.example.com": {
                            "capability": {
                                "probedAt": "2026-12-20T20:00:00Z",
                                "model": "deepseek-v4.1-flash",
                                "modelMatch": True,
                                "thinkingOk": True,
                                "concurrencyOk": True,
                                "rateLimited429": False,
                                "billingConsistent": True,
                                "billingRatio": 1.0,
                            },
                        },
                    },
                },
            )

            l1_path = _write_json(
                tmp / "postlogin-l1.json",
                {
                    "stations": {
                        "ready.example.com": {
                            "concurrency": 50,
                            "channel_monitors": [{"name": f"m{i}"} for i in range(12)],
                        },
                        "docs-only.example.com": {
                            "concurrency": 0,
                            "channel_monitors": [],
                        },
                    }
                },
            )

            sp_path = _write_json(
                tmp / "status-pages.json",
                {"stations": {"ready.example.com": {"uptime24h": 99.9}}},
            )

            # Live 18-A enterprise-stress-results.json (highest priority!)
            stress_path = _write_json(
                tmp / "enterprise-stress-results.json",
                {
                    "schema": "enterprise_delivery_stress_v1",
                    "generatedAt": "2026-12-21T09:10:00Z",
                    "byDomain": {
                        "ready.example.com": {
                            "domain": "ready.example.com",
                            "probedAt": "2026-12-21T09:10:00Z",
                            "testedModel": "gpt-6.3-astra",
                            "echoModel": "gpt-6.3-astra",
                            "antiDowngrade": {
                                "status": "pass",
                                "modelMismatch": False,
                                "rtLow": 13,
                                "rtHigh": 40,
                                "iqPassed": 2,
                                "iqTotal": 2,
                            },
                            "stress": {
                                "maxConcurrencyTested": 15,
                                "maxConcurrencyPassed": 8,
                                "rateLimit429At": 15,
                                "measuredTpm": 86400,
                                "measuredAggTps": 412.5,
                                "p50Ms": 1240,
                                "p95Ms": 2380,
                                "ttftP50Ms": 680,
                                "waves": [
                                    {"n": 3, "ok": 3, "rate429": 0},
                                    {"n": 8, "ok": 8, "rate429": 0},
                                    {"n": 15, "ok": 10, "rate429": 5},
                                ],
                            },
                            "billing": {
                                "actualBillingRatio": 1.0,
                                "billingConsistent": True,
                                "errorCharged": False,
                            },
                        },
                        # HTTP 403 error in stress probe MUST NOT veto or erase L3 capability!
                        "errorfallback.example.com": {
                            "domain": "errorfallback.example.com",
                            "probedAt": "2026-12-21T09:10:00Z",
                            "testedModel": "gpt-6.3-astra",
                            "echoModel": None,
                            "antiDowngrade": {
                                "status": "error",
                                "modelMismatch": False,
                                "rtLow": None,
                                "rtHigh": None,
                                "iqPassed": 0,
                                "iqTotal": 2,
                                "errorCode": "http_403",
                            },
                            "stress": {
                                "maxConcurrencyTested": 0,
                                "maxConcurrencyPassed": 0,
                                "rateLimit429At": None,
                                "waves": [],
                            },
                            "billing": {
                                "actualBillingRatio": None,
                                "billingConsistent": None,
                                "errorCharged": False,
                            },
                        },
                        # Model-not-found errorCharged=False MUST NOT erase confirmed L3 errorStillCharged=True!
                        "errcharge.example.com": {
                            "domain": "errcharge.example.com",
                            "probedAt": "2026-12-21T09:10:00Z",
                            "testedModel": "gpt-6.2-astra",
                            "antiDowngrade": {"status": "error", "iqPassed": 0, "iqTotal": 2, "errorCode": "model_not_found"},
                            "stress": {"maxConcurrencyTested": 0, "maxConcurrencyPassed": 0, "waves": []},
                            "billing": {"billingConsistent": None, "errorCharged": False},
                        },
                    },
                },
            )

            # Firsthand audit files (2026-12-15 + 2026-12-14)
            audit15 = tmp / "audit15"
            _write_json(
                audit15 / "zero-cost-funded-probes.json",
                {
                    "generated_at": "2026-12-15T12:50:26Z",
                    "results": [
                        {
                            "domain": "auditpass.example.com",
                            "verdict": "PASS_NON_DEGRADED",
                            "ladder": {
                                "hi": {"code": 200, "echo": "gpt-6.3-astra", "rt": 40, "ok": True},
                                "lo": {"code": 200, "echo": "gpt-6.3-astra", "rt": 13, "ok": True},
                                "iq": {"code": 200, "echo": "gpt-6.3-astra", "rt": 31, "ok": True},
                            },
                        },
                        {
                            "domain": "auditpass.example.com",
                            "verdict": "FAIL_OR_ERR:404",
                            "ladder": {"hi": {"code": 404}},
                        },
                    ],
                },
            )
            _write_json(
                audit15 / "hunt-004x-live-results.json",
                {
                    "generated_at": "2026-12-15T11:14:11Z",
                    "results": [
                        {
                            "domain": "downgraded.example.com",
                            "probe_ok": True,
                            "probe_verdict": "SUSPECTED_RT0_DEGRADED",
                            "probe_detail": {
                                "echo": "gpt-6.3-astra",
                                "rt_hi": 0,
                                "rt_lo": 13,
                                "trace_ok": True,
                                "iq_ok": False,
                                "echo_ok": True,
                            },
                        },
                        {
                            "domain": "docs-only.example.com",
                            "probe_ok": False,
                            "probe_verdict": "KEY_ERR:403",
                        },
                    ],
                },
            )

            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tel_path,
                dossier_extra_path=dossier_path,
                contacts_path=contacts_path,
                intel_dimensions_path=intel_path,
                postlogin_l1_path=l1_path,
                status_pages_path=sp_path,
                evidence_stations_path=tmp / "missing-ev.json",
                stress_results_path=stress_path,
                audit_dir_20261215=audit15,
                audit_dir_20261214=tmp / "missing-audit14",
                generated_at="2026-12-21T09:15:00Z",
            )

            # 1. Validate zero secrets via CPT.checked_json!
            raw = BED.serialize_checked_document(doc)
            self.assertNotIn("private-owner@gmail.com", raw)
            self.assertNotIn("eyJhbGci", raw)
            self.assertNotIn("sk-live-secret", raw)
            self.assertNotIn("@ready_ops_channel", raw)
            self.assertIn("https://t.me/ready_ops_channel", raw)

            by_dom = doc["byDomain"]

            # 2. ready.example.com -> 6/6 enterprise_ready, stress_probe wins over L3!
            r = by_dom["ready.example.com"]
            self.assertEqual(r["delivery"]["verdict"], "enterprise_ready")
            self.assertEqual(r["delivery"]["score"], 6)
            self.assertEqual(
                r["delivery"]["passedGates"],
                ["traffic", "antiDowngrade", "billing", "stress", "stability", "contacts"],
            )
            self.assertEqual(r["antiDowngrade"]["source"], "stress_probe")
            self.assertEqual(r["antiDowngrade"]["rtLow"], 13)
            self.assertEqual(r["antiDowngrade"]["rtHigh"], 40)
            self.assertEqual(r["stress"]["status"], "pass")  # passed 8 even though 429 at 15!
            self.assertEqual(r["stress"]["maxConcurrencyPassed"], 8)
            self.assertEqual(r["stress"]["rateLimit429At"], 15)
            self.assertEqual(r["stress"]["measuredTpm"], 86400)
            self.assertEqual(r["stress"]["l1Concurrency"], 50)
            self.assertEqual(r["stress"]["channelMonitorCount"], 12)
            self.assertEqual(r["stability"]["peakDropPct"], 1.5)
            self.assertEqual(r["stability"]["statusPage24h"], 99.9)
            self.assertEqual(r["contacts"]["wechat"], ["wx_owner_88", "wx_backup_99"])
            self.assertEqual(r["contacts"]["qq"], ["1091206273", "887766554"])
            self.assertEqual(
                r["contacts"]["telegram"],
                ["https://t.me/owner_tg", "https://t.me/ready_ops_channel"],
            )

            # 3. downgraded.example.com -> veto_rejected on rt_hi == 0
            dg = by_dom["downgraded.example.com"]
            self.assertEqual(dg["antiDowngrade"]["status"], "fail")
            self.assertEqual(dg["delivery"]["verdict"], "veto_rejected")
            self.assertIn("antiDowngrade", dg["delivery"]["failedGates"])

            # 4. overbill.example.com -> veto_rejected on billingConsistent=False
            ob = by_dom["overbill.example.com"]
            self.assertEqual(ob["billing"]["status"], "fail")
            self.assertEqual(ob["billing"]["ratio"], 7.3)
            self.assertEqual(ob["delivery"]["verdict"], "veto_rejected")
            self.assertTrue(any("7.3x" in v for v in ob["delivery"]["vetoReasons"]))

            # 5. errcharge.example.com -> preserved L3 errorStillCharged=True despite model_not_found errorCharged=False
            ec = by_dom["errcharge.example.com"]
            self.assertEqual(ec["billing"]["status"], "fail")
            self.assertTrue(ec["billing"]["errorStillCharged"])
            self.assertEqual(ec["delivery"]["verdict"], "veto_rejected")
            self.assertIn("报错仍扣费", ec["delivery"]["vetoReasons"])

            # 6. rl429.example.com -> veto_rejected on L3 rateLimited429=True
            rl = by_dom["rl429.example.com"]
            self.assertEqual(rl["stress"]["status"], "fail")
            self.assertEqual(rl["delivery"]["verdict"], "veto_rejected")

            # 7. mildfail.example.com -> uptime30d=86% is stability fail (blocks enterprise_ready) but NOT hard veto!
            mf = by_dom["mildfail.example.com"]
            self.assertEqual(mf["stability"]["status"], "fail")
            self.assertNotIn("peakRate", mf["stability"])  # peakSamples=2 < 3 gate!
            self.assertEqual(mf["stability"]["priceHikes90d"], 2)
            self.assertEqual(mf["delivery"]["verdict"], "partial_verified")
            self.assertEqual(mf["delivery"]["vetoReasons"], [])
            self.assertIn("stability", mf["delivery"]["failedGates"])

            # 8. severefail.example.com -> uptime30d=74% (<80%) IS hard veto!
            sf = by_dom["severefail.example.com"]
            self.assertEqual(sf["delivery"]["verdict"], "veto_rejected")
            self.assertTrue(len(sf["delivery"]["vetoReasons"]) >= 2)

            # 9. auditpass.example.com -> effort-ladder PASS wins over 404 row; boilerplate GitHub support skipped
            ap = by_dom["auditpass.example.com"]
            self.assertEqual(ap["antiDowngrade"]["status"], "pass")
            self.assertEqual(ap["antiDowngrade"]["source"], "gpt63_audit")
            self.assertNotIn("supportUrl", ap["contacts"])
            self.assertEqual(ap["delivery"]["verdict"], "enterprise_ready")

            # 10. errorfallback.example.com -> HTTP 403 error in stress probe falls back to L3 pass!
            ef = by_dom["errorfallback.example.com"]
            self.assertEqual(ef["antiDowngrade"]["status"], "pass")
            self.assertEqual(ef["antiDowngrade"]["source"], "l3_capability")
            self.assertEqual(ef["stress"]["status"], "pass")
            self.assertEqual(ef["delivery"]["verdict"], "enterprise_ready")

            # 11. docs-only.example.com -> docsUrl + boilerplate supportUrl does NOT pass contacts gate; KEY_ERR:403 ignored
            do = by_dom["docs-only.example.com"]
            self.assertFalse(do["contacts"]["hasContact"])
            self.assertNotIn("contacts", do["delivery"]["passedGates"])
            self.assertNotIn("antiDowngrade", do)
            self.assertEqual(do["delivery"]["verdict"], "unprobed")

            # 12. Verify stats integrity
            self.assertEqual(doc["stats"]["totalStations"], 10)
            self.assertEqual(doc["stats"]["enterpriseReady"], 3)
            self.assertEqual(doc["stats"]["antiDowngradePass"], 3)
            self.assertEqual(doc["stats"]["antiDowngradeFail"], 1)
            self.assertEqual(doc["stats"]["stressTested"], 4)  # ready, overbill, errcharge, rl429, errorfallback? Let's verify exact!

    def test_low_concurrency_429_is_veto_and_max_bytes_guard(self) -> None:
        rec = BED.build_station_record(
            station={"uptime30d": 99.5, "rank": 50_000, "ageDays": 500},
            telemetry=None,
            dossier=None,
            contacts_raw=None,
            intel=None,
            l1=None,
            status_page_24h=None,
            stress_rec={
                "stress": {
                    "explicitStatus": None,
                    "maxConcurrencyPassed": 0,
                    "maxConcurrencyTested": 3,
                    "rateLimit429At": 3,
                    "measuredTpm": None,
                    "measuredAggTps": None,
                    "p50Ms": None,
                    "p95Ms": None,
                    "ttftP50Ms": None,
                    "probedAt": "2026-12-21T09:00:00Z",
                }
            },
            audit_rec=None,
            audit_billing=None,
        )
        self.assertIsNotNone(rec)
        assert rec is not None
        self.assertEqual(rec["stress"]["status"], "fail")
        self.assertEqual(rec["delivery"]["verdict"], "veto_rejected")
        self.assertTrue(any("429" in r for r in rec["delivery"]["vetoReasons"]))

        # Verify byte ceiling enforcement
        doc = {"schema": 1, "generatedAt": "2026-12-21T09:00:00Z", "stats": {}, "byDomain": {"a.com": rec}}
        with self.assertRaises(ValueError):
            BED.serialize_checked_document(doc, max_bytes=32)

        # Verify checked_json blocks any injected secret
        dirty = {"schema": 1, "byDomain": {"a.com": {"reason": "Bearer sk-abc123456"}}}
        with self.assertRaises(ValueError):
            BED.serialize_checked_document(dirty)

    def test_wechat_prefix_preserves_wxid_and_strips_label_prefixes(self) -> None:
        ids = BED._extract_wechat_ids(
            ["wxid_realowner123", "wx: owner_two", "微信号: owner_three", "wx_four_99"],
            limit=4,
        )
        self.assertEqual(ids, ["wxid_realowner123", "owner_two", "owner_three", "wx_four_99"])

    def test_iq_verification_and_compact_audit_files(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            st_path = _write_json(
                tmp / "stations.json",
                {
                    "schema": 1,
                    "rows": [
                        _make_station_row("iqpass.example.com", uptime30d=99.0, rank=90_000, age_days=400),
                        _make_station_row("iqsuspect.example.com", uptime30d=99.0, rank=90_000, age_days=400),
                        _make_station_row("iqfail.example.com", uptime30d=99.0, rank=90_000, age_days=400),
                        _make_station_row("iqff.example.com", uptime30d=99.0, rank=90_000, age_days=400),
                        _make_station_row("sub2warn.example.com", uptime30d=99.0, rank=90_000, age_days=400),
                        _make_station_row("mktpass.example.com", uptime30d=99.0, rank=90_000, age_days=400),
                    ],
                },
            )
            audit14 = tmp / "audit14"
            _write_json(
                audit14 / "iq-verification-results.json",
                {
                    "generated_at": "2026-12-14T13:21:02Z",
                    "results": [
                        {
                            "domain": "iqpass.example.com",
                            "model": "gpt-6.3-astra",
                            "echo_model": "gpt-6.3-astra",
                            "fingerprint_status": "pass",
                            "auth_score": 89,
                            "iq_score": 100,
                            "reasoning_tokens": 25,
                            "tool_status": "pass",
                            "cache_status": "pass",
                            "iq_trace": "pass",
                            "iq_logic": "pass",
                            "iq_constraints": "pass",
                        },
                        {
                            "domain": "iqsuspect.example.com",
                            "model": "gpt-6.3-astra",
                            "echo_model": "gpt-6.3-astra",
                            "fingerprint_status": "pass",
                            "auth_score": 78,
                            "iq_score": 100,
                            "reasoning_tokens": 0,
                            "iq_trace": "pass",
                            "iq_logic": "pass",
                            "iq_constraints": "pass",
                        },
                        {
                            "domain": "iqfail.example.com",
                            "model": "gpt-6.3-astra",
                            "echo_model": "gpt-6.3-astra",
                            "fingerprint_status": "pass",
                            "auth_score": 64,
                            "iq_score": 33,
                            "reasoning_tokens": 0,
                            "iq_trace": "fail",
                            "iq_logic": "fail",
                            "iq_constraints": "pass",
                        },
                        {
                            "domain": "iqff.example.com",
                            "model": "gpt-6.3-astra",
                            "fingerprint_status": "fail",
                            "fail_fast": "HTTP 403",
                            "auth_score": 0,
                            "iq_score": None,
                        },
                    ],
                },
            )
            _write_json(
                audit14 / "sub2-loose-iq-results.json",
                [
                    {"domain": "sub2warn.example.com", "model": "gpt-6.2-astra", "status": "tested", "level": "warn", "auth": 78, "iq": 85, "rt": 0},
                    {"domain": "iqff.example.com", "model": "gpt-6.2-astra", "status": "no_session"},
                ],
            )
            _write_json(
                audit14 / "market-cheap-iq-results.json",
                [
                    {"domain": "mktpass.example.com", "model": "gpt-6-astra", "level": "warn", "auth": 89, "iq": 100, "rt": 22, "ff": None},
                ],
            )
            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tmp / "none.json",
                dossier_extra_path=tmp / "none.json",
                contacts_path=tmp / "none.json",
                intel_dimensions_path=tmp / "none.json",
                postlogin_l1_path=tmp / "none.json",
                status_pages_path=tmp / "none.json",
                evidence_stations_path=tmp / "none.json",
                stress_results_path=tmp / "none.json",
                audit_dir_20261215=tmp / "none15",
                audit_dir_20261214=audit14,
                generated_at="2026-12-21T09:15:00Z",
            )
            by_dom = doc["byDomain"]
            self.assertEqual(by_dom["iqpass.example.com"]["antiDowngrade"]["status"], "pass")
            self.assertEqual(by_dom["iqpass.example.com"]["billing"]["toolCallOk"], True)
            self.assertEqual(by_dom["iqpass.example.com"]["billing"]["promptCacheHit"], True)
            self.assertEqual(by_dom["iqsuspect.example.com"]["antiDowngrade"]["status"], "suspect")
            self.assertEqual(by_dom["iqfail.example.com"]["antiDowngrade"]["status"], "fail")
            self.assertEqual(by_dom["iqfail.example.com"]["delivery"]["verdict"], "veto_rejected")
            self.assertNotIn("antiDowngrade", by_dom["iqff.example.com"])
            self.assertEqual(by_dom["sub2warn.example.com"]["antiDowngrade"]["status"], "suspect")
            self.assertEqual(by_dom["mktpass.example.com"]["antiDowngrade"]["status"], "pass")
            BED.serialize_checked_document(doc)


def _make_evidence_tuple(
    *,
    min_topup: float | None = None,
    rate_grade: str | None = "CLAIMED",
    rate_val: float | None = 1.0,
    pay_methods: list[str] | None = None,
) -> list:
    tup = [None] * 25
    tup[0] = min_topup
    tup[5] = rate_grade
    tup[6] = rate_val
    tup[9] = pay_methods or []
    return tup


class TestVerificationFunnelAndT3Plan(unittest.TestCase):
    def test_t0_t1_t2_t3_t4_classification_headlines_and_blindspots(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            st_path = _write_json(
                tmp / "stations.json",
                {
                    "schema": 1,
                    "rows": [
                        _make_station_row("t0-mega.example.com", uptime30d=99.6, rank=40_000, age_days=600),
                        _make_station_row("t1-mega.example.com", uptime30d=99.4, rank=60_000, age_days=500),
                        _make_station_row("t1-free.example.com", uptime30d=99.2, rank=70_000, age_days=500, flags=2),
                        _make_station_row("t1-failed.example.com", uptime30d=99.0, rank=80_000, age_days=400),
                        _make_station_row("t2-ready.example.com", uptime30d=99.5, rank=50_000, age_days=700),
                        _make_station_row("t2-partial.example.com", uptime30d=94.0, rank=50_000, age_days=700),
                        _make_station_row("t3-paid.example.com", uptime30d=99.8, rank=30_000, age_days=800),
                        _make_station_row("t4-contract.example.com", uptime30d=99.9, rank=20_000, age_days=900),
                        _make_station_row("veto-mega.example.com", uptime30d=70.0, rank=45_000, age_days=500),
                    ],
                },
            )
            pl_l1_l2_path = _write_json(
                tmp / "postlogin-l1-l2-facts.json",
                {
                    "schema": 1,
                    "byDomain": {
                        "t1-mega.example.com": {"l1_state": "ok", "l2_state": "ok", "selectable_groups": [{"name": "default"}]},
                        "t1-free.example.com": {"l1_state": "ok", "l2_state": "skipped"},
                        # Explicit failure-only record MUST stay T0!
                        "t1-failed.example.com": {"l1_state": "auth_expired", "l2_state": "key_rejected"},
                        "t3-paid.example.com": {"l1_state": "ok", "l2_state": "ok"},
                    },
                },
            )
            ev_path = _write_json(
                tmp / "evidence-stations.json",
                {
                    "schema": 3,
                    "s": {
                        "t1-mega.example.com": _make_evidence_tuple(min_topup=1.0, pay_methods=["alipay", "wechat_pay"]),
                        "t2-ready.example.com": _make_evidence_tuple(min_topup=5.0, pay_methods=["alipay"]),
                    },
                },
            )
            intel_path = _write_json(
                tmp / "intel.json",
                {
                    "byDomain": {
                        "t1-mega.example.com": {"timeOfDay": {"peakRate": 99.1, "peakSamples": 10}},
                        "t2-ready.example.com": {"timeOfDay": {"peakRate": 99.5, "peakSamples": 10}},
                    }
                },
            )
            stress_path = _write_json(
                tmp / "stress.json",
                {
                    "byDomain": {
                        "t2-ready.example.com": {
                            "probedAt": "2026-12-21T09:00:00Z",
                            "testedModel": "gpt-6.3-astra",
                            "echoModel": "gpt-6.3-astra",
                            "antiDowngrade": {"status": "pass", "rtLow": 15, "rtHigh": 110, "iqPassed": 2, "iqTotal": 2},
                            "stress": {"maxConcurrencyTested": 15, "maxConcurrencyPassed": 8, "measuredTpm": 90000},
                            "billing": {"actualBillingRatio": 1.0, "billingConsistent": True, "errorCharged": False},
                        },
                        "t2-partial.example.com": {
                            "probedAt": "2026-12-21T09:00:00Z",
                            "testedModel": "gpt-6.3-astra",
                            "echoModel": "gpt-6.3-astra",
                            "antiDowngrade": {"status": "pass", "rtLow": 12, "rtHigh": 95, "iqPassed": 2, "iqTotal": 2},
                        },
                    }
                },
            )
            t3_path = _write_json(
                tmp / "t3-paid-verify-results.json",
                {
                    "schema": "t3_paid_verify_v1",
                    "byDomain": {
                        "t3-paid.example.com": {
                            "domain": "t3-paid.example.com",
                            "status": "pass",
                            "probedAt": "2026-12-21T09:20:00Z",
                            "model": "gpt-6.3-astra",
                            "group": "vip-full",
                            "topupCny": 10.0,
                            "creditedUsd": 10.0,
                            "effectiveRateCnyPerUsd": 1.0,
                            "rateMatchesClaimed": True,
                            "antiDowngradeStatus": "pass",
                            "context32kOk": True,
                            "cacheHitVerified": True,
                            "cacheBillingDiscountOk": True,
                            "maxConcurrencyPassed": 30,
                            "sustainedTpm": 240000,
                            "sustainedAggTps": 950.5,
                            "spendUsd": 0.18,
                        },
                        "t4-contract.example.com": {
                            "domain": "t4-contract.example.com",
                            "status": "pass",
                            "probedAt": "2026-12-21T09:25:00Z",
                            "model": "gpt-6.3-astra",
                            "group": "enterprise",
                            "topupCny": 50.0,
                            "creditedUsd": 50.0,
                            "effectiveRateCnyPerUsd": 1.0,
                            "rateMatchesClaimed": True,
                            "antiDowngradeStatus": "pass",
                            "context32kOk": True,
                            "cacheHitVerified": True,
                            "cacheBillingDiscountOk": True,
                            "maxConcurrencyPassed": 30,
                            "sustainedTpm": 320000,
                            "sustainedAggTps": 1200.0,
                            "spendUsd": 0.25,
                            "enterpriseContractOk": True,
                        },
                    },
                },
            )

            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tmp / "none.json",
                dossier_extra_path=tmp / "none.json",
                contacts_path=tmp / "none.json",
                intel_dimensions_path=intel_path,
                postlogin_l1_path=tmp / "none.json",
                postlogin_l1_l2_path=pl_l1_l2_path,
                owner_clusters_path=tmp / "none.json",
                status_pages_path=tmp / "none.json",
                evidence_stations_path=ev_path,
                stress_results_path=stress_path,
                t3_paid_verify_path=t3_path,
                audit_dir_20261215=tmp / "none15",
                audit_dir_20261214=tmp / "none14",
                generated_at="2026-12-21T09:30:00Z",
            )
            by_dom = doc["byDomain"]

            # T0 mega
            v_t0 = by_dom["t0-mega.example.com"]["verification"]
            self.assertEqual(v_t0["tier"], "T0")
            self.assertEqual(v_t0["tierLevel"], 0)
            self.assertEqual(v_t0["tierLabel"], "公开情报")
            self.assertEqual(v_t0["nextCostCny"], 10.0)
            self.assertEqual(v_t0["nextCostSource"], "estimated_default")
            self.assertIn("超大盘站", v_t0["headline"])
            self.assertIn("¥10", v_t0["headline"])
            self.assertFalse(v_t0["layers"]["t1"]["done"])

            # Failed-only postlogin stays T0
            self.assertEqual(by_dom["t1-failed.example.com"]["verification"]["tier"], "T0")

            # T1 mega with verified ¥1 topup
            v_t1 = by_dom["t1-mega.example.com"]["verification"]
            self.assertEqual(v_t1["tier"], "T1")
            self.assertEqual(v_t1["tierLevel"], 1)
            self.assertEqual(v_t1["tierLabel"], "后台核验")
            self.assertTrue(v_t1["layers"]["t1"]["done"])
            self.assertEqual(v_t1["nextCostCny"], 1.0)
            self.assertEqual(v_t1["nextCostSource"], "verified_min_topup")
            self.assertIn("¥1", v_t1["headline"])
            self.assertIn("晚高峰99.1%", v_t1["headline"])

            # T1 mega with free signup credit -> zero_free_credit
            v_free = by_dom["t1-free.example.com"]["verification"]
            self.assertEqual(v_free["tier"], "T1")
            self.assertEqual(v_free["nextCostCny"], 0.0)
            self.assertEqual(v_free["nextCostSource"], "zero_free_credit")
            self.assertEqual(v_free["nextAction"], "可零成本 T2 实压")
            self.assertNotIn("因无免费额度", v_free["headline"])

            # T2 ready & T2 partial
            v_t2r = by_dom["t2-ready.example.com"]["verification"]
            self.assertEqual(v_t2r["tier"], "T2")
            self.assertEqual(v_t2r["tierLevel"], 2)
            self.assertIn("8并发实压", v_t2r["headline"])
            self.assertEqual(v_t2r["nextCostCny"], 5.0)
            self.assertTrue(len(v_t2r["blindspots"]) >= 1)

            v_t2p = by_dom["t2-partial.example.com"]["verification"]
            self.assertEqual(v_t2p["tier"], "T2")
            self.assertIn("部分基础指标待补核", v_t2p["headline"])

            # T3 paidVerify upgrades all 3 active probe gates -> enterprise_ready + empty blindspots!
            r_t3 = by_dom["t3-paid.example.com"]
            self.assertIn("paidVerify", r_t3)
            self.assertEqual(r_t3["antiDowngrade"]["status"], "pass")
            self.assertEqual(r_t3["antiDowngrade"]["source"], "t3_paid_verify")
            self.assertEqual(r_t3["billing"]["status"], "pass")
            self.assertTrue(r_t3["billing"]["context16kOk"])
            self.assertTrue(r_t3["billing"]["promptCacheHit"])
            self.assertEqual(r_t3["stress"]["status"], "pass")
            self.assertEqual(r_t3["stress"]["maxConcurrencyPassed"], 30)
            self.assertEqual(r_t3["stress"]["measuredTpm"], 240000)
            self.assertEqual(r_t3["delivery"]["verdict"], "enterprise_ready")
            v_t3 = r_t3["verification"]
            self.assertEqual(v_t3["tier"], "T3")
            self.assertEqual(v_t3["tierLevel"], 3)
            self.assertEqual(v_t3["tierLabel"], "付费深测")
            self.assertEqual(v_t3["blindspots"], [])
            self.assertEqual(v_t3["nextAction"], "可进入企业试接")
            self.assertEqual(v_t3["nextCostSource"], "done")
            self.assertIn("已完成付费深测", v_t3["headline"])

            # T4 enterprise contract
            v_t4 = by_dom["t4-contract.example.com"]["verification"]
            self.assertEqual(v_t4["tier"], "T4")
            self.assertEqual(v_t4["tierLevel"], 4)
            self.assertEqual(v_t4["tierLabel"], "企业试接达标")
            self.assertEqual(v_t4["blindspots"], [])

            # Vetoed mega station leads with fatal flaw & zero cost
            v_veto = by_dom["veto-mega.example.com"]["verification"]
            self.assertTrue(v_veto["headline"].startswith("建议避开 · "))
            self.assertEqual(v_veto["nextAction"], "无需花钱（已否决）")
            self.assertEqual(v_veto["nextCostCny"], 0.0)
            self.assertEqual(v_veto["nextCostSource"], "zero_veto")

            # Verify no banned jargon in layer summaries
            for rec in by_dom.values():
                layers = rec["verification"].get("layers") or {}
                for lobj in layers.values():
                    s = str(lobj.get("summary") or "")
                    for jargon in ("schema", "L1", "L2", "JSON"):
                        self.assertNotIn(jargon, s)

            # Verify tierFunnel sums cleanly
            tf = doc["tierFunnel"]
            self.assertEqual(tf["T0"] + tf["T1"] + tf["T2"] + tf["T3"] + tf["T4"], len(by_dom))
            self.assertEqual(tf["T3"], 1)
            self.assertEqual(tf["T4"], 1)
            self.assertEqual(tf["T2"], 2)
            self.assertEqual(tf["T1"], 2)
            self.assertEqual(tf["vetoSkipped"], 1)
            BED.serialize_checked_document(doc)

    def test_owner_cluster_dedup_and_marginal_cost_t3_budget_packs(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            rows = [
                # Cluster CL-BIG (size 5): primary has rank 20k, mirrors have worse rank
                _make_station_row("cl-primary.example.com", uptime30d=99.8, rank=20_000, age_days=700, score=92.0),
                _make_station_row("cl-mirror1.example.com", uptime30d=99.8, rank=80_000, age_days=700, score=80.0),
                _make_station_row("cl-mirror2.example.com", uptime30d=99.8, rank=200_000, age_days=700, score=70.0),
                # Cheap ¥1 mega singleton -> should beat expensive ¥50 mega singleton in ROI!
                _make_station_row("cheap-1rmb.example.com", uptime30d=99.5, rank=30_000, age_days=600, score=90.0),
                _make_station_row("pricey-50rmb.example.com", uptime30d=99.5, rank=30_000, age_days=600, score=90.0),
                # Over ¥100 minTopup -> MUST be excluded from t3UpgradePlan!
                _make_station_row("whale-200rmb.example.com", uptime30d=99.9, rank=10_000, age_days=800, score=95.0),
                # Vetoed mega -> MUST be excluded from t3UpgradePlan!
                _make_station_row("vetoed-1rmb.example.com", uptime30d=65.0, rank=15_000, age_days=500, score=50.0),
                # Already T3 -> MUST be excluded from t3UpgradePlan!
                _make_station_row("done-t3.example.com", uptime30d=99.9, rank=12_000, age_days=700, score=95.0),
            ]
            # Add 45 medium stations with ¥10 default cost to verify topQueue cap=40 & greedy pack budgets
            for i in range(45):
                rows.append(
                    _make_station_row(
                        f"med-{i:02d}.example.com",
                        uptime30d=98.5,
                        rank=600_000 + i * 1000,
                        age_days=300,
                        score=75.0,
                    )
                )
            st_path = _write_json(tmp / "stations.json", {"schema": 1, "rows": rows})

            clusters_path = _write_json(
                tmp / "owner-clusters-v2.json",
                {
                    "clusters": [
                        {
                            "id": "CL-BIG",
                            "size": 5,
                            "domains": [
                                "cl-primary.example.com",
                                "cl-mirror1.example.com",
                                "cl-mirror2.example.com",
                                "cl-offline1.example.com",
                                "cl-offline2.example.com",
                            ],
                        }
                    ]
                },
            )
            ev_path = _write_json(
                tmp / "evidence-stations.json",
                {
                    "schema": 3,
                    "s": {
                        "cl-primary.example.com": _make_evidence_tuple(min_topup=1.0, pay_methods=["alipay", "wechat_pay"]),
                        "cl-mirror1.example.com": _make_evidence_tuple(min_topup=1.0, pay_methods=["alipay"]),
                        "cheap-1rmb.example.com": _make_evidence_tuple(min_topup=1.0, pay_methods=["alipay", "wechat_pay"]),
                        "pricey-50rmb.example.com": _make_evidence_tuple(min_topup=50.0, pay_methods=["alipay", "wechat_pay"]),
                        "whale-200rmb.example.com": _make_evidence_tuple(min_topup=200.0, pay_methods=["alipay"]),
                        "vetoed-1rmb.example.com": _make_evidence_tuple(min_topup=1.0, pay_methods=["alipay"]),
                    },
                },
            )
            t3_path = _write_json(
                tmp / "t3.json",
                {
                    "byDomain": {
                        "done-t3.example.com": {
                            "domain": "done-t3.example.com",
                            "status": "pass",
                            "antiDowngradeStatus": "pass",
                            "context32kOk": True,
                            "maxConcurrencyPassed": 20,
                        }
                    }
                },
            )

            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tmp / "none.json",
                dossier_extra_path=tmp / "none.json",
                contacts_path=tmp / "none.json",
                intel_dimensions_path=tmp / "none.json",
                postlogin_l1_path=tmp / "none.json",
                postlogin_l1_l2_path=tmp / "none.json",
                owner_clusters_path=clusters_path,
                status_pages_path=tmp / "none.json",
                evidence_stations_path=ev_path,
                stress_results_path=tmp / "none.json",
                t3_paid_verify_path=t3_path,
                audit_dir_20261215=tmp / "none15",
                audit_dir_20261214=tmp / "none14",
                generated_at="2026-12-21T09:30:00Z",
            )
            by_dom = doc["byDomain"]

            # Cluster primary & mirror dedup checks
            vp = by_dom["cl-primary.example.com"]["verification"]
            vm1 = by_dom["cl-mirror1.example.com"]["verification"]
            vm2 = by_dom["cl-mirror2.example.com"]["verification"]
            self.assertEqual(vp["clusterId"], "CL-BIG")
            self.assertEqual(vp["clusterSize"], 5)
            self.assertTrue(vp["isClusterPrimary"])
            self.assertFalse(vm1["isClusterPrimary"])
            self.assertFalse(vm2["isClusterPrimary"])
            self.assertEqual(vm1["nextCostCny"], 0.0)
            self.assertEqual(vm1["nextCostSource"], "zero_mirror")
            self.assertEqual(vm1["nextAction"], "同源镜像，随主站复用结论")

            # Funnel mirror & cluster counts
            self.assertEqual(doc["tierFunnel"]["dedupClusters"], 1)
            self.assertEqual(doc["tierFunnel"]["mirrorDomainsSaved"], 2)

            # T3 Upgrade Plan checks
            plan = doc["t3UpgradePlan"]
            self.assertEqual(len(plan["topQueue"]), 40)
            q_doms = [q["domain"] for q in plan["topQueue"]]
            # Mirrors, >¥100 whale, vetoed, and already-T3 MUST NEVER enter the queue
            for forbidden in (
                "cl-mirror1.example.com",
                "cl-mirror2.example.com",
                "whale-200rmb.example.com",
                "vetoed-1rmb.example.com",
                "done-t3.example.com",
            ):
                self.assertNotIn(forbidden, q_doms)

            # Cluster primary (¥1 + 5x cluster multiplier) ranks #1, and ¥1 cheap beats ¥50 pricey!
            self.assertEqual(plan["topQueue"][0]["domain"], "cl-primary.example.com")
            self.assertEqual(plan["topQueue"][0]["clusterSize"], 5)
            idx_cheap = q_doms.index("cheap-1rmb.example.com")
            idx_pricey = q_doms.index("pricey-50rmb.example.com")
            self.assertLess(idx_cheap, idx_pricey)

            # Greedy budget packs: pack_50, pack_200, pack_500 strictly <= budgetCny & count all cluster siblings
            packs = {p["id"]: p for p in plan["budgetPacks"]}
            self.assertEqual(set(packs.keys()), {"pack_50", "pack_200", "pack_500"})
            for pid, cap in (("pack_50", 50), ("pack_200", 200), ("pack_500", 500)):
                pk = packs[pid]
                self.assertEqual(pk["budgetCny"], cap)
                self.assertLessEqual(pk["estimatedSpendCny"], cap)
                self.assertGreater(pk["stationCount"], 0)
                self.assertIn("cl-primary.example.com", pk["domains"])
                self.assertNotIn("cl-mirror1.example.com", pk["domains"])
                # Because cl-primary covers 5 domains, clusterDomainsCovered >= stationCount + 4!
                self.assertGreaterEqual(pk["clusterDomainsCovered"], pk["stationCount"] + 4)

            # pack_50 spent ¥1 (cl-primary) + ¥1 (cheap-1rmb) + 4*¥10 (4 mediums) = ¥42 <= ¥50 (cannot fit ¥50 pricey!)
            self.assertNotIn("pricey-50rmb.example.com", packs["pack_50"]["domains"])
            self.assertIn("pricey-50rmb.example.com", packs["pack_200"]["domains"])
            BED.serialize_checked_document(doc)

    def test_paid_verify_fail_rate_mismatch_triggers_veto(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            st_path = _write_json(
                tmp / "stations.json",
                {"schema": 1, "rows": [_make_station_row("fee-trap.example.com", uptime30d=99.5, rank=40_000)]},
            )
            t3_path = _write_json(
                tmp / "t3.json",
                {
                    "byDomain": {
                        "fee-trap.example.com": {
                            "domain": "fee-trap.example.com",
                            "status": "fail",
                            "topupCny": 12.0,
                            "creditedUsd": 10.0,
                            "effectiveRateCnyPerUsd": 1.2,
                            "rateMatchesClaimed": False,
                            "antiDowngradeStatus": "pass",
                            "context32kOk": True,
                            "maxConcurrencyPassed": 10,
                        }
                    }
                },
            )
            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tmp / "none.json",
                dossier_extra_path=tmp / "none.json",
                contacts_path=tmp / "none.json",
                intel_dimensions_path=tmp / "none.json",
                postlogin_l1_path=tmp / "none.json",
                postlogin_l1_l2_path=tmp / "none.json",
                owner_clusters_path=tmp / "none.json",
                status_pages_path=tmp / "none.json",
                evidence_stations_path=tmp / "none.json",
                stress_results_path=tmp / "none.json",
                t3_paid_verify_path=t3_path,
                audit_dir_20261215=tmp / "none15",
                audit_dir_20261214=tmp / "none14",
                generated_at="2026-12-21T09:30:00Z",
            )
            r = doc["byDomain"]["fee-trap.example.com"]
            self.assertEqual(r["billing"]["status"], "fail")
            self.assertEqual(r["delivery"]["verdict"], "veto_rejected")
            self.assertTrue(any("汇率" in x for x in r["delivery"]["vetoReasons"]))
            self.assertEqual(r["verification"]["tier"], "T3")
            self.assertTrue(r["verification"]["headline"].startswith("建议避开 · "))
            BED.serialize_checked_document(doc)

    def test_overbill_ratio_vetoes_stale_billing_consistent_true(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            st_path = _write_json(
                tmp / "stations.json",
                {
                    "rows": [
                        [
                            "hidden-5x.example.com",
                            "Hidden5x",
                            "B",
                            70.0,
                            1,
                            "active",
                            0,
                            None,
                            99.0,
                            400,
                            800,
                            "ssssssssssss",
                            100000,
                            300,
                        ]
                    ]
                },
            )
            intel_path = _write_json(
                tmp / "intel.json",
                {
                    "byDomain": {
                        "hidden-5x.example.com": {
                            "capability": {
                                "probedAt": "2026-12-21T09:40:00Z",
                                "model": "deepseek-v4.1-flash",
                                "modelMatch": True,
                                "thinkingOk": True,
                                "billingConsistent": True,
                                "billingRatio": 5.94,
                                "errorStillCharged": False,
                            }
                        }
                    }
                },
            )
            doc = BED.build_enterprise_delivery_document(
                stations_path=st_path,
                public_telemetry_path=tmp / "none.json",
                dossier_extra_path=tmp / "none.json",
                contacts_path=tmp / "none.json",
                intel_dimensions_path=intel_path,
                postlogin_l1_path=tmp / "none.json",
                postlogin_l1_l2_path=tmp / "none.json",
                owner_clusters_path=tmp / "none.json",
                status_pages_path=tmp / "none.json",
                evidence_stations_path=tmp / "none.json",
                stress_results_path=tmp / "none.json",
                audit_dir_20261215=tmp / "none15",
                audit_dir_20261214=tmp / "none14",
                generated_at="2026-12-22T08:00:00Z",
            )
            r = doc["byDomain"]["hidden-5x.example.com"]
            self.assertEqual(r["billing"]["status"], "fail")
            self.assertEqual(r["delivery"]["verdict"], "veto_rejected")
            self.assertIn("billing", r["delivery"]["failedGates"])


if __name__ == "__main__":
    unittest.main()

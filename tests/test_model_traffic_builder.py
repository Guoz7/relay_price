"""Offline unit tests for tools/build_model_traffic.py (no network, no real credentials)."""
from __future__ import annotations

import contextlib
from datetime import datetime, timezone
import gzip
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build_model_traffic as B  # noqa: E402
import collect_postlogin_telemetry as CPT  # noqa: E402
import pricing as P  # noqa: E402

NOW = datetime(2026, 12, 20, 12, 0, 0, tzinfo=timezone.utc)


class ModelTrafficBuilderTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)

    # -- helpers ---------------------------------------------------------

    def write(self, rel: str, obj) -> Path:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
        return path

    def write_gz(self, rel: str, obj) -> Path:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(path, "wb") as fh:
            fh.write(json.dumps(obj, ensure_ascii=False).encode("utf-8"))
        return path

    def build(self, **kwargs):
        kwargs.setdefault("skip_raw_scan", True)
        kwargs.setdefault("now", NOW)
        return B.build_document(self.root, **kwargs)

    # -- tests -----------------------------------------------------------

    def test_mirror_dedup_does_not_double_count_week_tokens(self):
        perf = {
            "gpt-6.1-sol": {"model": "gpt-6.1-sol", "sr": 100.0, "latMs": 1000, "reqs": 10},
            "deepseek-v4.1-flash": {"model": "deepseek-v4.1-flash", "sr": 90.0, "latMs": 2000, "reqs": 5},
        }
        self.write(
            "data/ops/public-telemetry-facts.json",
            {
                "schema": 1,
                "generatedAt": "2026-12-20T00:00:00Z",
                "count": 4,
                "byDomain": {
                    # a.test / b.test are exact same-pool mirrors (same weekTokens + distribution).
                    "a.test": {
                        "weekTokens": 1000,
                        "weekByModel": {"gpt-6.1-sol": 600, "deepseek-v4.1-flash": 400},
                        "perfByModel": perf,
                    },
                    "b.test": {
                        "weekTokens": 1000,
                        "weekByModel": {"gpt-6.1-sol": 600, "deepseek-v4.1-flash": 400},
                        "perfByModel": perf,
                    },
                    # c.test has a different distribution: must be counted as its own site.
                    "c.test": {
                        "weekTokens": 500,
                        "weekByModel": {"gpt-6.1-sol": 500},
                        "perfByModel": {
                            "gpt-6.1-sol": {"sr": 80.0, "latMs": 3000, "reqs": 5}
                        },
                    },
                    "d.test": {
                        "weekTokens": 300,
                        "weekByModel": {"deepseek-v4.1-flash": 300},
                    },
                },
            },
        )
        doc = self.build()
        by = doc["bySlug"]

        gpt = by["gpt-6.1-sol"]
        self.assertEqual(gpt["relayWeekTokens"], 1100)  # 600 once + 500
        self.assertEqual(gpt["relayWeekSites"], 2)
        self.assertEqual(gpt["dedupSites"], 1)
        # b.test mirror is skipped from 24h too.
        self.assertEqual(gpt["relay24hSites"], 2)
        self.assertEqual(gpt["relay24hReqs"], 15)
        self.assertEqual(gpt["relay24hSr"], 93.33)
        self.assertEqual(gpt["relay24hLatMs"], 2000)

        ds = by["deepseek-v4.1-flash"]
        self.assertEqual(ds["relayWeekTokens"], 700)  # 400 once + 300
        self.assertEqual(ds["relayWeekSites"], 2)
        self.assertEqual(ds["dedupSites"], 1)
        self.assertEqual(ds["relay24hSites"], 1)
        self.assertEqual(ds["relay24hReqs"], 5)
        self.assertEqual(ds["relay24hSr"], 90)
        self.assertEqual(ds["relay24hLatMs"], 2000)
        self.assertEqual(doc["stats"]["withRelayWeek"], 2)

    def test_relay_24h_weighting_and_ignores_station_level_metrics(self):
        self.write(
            "data/ops/public-telemetry-facts.json",
            {
                "byDomain": {
                    "x.test": {
                        "perfByModel": {
                            "alpha-model": {"model": "alpha-model", "sr": 100.0, "latMs": 100}
                        }
                    },
                    "y.test": {
                        "perfByModel": {
                            "alpha-model": {"sr": 80.0, "latMs": 300, "reqs": 2}
                        }
                    },
                    # Invalid entry is dropped entirely.
                    "w.test": {
                        "perfByModel": {
                            "alpha-model": {"sr": 150.0, "latMs": 0, "reqs": 0}
                        }
                    },
                    # Station-level 24h metrics have no model attribution and must not leak.
                    "z.test": {"perf24hSr": 50.0, "perf24hReqs": 999},
                }
            },
        )
        doc = self.build()
        self.assertEqual(list(doc["bySlug"]), ["alpha-model"])
        row = doc["bySlug"]["alpha-model"]
        self.assertEqual(row["relay24hSites"], 2)
        self.assertEqual(row["relay24hReqs"], 2)
        self.assertEqual(row["relay24hSr"], 86.67)  # (100*1 + 80*2) / 3
        self.assertEqual(row["relay24hLatMs"], 200)
        # relay layer falls back to relay24hReqs when no week tokens are reported
        # (sole model in that layer => neutral mid-rank 50.0).
        self.assertEqual(row["heatScore"], 50.0)

    def test_missing_layers_are_not_filled_with_zero(self):
        self.write(
            "data/model-benchmarks.json",
            {
                "updated_at": "2026-12-09T19:10:54Z",
                "models": {
                    "alpha-or": {
                        "openrouter": {
                            "weekly_tokens_b": 2.0,
                            "weekly_requests": 100,
                            "weekly_change_pct": 5.5,
                            "spend_share_min_pct": 1.2,
                            "token_share_min_pct": 0.5,
                            "p50_requests": 1000,
                        }
                    },
                    "beta-both": {"openrouter": {"weekly_tokens_b": 4.0, "p50_requests": 500}},
                    "gamma-relay": {"openrouter": {}},
                },
            },
        )
        self.write(
            "data/ops/public-telemetry-facts.json",
            {
                "byDomain": {
                    "s1": {"weekTokens": 400, "weekByModel": {"gamma-relay": 100, "beta-both": 300}}
                }
            },
        )
        self.write(
            "data/ops/postlogin-l1-l2-facts.json",
            {
                "stations": {
                    "k1": {
                        "l2_state": "ok",
                        "l2_models": {"flagships": ["delta-key"], "sample": []},
                    }
                }
            },
        )
        self.write(
            "data/verifications/latest.json",
            {
                "reduced_at": "2026-12-20T00:00:00+00:00",
                "stations": {
                    "v1": {
                        "models": {
                            "epsilon-verif": {
                                "history": [
                                    ["authentic", "2026-12-19", "src", 1000, 80.0],
                                    ["fake", "2026-01-01", "src", 500, 10.0],  # stale
                                ]
                            }
                        }
                    },
                    "v2": {
                        "models": {
                            "epsilon-verif": {
                                "history": [["verified_live", "2026-12-18", "src", 3000, 60.0]]
                            }
                        }
                    },
                    "v3": {
                        "models": {
                            "epsilon-verif": {
                                "history": [["fake", "2026-12-15", "src", None, 0.0]]
                            }
                        }
                    },
                },
            },
        )
        self.write(
            "data/closed-catalog.json",
            {"stations": {"c1": {"models": ["zeta-catalog"]}}},
        )

        doc = self.build()
        by = doc["bySlug"]

        alpha = by["alpha-or"]
        self.assertEqual(alpha["orWeeklyTokens"], 2_000_000_000)
        self.assertEqual(alpha["orWeeklyReqs"], 100)
        self.assertEqual(alpha["orWeeklyChangePct"], 5.5)
        self.assertEqual(alpha["orSpendSharePct"], 1.2)
        self.assertEqual(alpha["orTokenSharePct"], 0.5)
        self.assertEqual(alpha["orProdReqs"], 1000)
        self.assertNotIn("relayWeekTokens", alpha)
        self.assertNotIn("keyVerifiedStations", alpha)
        # Only OR layer is available: percentile 25 of two OR models, not penalized by 0s.
        self.assertEqual(alpha["heatScore"], 25.0)

        beta = by["beta-both"]
        self.assertNotIn("keyVerifiedStations", beta)
        # (0.40*75 + 0.35*75) / 0.75 = 75.0 (renormalized; filling 0 would yield ~56).
        self.assertEqual(beta["heatScore"], 75.0)

        self.assertEqual(by["gamma-relay"]["heatScore"], 25.0)
        self.assertEqual(by["delta-key"]["heatScore"], 50.0)

        verif = by["epsilon-verif"]
        self.assertEqual(verif["verifStations"], 3)
        self.assertEqual(verif["verifPassRate"], 66.67)
        self.assertEqual(verif["verifMedianTtftMs"], 2000)  # stale 500 / None excluded
        self.assertEqual(verif["verifMedianTps"], 70)  # 0.0 excluded, 80/60 median
        self.assertNotIn("heatScore", verif)  # verif is not a heat layer
        self.assertNotIn("orWeeklyTokens", verif)

        self.assertEqual(by["zeta-catalog"], {"loginCatalogStations": 1})
        self.assertEqual(
            doc["stats"],
            {
                "totalModels": 6,
                "withOr": 2,
                "withRelayWeek": 2,
                "withRelay24h": 0,
                "withKeyVerified": 1,
                "withVerif": 1,
            },
        )
        for row in by.values():
            for value in row.values():
                self.assertIsNotNone(value)

    def test_canonical_slug_aggregates_all_sources(self):
        self.assertEqual(P.canonical_model("openai/GPT-6.1-Sol"), "gpt-6.1-sol")
        self.assertEqual(P.canonical_model("[promo] GPT-6.1-Sol"), "gpt-6.1-sol")

        self.write(
            "data/model-benchmarks.json",
            {
                "models": {
                    "[promo] GPT-6.1-Sol": {
                        "openrouter": {"weekly_tokens_b": 1.0, "p50_requests": 10}
                    },
                    "GPT-6.1-Sol": {"openrouter": {"spend_share_min_pct": 2.5}},
                }
            },
        )
        self.write(
            "data/ops/public-telemetry-facts.json",
            {
                "byDomain": {
                    "s1": {
                        "weekTokens": 100,
                        "weekByModel": {"gpt-6.1-sol": 40, "openai/GPT-6.1-Sol": 60},
                    },
                    "s2": {
                        "weekTokens": 50,
                        "weekByModel": {"[X] GPT-6.1-Sol": 50},
                    },
                }
            },
        )
        self.write(
            "data/ops/postlogin-l1-l2-facts.json",
            {
                "stations": {
                    "p1": {
                        "l2_state": "ok",
                        "l2_models": {
                            "flagships": ["openai/GPT-6.1-Sol"],
                            "sample": ["[X] GPT-6.1-Sol"],
                        },
                    },
                    "p2": {
                        "l2_state": "key_rejected",
                        "l2_models": {"flagships": ["gpt-6.1-sol"], "sample": []},
                    },
                    "p3": {
                        "l2_state": "ok",
                        "l2_models": {"flagships": [], "sample": ["gpt-6.1-sol"]},
                    },
                }
            },
        )
        self.write(
            "data/verifications/latest.json",
            {
                "reduced_at": "2026-12-20T00:00:00+00:00",
                "stations": {
                    "v1": {
                        "models": {
                            "openai/GPT-6.1-Sol": {
                                "history": [["authentic", "2026-12-19", "src", 500, 50.0]]
                            }
                        }
                    },
                    "v2": {
                        "models": {
                            "GPT-6.1-Sol": {
                                "history": [["fake", "2026-12-19", "src", 1500, 20.0]]
                            }
                        }
                    },
                },
            },
        )
        self.write(
            "data/closed-catalog.json",
            {
                "stations": {
                    "c1": {"models": ["GPT-6.1-SOL"]},
                    "c2": {"models": ["openai/gpt-6.1-sol"]},
                    "c3": {"models": ["gpt-6.1-sol"]},
                }
            },
        )

        doc = self.build()
        self.assertEqual(list(doc["bySlug"]), ["gpt-6.1-sol"])
        row = doc["bySlug"]["gpt-6.1-sol"]
        self.assertEqual(row["orWeeklyTokens"], 1_000_000_000)
        self.assertEqual(row["orProdReqs"], 10)
        self.assertEqual(row["orSpendSharePct"], 2.5)
        self.assertEqual(row["relayWeekTokens"], 150)
        self.assertEqual(row["relayWeekSites"], 2)
        self.assertEqual(row["keyVerifiedStations"], 2)  # p1 (union once) + p3
        self.assertEqual(row["loginCatalogStations"], 3)
        self.assertEqual(row["verifStations"], 2)
        self.assertEqual(row["verifPassRate"], 50.0)
        self.assertEqual(row["verifMedianTtftMs"], 1000)
        self.assertEqual(row["verifMedianTps"], 35.0)
        self.assertIsNotNone(row["heatScore"])

    def test_zero_secret_validation_and_compact_output(self):
        unsafe = [
            "claude-x@cc-max",
            "sk-test-model",
            "gpt-image-wiro-bytedance--seedream-5-5-uncensored-advanced",
            "banana-2-token",
            "x" * 50,
        ]
        self.write(
            "data/closed-catalog.json",
            {"stations": {"c1": {"models": ["safe-model", *unsafe]}}},
        )
        self.write(
            "data/ops/postlogin-l1-l2-facts.json",
            {
                "stations": {
                    "p1": {
                        "l2_state": "ok",
                        "l2_models": {"flagships": ["claude-x@cc-max", "safe-model"], "sample": []},
                    }
                }
            },
        )

        doc = self.build()
        self.assertEqual(list(doc["bySlug"]), ["safe-model"])
        self.assertEqual(doc["stats"]["totalModels"], 1)

        raw = CPT.checked_json(doc)
        self.assertNotIn("null", raw)
        self.assertNotIn('": ', raw)

        facts = self.root / "out" / "facts.json"
        snap = self.root / "out" / "snap" / "model-traffic.json"
        size = B.write_outputs(doc, facts, snap)
        self.assertLess(size, B.MAX_OUTPUT_BYTES)
        self.assertEqual(facts.read_bytes(), snap.read_bytes())
        self.assertEqual(json.loads(facts.read_text(encoding="utf-8")), doc)

        unsafe_doc = {
            "schema": "model_traffic_v1",
            "generatedAt": "2026-12-20T00:00:00Z",
            "stats": {},
            "bySlug": {"bad@slug": {"keyVerifiedStations": 1}},
        }
        with self.assertRaises(ValueError):
            B.write_outputs(unsafe_doc, self.root / "bad1.json", self.root / "bad2.json")
        self.assertFalse((self.root / "bad1.json").exists())
        self.assertFalse((self.root / "bad2.json").exists())

    def test_large_catalog_stays_compact_below_limit(self):
        models = [f"catalog-model-{i:04d}" for i in range(3000)]
        self.write(
            "data/closed-catalog.json",
            {
                "stations": {
                    f"site-{j}.test": {"models": models[j::5]} for j in range(5)
                }
            },
        )
        doc = self.build()
        self.assertEqual(doc["stats"]["totalModels"], 3000)
        for row in doc["bySlug"].values():
            self.assertTrue(row)
            self.assertTrue(all(value is not None for value in row.values()))
            self.assertEqual(sorted(row), ["loginCatalogStations"])
        raw = B.compact_json(doc).encode("utf-8")
        self.assertLess(len(raw), B.MAX_OUTPUT_BYTES)
        self.assertNotIn(b"null", raw)

    def test_raw_scan_is_optional_and_bounded(self):
        self.write_gz(
            "data/raw/a.json.gz",
            {
                "domain": "a.test",
                "pricing": {
                    "data": [
                        {
                            "model_name": "[x] GPT-6.1-Sol",
                            "usage_stats": {
                                "request_count": 7,
                                "success_count": 6,
                                "token_used": 12345,
                                "window_days": 30,
                            },
                        },
                        {
                            "model_name": "gpt-6.1-sol",
                            "model_group_status": {
                                "g1": {"request_count": 11, "window_minutes": 1440},
                                "g2": {"request_count": 4, "window_minutes": 1440},
                            },
                        },
                    ]
                },
            },
        )
        self.write_gz(
            "data/raw/b.json.gz",
            {
                "domain": "b.test",
                "pricing": {
                    "data": [
                        {
                            "model_name": "gpt-6.1-sol",
                            "usage_stats": {
                                "request_count": 100,
                                "token_used": 999999,
                                "window_days": 7,  # non-30d window: ignored
                            },
                        },
                        {
                            "model_name": "other-model",
                            "model_group_status": {
                                "g": {"request_count": 50, "window_minutes": 60}
                            },
                        },
                    ]
                },
            },
        )

        skipped = self.build(skip_raw_scan=True)
        self.assertEqual(skipped["bySlug"], {})

        scanned = self.build(skip_raw_scan=False)
        self.assertEqual(list(scanned["bySlug"]), ["gpt-6.1-sol"])
        row = scanned["bySlug"]["gpt-6.1-sol"]
        self.assertEqual(row["raw30dTokens"], 12345)
        self.assertEqual(row["raw30dReqs"], 7)
        self.assertEqual(row["raw24hReqs"], 15)

        capped = self.build(skip_raw_scan=False, raw_scan_max_files=0)
        self.assertEqual(capped["bySlug"], {})

    def test_cli_options_write_both_outputs(self):
        self.write("data/closed-catalog.json", {"stations": {"c1": {"models": ["safe-model"]}}})
        original_root = B.ROOT
        B.ROOT = self.root
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                code = B.main(
                    [
                        "--out-facts",
                        "data/ops/model-traffic-facts.json",
                        "--out-snap",
                        "snap/model-traffic.json",
                        "--skip-raw-scan",
                    ]
                )
        finally:
            B.ROOT = original_root
        self.assertEqual(code, 0)
        facts = self.root / "data" / "ops" / "model-traffic-facts.json"
        snap = self.root / "snap" / "model-traffic.json"
        self.assertTrue(facts.is_file())
        self.assertTrue(snap.is_file())
        self.assertEqual(facts.read_bytes(), snap.read_bytes())
        payload = json.loads(facts.read_text(encoding="utf-8"))
        self.assertEqual(payload["schema"], "model_traffic_v1")
        self.assertIn("safe-model", payload["bySlug"])


if __name__ == "__main__":
    unittest.main()

"""Sprint 12 tests: 4-dimension offline station intel builder & build_model_evidence sidecar integration."""
from __future__ import annotations

import gzip
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "v2" / "scripts"))

import build_model_evidence as BME  # noqa: E402
import build_station_intel_dimensions as BSID  # noqa: E402
import collect_postlogin_telemetry as CPT  # noqa: E402


class S12PolicyExtractionTests(unittest.TestCase):
    def test_negation_guards_for_jailbreak_tavern_expiry_geo_invoice_cache(self):
        # 1. "禁止破甲/酒馆封号" -> ONLY ban_jailbreak, NEVER tavern_friendly
        pol_ban = BSID.extract_policy_flags(["<p>公告：本站禁止破甲/酒馆封号，请规范使用。</p>"])
        assert pol_ban is not None
        self.assertEqual(pol_ban.get("redlines"), ["ban_jailbreak"])
        self.assertNotIn("tavern_friendly", pol_ban.get("perks") or [])
        self.assertIn("禁止破甲/酒馆封号", pol_ban.get("excerpt") or "")
        self.assertLessEqual(len(pol_ban["excerpt"]), 150)

        # 2. "永不过期" / "不过期" / "永久有效" -> NEVER quota_expiry
        self.assertIsNone(
            BSID.extract_policy_flags(["充值余额永不过期，兑换码永久有效，账号额度不过期且不清零。"])
        )

        # 3. "支持 SillyTavern 酒馆" -> tavern_friendly, NO ban_jailbreak, NO excerpt
        pol_tavern = BSID.extract_policy_flags(["本站支持 SillyTavern 酒馆与角色扮演，欢迎接入！"])
        assert pol_tavern is not None
        self.assertEqual(pol_tavern.get("perks"), ["tavern_friendly"])
        self.assertNotIn("redlines", pol_tavern)
        self.assertNotIn("excerpt", pol_tavern)

        # 4. "国内直连 · 按需付费 · 无需 VPN" -> NEVER geo_restricted
        self.assertIsNone(
            BSID.extract_policy_flags(["国内直连 · 按需付费 · 无需 VPN · 免代理访问"])
        )

        # 5. Negated invoice & cache claims -> NEVER invoice_ready / cache_claimed
        self.assertIsNone(
            BSID.extract_policy_flags(["个人小站不支持开票，无法开票，且暂不支持缓存。"])
        )

        # 6. Tavern mention inside ban sentence (>20 chars away from 禁止) -> STILL never tavern_friendly
        pol_long_ban = BSID.extract_policy_flags(
            ["本平台严格禁止使用 API 生成以下内容：色情、淫秽内容（包括但不限于文字、图像描述、角色扮演等）。"]
        )
        assert pol_long_ban is not None
        self.assertIn("ban_jailbreak", pol_long_ban.get("redlines") or [])
        self.assertNotIn("tavern_friendly", pol_long_ban.get("perks") or [])

    def test_all_six_redlines_four_perks_and_excerpt_secret_redaction(self):
        notice = (
            "<div>严禁逆向和蒸馏抓包；禁止多人共用或转卖共享账号；"
            "不向中国大陆提供服务；兑换码有效期30天，过期清零；"
            "一经充值概不退款，联系 admin@secret.test 或密钥 sk-live1234567890abcd。</div>"
            "<p>支持开票提供增值税发票，支持 Prompt Cache 缓存命中折扣。</p>"
        )
        pol = BSID.extract_policy_flags(
            [notice],
            invoice_supported=True,
            agency_wholesale=True,
        )
        assert pol is not None
        self.assertEqual(
            pol["redlines"],
            ["ban_reverse", "ban_shared_key", "geo_restricted", "quota_expiry", "no_refund"],
        )
        self.assertEqual(
            pol["perks"],
            ["invoice_ready", "cache_claimed", "agency_wholesale"],
        )
        excerpt = pol.get("excerpt") or ""
        self.assertTrue(excerpt)
        self.assertLessEqual(len(excerpt), 150)
        self.assertNotIn("admin@secret.test", excerpt)
        self.assertNotIn("sk-live", excerpt)
        self.assertIsNone(CPT.SECRET_RE.search(excerpt))


class S12OwnerClusterTests(unittest.TestCase):
    def test_owner_clusters_strips_nul_bom_splits_domains_filters_singletons_and_blocks_pii(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "owner-clusters.csv"
            raw_csv = (
                "\ufeffcluster_id,station_count,max_models,domains,station_names,shared_signals,"
                "recommended_qq_groups,qq_accounts,wechat,telegram,shop_urls,agency_wholesale,invoice_supported\n"
                'C0001,7,200,"Beta.Test; alpha.test; c.test; d.test; e.test; f.test; g.test; alpha.test",'
                '"Names","api_info_mirror; qq_group; qq_acct; shop; wechat; logo; telegram; notice",'
                '"88888888","99999999","wx_private_boss","https://t.me/boss_private","https://shop.boss.test",yes,yes\n'
                'C0002,1,50,"solo.test","Solo","qq_group","111111","222222","","","","",yes\n'
                'C0003,2,80,"m1\x00.test; m2.test","M","shop; notice","","333333","wx_secret","boss@mail.test","","",""\n'
            )
            csv_path.write_bytes(raw_csv.encode("utf-8"))

            clusters, pol_flags, count = BSID.load_owner_clusters(csv_path)
            self.assertEqual(count, 2)
            # Single-domain cluster excluded from ownerCluster
            self.assertNotIn("solo.test", clusters)
            # Policy flags still captured even if single-domain row had invoice_supported
            self.assertTrue(pol_flags["solo.test"]["invoice_supported"])
            self.assertTrue(pol_flags["alpha.test"]["agency_wholesale"])

            # NUL cleaned and domains deduplicated & lowercased
            self.assertIn("m1.test", clusters)
            self.assertEqual(clusters["m1.test"]["siblings"], ["m2.test"])
            self.assertEqual(clusters["m1.test"]["signals"], ["shop", "notice"])

            alpha = clusters["alpha.test"]
            self.assertEqual(alpha["clusterId"], "C0001")
            self.assertEqual(alpha["size"], 7)
            self.assertEqual(alpha["signals"], ["qq", "shop", "wechat", "telegram", "pricing", "notice"])
            self.assertEqual(len(alpha["siblings"]), 5)
            self.assertNotIn("alpha.test", alpha["siblings"])

            # Strict PII exclusion + CPT.checked_json pass
            serialized = CPT.checked_json(clusters)
            for pii in ("88888888", "99999999", "wx_private_boss", "boss_private", "boss@mail.test", "wx_secret"):
                self.assertNotIn(pii, serialized)


class S12TimeOfDayAndChangesTests(unittest.TestCase):
    def test_utc_to_bjt_buckets_sample_gate_and_90d_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            ts_path = Path(tmp) / "timeseries.json.gz"
            ch_path = Path(tmp) / "changes.json"

            # UTC->BJT mapping:
            # 12:00Z -> 20:00 BJT (peak), 15:00Z -> 23:00 BJT (peak)
            # 01:00Z -> 09:00 BJT (day),  11:00Z -> 19:00 BJT (day)
            # 16:00Z -> 00:00 BJT (off),  00:00Z -> 08:00 BJT (off)
            ts_doc = {
                "s": {
                    "steady.test": [
                        # 4 peak samples: 3 alive (ms 1000, 1400, 2000 -> median 1400), 1 dead -> 75.0%
                        ["2026-12-10T12:00Z", 1, 1000],
                        ["2026-12-10T13:00Z", 1, 1400],
                        ["2026-12-10T14:00Z", 1, 2000],
                        ["2026-12-10T15:00Z", 0, None],
                        # None alive must be ignored (not counted in denominator)
                        ["2026-12-11T12:00Z", None, None],
                        # 3 day samples: all alive -> 100.0%
                        ["2026-12-10T01:00Z", 1, 500],
                        ["2026-12-10T05:00Z", 1, 600],
                        ["2026-12-10T11:00Z", 1, 700],
                        # 2 offpeak samples (<3 gate -> offpeakRate MUST be None!)
                        ["2026-12-10T16:00Z", 1, 400],
                        ["2026-12-10T00:00Z", 1, 450],
                    ],
                    "sparse.test": [
                        # Only 1 peak sample -> NEVER report 100%, must be None!
                        ["2026-12-10T13:00Z", 1, 800],
                        ["2026-12-10T14:00Z", 1, 900],
                    ],
                }
            }
            with gzip.open(ts_path, "wt", encoding="utf-8") as fh:
                json.dump(ts_doc, fh)

            changes = [
                {"run_at": "2026-12-20T10:00:00+00:00", "type": "up", "domain": "steady.test", "model": "m1"},
                {"run_at": "2026-12-19T10:00:00+00:00", "type": "price_up", "domain": "steady.test", "model": "m2"},
                {"run_at": "2026-12-18T10:00:00+00:00", "type": "out", "domain": "steady.test", "old": ["token", 1.0, 2.0, None], "new": ["token", 1.0, 3.0, None]},
                {"run_at": "2026-12-15T10:00:00+00:00", "type": "down", "domain": "steady.test", "model": "m3"},
                {"run_at": "2026-12-14T10:00:00+00:00", "type": "removed", "domain": "steady.test", "model": "m4"},
                # Older than 90 days relative to max run_at (2026-12-20) -> MUST be excluded!
                {"run_at": "2026-08-01T10:00:00+00:00", "type": "up", "domain": "steady.test", "model": "old_hike"},
                {"run_at": "2026-08-01T10:00:00+00:00", "type": "removed", "domain": "sparse.test", "model": "old_rem"},
            ]
            ch_path.write_text(json.dumps(changes), encoding="utf-8")

            tod_map, peak_doms, change_doms = BSID.build_time_of_day(ts_path, ch_path)
            self.assertEqual(peak_doms, 1)
            self.assertEqual(change_doms, 1)

            steady = tod_map["steady.test"]
            self.assertEqual(steady["peakRate"], 75.0)
            self.assertEqual(steady["peakSamples"], 4)
            self.assertEqual(steady["peakMedianMs"], 1400)
            self.assertEqual(steady["dayRate"], 100.0)
            self.assertEqual(steady["daySamples"], 3)
            self.assertIsNone(steady["offpeakRate"])
            self.assertEqual(steady["offpeakSamples"], 2)
            self.assertEqual(steady["priceHikes90d"], 3)
            self.assertEqual(steady["priceDrops90d"], 1)
            self.assertEqual(steady["modelsRemoved90d"], 1)

            sparse = tod_map["sparse.test"]
            self.assertIsNone(sparse["peakRate"])
            self.assertEqual(sparse["peakSamples"], 2)
            self.assertIsNone(sparse["peakMedianMs"])
            # Zero counts omitted to save bytes
            self.assertNotIn("priceHikes90d", sparse)
            self.assertNotIn("modelsRemoved90d", sparse)


class S12CapabilityMergeTests(unittest.TestCase):
    def test_fingerprints_priority_and_honest_verifications_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            fp_path = Path(tmp) / "capability-fingerprints.json"
            vl_path = Path(tmp) / "latest.json"

            fp_path.write_text(
                json.dumps({
                    "schema": "capability_fingerprints_v1",
                    "byDomain": {
                        "probed.test": {
                            "probedAt": "2026-12-20T18:00:00Z",
                            "model": "deepseek-v4.1-flash",
                            "modelMatch": True,
                            "toolCallOk": True,
                            "promptCacheHit": True,
                            "thinkingOk": None,
                            "ttftMs": 420,
                            "tps": 72.5,
                            "source": "radar_cap_probe",
                        }
                    },
                }),
                encoding="utf-8",
            )
            vl_path.write_text(
                json.dumps({
                    "stations": {
                        # Must be shadowed by capability-fingerprints.json
                        "probed.test": {
                            "verdict": "verified_live",
                            "recent_events": [{
                                "verdict": "verified_live",
                                "model": "old-model",
                                "verified_at": "2026-12-19T00:00:00Z",
                                "ttft_ms": 9999,
                                "source_name": "agentied",
                            }],
                        },
                        # Honest fallback: only ttft_ms/tps/cache_hit_rate -> NO fabricated toolCallOk/thinkingOk!
                        "verif-only.test": {
                            "verdict": "verified_live",
                            "recent_events": [{
                                "verdict": "verified_live",
                                "model": "deepseek-v4.1-flash",
                                "verified_at": "2026-12-20T14:00:00Z",
                                "ttft_ms": 1150,
                                "tps": 88.2,
                                "cache_hit_rate": 0.85,
                                "source_name": "agentied",
                                "source_type": "self_probe",
                            }],
                        },
                        # Fake/suspect station must NOT emit capability
                        "fake.test": {
                            "verdict": "fake",
                            "recent_events": [{
                                "verdict": "verified_live",
                                "model": "gpt-6-astra",
                                "verified_at": "2026-12-20T14:00:00Z",
                                "ttft_ms": 500,
                            }],
                        },
                    }
                }),
                encoding="utf-8",
            )

            caps, n_fp, n_vl = BSID.build_capabilities(fp_path, vl_path)
            self.assertEqual(n_fp, 1)
            self.assertEqual(n_vl, 1)
            self.assertNotIn("fake.test", caps)

            probed = caps["probed.test"]
            self.assertEqual(probed["source"], "radar_cap_probe")
            self.assertTrue(probed["toolCallOk"])
            self.assertNotIn("thinkingOk", probed)  # None omitted for compactness

            verif = caps["verif-only.test"]
            self.assertEqual(verif["ttftMs"], 1150)
            self.assertEqual(verif["tps"], 88.2)
            self.assertTrue(verif["promptCacheHit"])
            self.assertNotIn("toolCallOk", verif)
            self.assertNotIn("thinkingOk", verif)

            # Fallback works cleanly even when capability-fingerprints.json is absent
            caps_fb, n_fp2, n_vl2 = BSID.build_capabilities(Path(tmp) / "missing.json", vl_path)
            self.assertEqual(n_fp2, 0)
            self.assertEqual(n_vl2, 2)
            self.assertIn("probed.test", caps_fb)


class S12BuildModelEvidenceIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.ops = self.data / "ops"
        self.ops.mkdir()
        self.raw = self.data / "raw"
        self.raw.mkdir()
        self.snap = self.data / "snap"
        self.snap.mkdir()
        self.enterContext(
            mock.patch.multiple(
                BME,
                DATA_DIR=self.data,
                RAW_DIR=self.raw,
                SNAP_DIR=self.snap,
                POSTLOGIN_FACTS_FILE=self.ops / "postlogin-l1-l2-facts.json",
                SIGNUP_BONUS_FACTS_FILE=self.ops / "signup-bonus-facts.json",
                OVERALL_STABILITY_FACTS_FILE=self.ops / "overall-stability-facts.json",
                PUBLIC_TELEMETRY_FACTS_FILE=self.ops / "public-telemetry-facts.json",
                MODEL_TRAFFIC_FACTS_FILE=self.ops / "model-traffic-facts.json",
                PIPELINE_MANIFEST_FILE=self.ops / "pipeline-manifest.json",
                EXTERNAL_MONITORS_FACTS_FILE=self.ops / "external-monitors-facts.json",
            )
        )
        self.log = self.enterContext(redirect_stdout(io.StringIO()))

    def test_merges_4_dimensions_into_dossier_extra_keeps_29_tuple_and_passes_checked_json(self):
        rows = [
            ["alpha.test", "Alpha", "A", 92, 1, "active", 0] + [None] * 11,
            ["beta.test", "Beta", "A", 86, 1, "active", 0] + [None] * 11,
        ]
        (self.snap / "stations.json").write_text(json.dumps({"rows": rows}), encoding="utf-8")

        with gzip.open(self.raw / "alpha.test.json.gz", "wt", encoding="utf-8") as fh:
            json.dump({
                "domain": "alpha.test",
                "system": "new-api",
                "status": {
                    "notice": "<p>严禁破甲越狱，一经发现封号不退款。支持开票。</p>",
                },
                "pricing": {"data": []},
            }, fh)
        with gzip.open(self.raw / "beta.test.json.gz", "wt", encoding="utf-8") as fh:
            json.dump({
                "domain": "beta.test",
                "system": "sub2api",
                "status": {
                    "notice": "<p>支持 SillyTavern 酒馆，余额永不过期。</p>",
                },
                "pricing": {"data": []},
            }, fh)

        (self.ops / "owner-clusters.csv").write_text(
            "cluster_id,station_count,max_models,domains,station_names,shared_signals,agency_wholesale,invoice_supported\n"
            'C01,2,100,"alpha.test; beta.test","A; B","qq_group; shop",yes,\n',
            encoding="utf-8-sig",
        )
        with gzip.open(self.data / "timeseries.json.gz", "wt", encoding="utf-8") as fh:
            json.dump({
                "s": {
                    "alpha.test": [
                        ["2026-12-10T12:00Z", 1, 900],
                        ["2026-12-10T13:00Z", 1, 1100],
                        ["2026-12-10T14:00Z", 0, None],
                    ]
                }
            }, fh)
        (self.data / "changes.json").write_text(
            json.dumps([
                {"run_at": "2026-12-20T00:00:00Z", "type": "up", "domain": "alpha.test", "model": "m1"},
            ]),
            encoding="utf-8",
        )
        (self.ops / "capability-fingerprints.json").write_text(
            json.dumps({
                "byDomain": {
                    "alpha.test": {
                        "probedAt": "2026-12-20T12:00:00Z",
                        "model": "deepseek-v4.1-flash",
                        "modelMatch": True,
                        "toolCallOk": True,
                        "ttftMs": 550,
                        "source": "radar_cap_probe",
                    }
                }
            }),
            encoding="utf-8",
        )

        # Build station-intel-dimensions.json offline
        intel_doc = BSID.build_station_intel_dimensions(
            raw_dir=self.raw,
            contacts_csv=self.ops / "station-contacts.csv",
            clusters_csv=self.ops / "owner-clusters.csv",
            enrichment_file=self.data / "deep-enrichment.json",
            timeseries_path=self.data / "timeseries.json.gz",
            changes_path=self.data / "changes.json",
            capability_path=self.ops / "capability-fingerprints.json",
            verifications_path=self.data / "verifications" / "latest.json",
        )
        BSID.write_checked_output(intel_doc, self.ops / "station-intel-dimensions.json")

        # Run build_model_evidence.py
        BME.main()

        # 1. evidence-stations.json MUST stay strictly 29-tuple
        ev_doc = json.loads((self.snap / "evidence-stations.json").read_text(encoding="utf-8"))
        self.assertEqual(ev_doc["schema"], 3)
        self.assertTrue(all(len(v) == 29 for v in ev_doc["s"].values()))

        # 2. station-dossier-extra.json merges all 4 dimensions & passes CPT.checked_json
        sidecar_raw = (self.snap / "station-dossier-extra.json").read_text(encoding="utf-8")
        self.assertLessEqual(len(sidecar_raw.encode("utf-8")), 6 * 1024 * 1024)
        self.assertIsNone(CPT.SECRET_RE.search(sidecar_raw))
        sidecar = json.loads(sidecar_raw)
        CPT.checked_json(sidecar)

        alpha = sidecar["byDomain"]["alpha.test"]
        self.assertEqual(alpha["policy"]["redlines"], ["ban_jailbreak", "no_refund"])
        self.assertIn("invoice_ready", alpha["policy"]["perks"])
        self.assertIn("agency_wholesale", alpha["policy"]["perks"])
        self.assertEqual(alpha["ownerCluster"], {
            "clusterId": "C01",
            "size": 2,
            "signals": ["qq", "shop"],
            "siblings": ["beta.test"],
        })
        self.assertEqual(alpha["timeOfDay"]["peakRate"], 66.7)
        self.assertEqual(alpha["timeOfDay"]["peakMedianMs"], 1000)
        self.assertEqual(alpha["timeOfDay"]["priceHikes90d"], 1)
        self.assertEqual(alpha["capability"]["toolCallOk"], True)
        self.assertEqual(alpha["capability"]["ttftMs"], 550)

        beta = sidecar["byDomain"]["beta.test"]
        self.assertEqual(beta["policy"]["perks"], ["tavern_friendly", "agency_wholesale"])
        self.assertNotIn("redlines", beta["policy"])

    def test_size_trimming_trims_policy_excerpt_before_full_notice(self):
        notice_body = "稳定直连通道说明，" * 10
        big_map = {
            f"s{i}.test": {
                "fullNotice": notice_body,
                "policy": {"redlines": ["no_refund"], "excerpt": "禁止退款说明，" * 20},
            }
            for i in range(20)
        }
        full_len = len(BME.serialize_station_dossier_extra(big_map, max_bytes=100_000).encode("utf-8"))
        # Force Step 1 trimming (below full_len, above post-excerpt-drop length)
        trimmed_raw = BME.serialize_station_dossier_extra(big_map, max_bytes=full_len - 500)
        self.assertLessEqual(len(trimmed_raw.encode("utf-8")), full_len - 500)
        doc = json.loads(trimmed_raw)
        self.assertNotIn("excerpt", doc["byDomain"]["s0.test"]["policy"])
        self.assertEqual(doc["byDomain"]["s0.test"]["policy"]["redlines"], ["no_refund"])
        self.assertEqual(doc["byDomain"]["s0.test"]["fullNotice"], notice_body)


if __name__ == "__main__":
    unittest.main()

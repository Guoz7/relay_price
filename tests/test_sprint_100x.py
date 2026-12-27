"""Unit tests for the 100x scaling sprint (Pack A/B/C: sharding, adapters, discovery, cyberspace, CT radar)."""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import adapters  # noqa: E402
import ct_firehose_radar as ct_radar  # noqa: E402
import cyberspace_harvest as cyber  # noqa: E402
import discover_100x as d100  # noqa: E402
import refresh as R  # noqa: E402


class RefreshShardingTests(unittest.TestCase):
    def test_parse_shard_valid_and_invalid(self) -> None:
        self.assertIsNone(R._parse_shard(""))
        self.assertIsNone(R._parse_shard(None))
        self.assertEqual(R._parse_shard("0/8"), (0, 8))
        self.assertEqual(R._parse_shard("7/8"), (7, 8))
        for bad in ("8/8", "-1/8", "0/0", "abc", "1/2/3"):
            with self.assertRaises(ValueError):
                R._parse_shard(bad)

    def test_select_shard_domains_exact_partition_and_deterministic(self) -> None:
        domains = [f"relay-{i}.example.com" for i in range(200)]
        buckets = [R._select_shard_domains(domains, (i, 8)) for i in range(8)]
        # Determinism
        self.assertEqual(buckets[3], R._select_shard_domains(domains, (3, 8)))
        # Complete disjoint partition
        flat = [d for b in buckets for d in b]
        self.assertEqual(len(flat), len(domains))
        self.assertEqual(set(flat), set(domains))
        # Reasonably balanced across 8 shards
        for b in buckets:
            self.assertGreater(len(b), 10)

    def test_cmd_merge_shards_merges_state_and_writes_run_files(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            data_dir = base / "data"
            runs_dir = data_dir / "fetch-runs"
            state_path = data_dir / "stations-state.json"
            shards_dir = base / "shard-in"
            (shards_dir / "refresh-shard-0").mkdir(parents=True)
            (shards_dir / "refresh-shard-1").mkdir(parents=True)
            data_dir.mkdir(parents=True)
            state_path.write_text(json.dumps({"existing.com": {"last_success_at": "2026-12-01T00:00:00Z"}}), encoding="utf-8")

            (shards_dir / "refresh-shard-0" / "state-0.json").write_text(
                json.dumps({
                    "ok": 2,
                    "fail": 1,
                    "domains": 3,
                    "state_updates": {"a.com": {"models_count": 50, "consecutive_failures": 0}},
                    "log": [{"domain": "a.com", "ok": True}],
                }),
                encoding="utf-8",
            )
            (shards_dir / "refresh-shard-1" / "state-1.json").write_text(
                json.dumps({
                    "ok": 1,
                    "fail": 2,
                    "domains": 3,
                    "state_updates": {"b.com": {"models_count": 20, "consecutive_failures": 0}},
                    "log": [{"domain": "b.com", "ok": True}],
                }),
                encoding="utf-8",
            )
            with mock.patch.object(R, "DATA", data_dir), mock.patch.object(R, "RUNS", runs_dir), mock.patch.object(R, "STATE", state_path):
                R.cmd_merge_shards(argparse.Namespace(shards_dir=str(shards_dir)))

            merged = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertIn("existing.com", merged)
            self.assertEqual(merged["a.com"]["models_count"], 50)
            self.assertEqual(merged["b.com"]["models_count"], 20)
            last_run = json.loads((data_dir / "last-run.json").read_text(encoding="utf-8"))
            self.assertEqual(last_run["ok"], 3)
            self.assertEqual(last_run["fail"], 3)
            self.assertEqual(last_run["domains"], 6)
            run_files = list(runs_dir.glob("*.json"))
            self.assertEqual(len(run_files), 1)
            run_doc = json.loads(run_files[0].read_text(encoding="utf-8"))
            self.assertEqual(run_doc["shards"], 2)
            self.assertEqual(len(run_doc["log"]), 2)


class Sprint100xAdapterTests(unittest.TestCase):
    def test_price_cny_per_million_adapter(self) -> None:
        payload = {
            "data": [
                {
                    "model_name": "claude-sonnet-5-5",
                    "price_cny_per_million": {
                        "default": {"input": 10.0, "output": 50.0, "cache": 1.0},
                        "vip": {"input": 8.0, "output": 40.0},
                    },
                }
            ],
            "usable_group": {"default": "默认", "vip": "VIP"},
        }
        res = adapters.adapt(payload)
        self.assertIsNotNone(res)
        pnorm, st, sysname = res
        self.assertEqual(sysname, "new-api")
        self.assertEqual(st["quota_display_type"], "CNY")
        self.assertEqual(len(pnorm["data"]), 1)
        gp = pnorm["data"][0]["group_price"]
        self.assertAlmostEqual(gp["default"]["price"], 5.0)
        self.assertAlmostEqual(gp["default"]["completion_ratio"], 5.0)
        self.assertAlmostEqual(gp["default"]["cache_hits_ratio"], 0.1)
        self.assertAlmostEqual(gp["vip"]["price"], 4.0)

    def test_direct_token_prices_adapter_and_guards(self) -> None:
        payload = {
            "data": [
                {
                    "model_name": "gpt-6-astra",
                    "quota_type": 0,
                    "input_price": 2.0,
                    "output_price": 8.0,
                    "cache_read_price": 0.2,
                    "enable_groups": ["default", "codex"],
                    "supported_endpoint_types": ["openai"],
                },
                {
                    "model_name": "unconfigured-model",
                    "configured": False,
                    "input_price": 1.0,
                    "output_price": 2.0,
                },
            ],
            "group_ratio": {"default": 1.0, "codex": 0.8},
        }
        res = adapters.adapt(payload)
        self.assertIsNotNone(res)
        pnorm, st, sysname = res
        self.assertIsNone(st)
        self.assertEqual(sysname, "new-api")
        self.assertEqual(len(pnorm["data"]), 1)
        row = pnorm["data"][0]
        self.assertEqual(row["model_name"], "gpt-6-astra")
        self.assertAlmostEqual(row["model_ratio"], 1.0)
        self.assertAlmostEqual(row["completion_ratio"], 4.0)

        # Must NOT shadow payloads that already carry model_ratio > 0 or rate_card
        mixed = {
            "data": [
                {"model_name": "m1", "model_ratio": 2.0, "completion_ratio": 3.0},
                {"model_name": "m2", "input_price": 2.0, "output_price": 8.0},
            ]
        }
        self.assertIsNone(adapters.direct_token_prices(mixed))

        rc_payload = {
            "data": [
                {"model_name": "m1", "input_price": 2.0, "output_price": 8.0, "rate_card": {"tiers": []}},
            ]
        }
        self.assertIsNone(adapters.direct_token_prices(rc_payload))


class DiscoveryAndCyberspaceTests(unittest.TestCase):
    def test_discover_normalize_slug_and_wildcard_filter(self) -> None:
        self.assertEqual(d100.normalize_domain("https://www.Foo.AI/"), None)
        self.assertEqual(d100.normalize_domain("www.MyRelay.Top"), "myrelay.top")
        self.assertIsNone(d100.normalize_domain("127.0.0.1"))
        self.assertIsNone(d100.normalize_domain("docs.myrelay.top"))
        self.assertIsNone(d100.normalize_domain("api.openai.com"))

        slugs = d100.decode_slug("api-fastrelay-top")
        self.assertIn("api.fastrelay.top", slugs)
        self.assertIn("api-fastrelay.top", slugs)

        hosts = d100.extract_hosts("Try https://api.coolrelay.ai/v1 and https://github.com/foo/bar")
        self.assertEqual(hosts, {"api.coolrelay.ai"})

        # Wildcard flood collapsing (>max_per_root subdomains on same 3-label root)
        flood = [f"s{i}.bbbb.serv00.net" for i in range(25)] + ["good.relay.ai", "api.good2.top"]
        kept = d100.filter_wildcard_floods(flood, max_per_root=15)
        self.assertIn("bbbb.serv00.net", kept)
        self.assertIn("good.relay.ai", kept)
        self.assertIn("api.good2.top", kept)
        self.assertEqual(len(kept), 3)

    def test_harvest_urlscan_strict_mock_and_429_stop(self) -> None:
        fake_page = json.dumps({
            "results": [
                {"page": {"domain": "relay-one.top"}, "sort": [1, "a"]},
                {"page": {"domain": "api.openai.com"}, "sort": [2, "b"]},
                {"page": {"domain": "sub2api.cool.xyz"}, "sort": [3, "c"]},
            ],
            "has_more": False,
        })
        with mock.patch.object(d100, "_get", return_value=(200, fake_page)):
            found = d100.harvest_urlscan_strict(max_queries=1, max_pages_per_query=1, pace_s=0.0)
        self.assertEqual(set(found.keys()), {"relay-one.top", "sub2api.cool.xyz"})

        # Retries HTTP 429 politely up to 2 times then stops cleanly without crashing
        with mock.patch.object(d100, "_get", return_value=(429, "")) as mget, mock.patch("discover_100x.time.sleep"):
            found429 = d100.harvest_urlscan_strict(max_queries=5, max_pages_per_query=2, pace_s=0.0)
        self.assertEqual(found429, {})
        self.assertEqual(mget.call_count, 3)

    def test_cyberspace_mmh3_and_graceful_no_keys(self) -> None:
        # Known MurmurHash3-32 vector on empty & small bytes
        self.assertEqual(cyber.mmh3_32(b""), 0)
        self.assertIsInstance(cyber.compute_icon_hash(b"hello-favicon"), int)
        # Verify canonical fingerprints present
        self.assertIn(-2083333813, cyber.RELAY_FINGERPRINTS["new-api"]["icon_hashes"])
        self.assertIn(1318451613, cyber.RELAY_FINGERPRINTS["one-api-voapi"]["icon_hashes"])
        self.assertIn(-57999761, cyber.RELAY_FINGERPRINTS["sub2api"]["icon_hashes"])
        # When no API keys are set, main exits 0 cleanly without error or report write
        env_clear = {k: "" for k in ("FOFA_EMAIL", "FOFA_KEY", "HUNTER_API_KEY", "QUAKE_API_KEY", "NETLAS_API_KEY", "SHODAN_API_KEY")}
        import io
        buf = io.StringIO()
        with mock.patch.dict(os.environ, env_clear, clear=False), mock.patch("sys.stdout", buf):
            rc = cyber.main([])
        self.assertEqual(rc, 0)
        out = json.loads(buf.getvalue().strip())
        self.assertEqual(out["status"], "skipped_no_keys")
        self.assertEqual(out["fingerprints_loaded"], len(cyber.RELAY_FINGERPRINTS))

    def test_ct_radar_regex_der_safety_and_deployment_files(self) -> None:
        self.assertTrue(ct_radar.RELAY_HOST_RE.search("api.newapi-demo.top"))
        self.assertTrue(ct_radar.RELAY_HOST_RE.search("sub2api.mycloud.ai"))
        self.assertTrue(ct_radar.RELAY_HOST_RE.search("claude-relay.example.org"))
        self.assertIsNone(ct_radar.RELAY_HOST_RE.search("www.bakery-shop.com"))

        # Malformed/empty DER must never raise
        self.assertEqual(ct_radar.parse_san_from_der(b""), [])
        self.assertEqual(ct_radar.parse_san_from_der(b"\x30\x05\xff\xff\xff"), [])
        self.assertEqual(ct_radar.parse_ct_entry_sans({"leaf_input": base64.b64encode(b"short").decode()}), [])

        # Deployment & workflow files exist and have no tabs
        wf_discover = ROOT / ".github" / "workflows" / "discover-100x.yml"
        wf_daily = ROOT / ".github" / "workflows" / "daily-refresh.yml"
        svc = ROOT / "deploy" / "ct-radar.service"
        self.assertTrue(wf_discover.exists())
        self.assertTrue(svc.exists())
        self.assertNotIn("\t", wf_discover.read_text(encoding="utf-8"))
        self.assertNotIn("\t", wf_daily.read_text(encoding="utf-8"))
        self.assertIn("fetch-shards", wf_daily.read_text(encoding="utf-8"))
        self.assertIn("merge-shards", wf_daily.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()

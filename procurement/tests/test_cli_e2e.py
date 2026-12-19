"""End-to-end CLI integration tests for Enterprise AI API Procurement Workflow (v1.1)."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

from procurement.lib.loader import DEFAULT_REPO_ROOT, DEFAULT_RUNS_ROOT
from procurement.lib.manifest import sha256_file


def _make_station_tuple(
    domain: str,
    name: str,
    *,
    score: float = 90.0,
    status: str = "active",
    flags: int = 16,  # has_anthropic
    uptime30d: float = 99.6,
    median_ms: float = 210.0,
    p90_ms: float = 420.0,
    traffic_rank: int = 30000,
    domain_age_days: int = 500,
    topup_price: float = 1.0,
    verif_level: str = "L2+",
    model_count: int = 35,
    group_count: int = 2,
    fetched_at: str = "2026-12-10T09:00:00Z",
) -> list[Any]:
    row: list[Any] = [None] * 42
    row[0] = domain
    row[1] = name
    row[2] = "A"
    row[3] = score
    row[4] = 3
    row[5] = status
    row[6] = flags
    row[7] = None
    row[8] = uptime30d
    row[9] = median_ms
    row[10] = p90_ms
    row[11] = "oooooooooooo"
    row[12] = traffic_rank
    row[13] = domain_age_days
    row[14] = 98
    row[17] = topup_price
    row[18] = verif_level
    row[19] = 65.0
    row[20] = 320.0
    row[21] = 0.85
    row[22] = model_count
    row[23] = group_count
    row[35] = fetched_at
    row[36] = fetched_at
    return row


def _make_ev_station_tuple(
    *,
    min_topup_cny: float = 10.0,
    fetched_at: str = "2026-12-10T09:00:00Z",
    rate_flag: str = "VERIFIED",
    rate_extracted: float = 1.0,
    trial_grade: str = "LOW_ENTRY",
    support_grade: str = "FULL",
    enriched_at: str = "2026-12-10T09:30:00Z",
    channel_mask: int = 0,
    rate_evidence: str = "verified 1:1 CNY",
) -> list[Any]:
    tup: list[Any] = [None] * 23
    tup[0] = min_topup_cny
    tup[1] = fetched_at
    tup[2] = "OPEN"
    tup[3] = "200 OK"
    tup[4] = fetched_at
    tup[5] = rate_flag
    tup[6] = rate_extracted
    tup[7] = trial_grade
    tup[8] = 3  # reg_known (1) | registration_enabled (2)
    tup[9] = ["alipay", "wechat"]
    tup[10] = support_grade
    tup[11] = "24x7 ticket + invoice"
    tup[12] = "https://status.example.com"
    tup[13] = enriched_at
    tup[14] = None
    tup[15] = channel_mask
    tup[16] = 0
    tup[17] = "new-api"
    tup[18] = "1:1 CNY"
    tup[19] = fetched_at
    tup[20] = ["工单"]
    tup[21] = [["default", 1.0, 0, "standard"]]
    tup[22] = rate_evidence
    return tup


def _write_synthetic_repo(repo_root: Path) -> None:
    snap_dir = repo_root / "v2" / "apps" / "web" / "public" / "_internal_snap"
    data_dir = repo_root / "data"
    snap_dir.mkdir(parents=True, exist_ok=True)
    data_dir.mkdir(parents=True, exist_ok=True)

    (snap_dir / "core.json").write_text(
        json.dumps(
            {
                "schema": 1,
                "dataVersion": "snap-e2e-synthetic-20261210",
                "updatedAt": "2026-12-10T10:00:00Z",
                "changes": [],
                "verifications": {},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    stations_rows = [
        _make_station_tuple("alpha.example.com", "Alpha API", score=95.0),
        _make_station_tuple("beta.example.com", "Beta API", score=92.0),
        _make_station_tuple("alpha-clone.example.com", "Alpha Clone", score=88.0),
        _make_station_tuple("bad-rate.example.com", "Bad Rate", score=91.0),
    ]
    (snap_dir / "stations.json").write_text(
        json.dumps({"rows": stations_rows}, ensure_ascii=False),
        encoding="utf-8",
    )

    ev_stations = {
        "updatedAt": "2026-12-10T10:00:00Z",
        "s": {
            "alpha.example.com": _make_ev_station_tuple(),
            "beta.example.com": _make_ev_station_tuple(),
            "alpha-clone.example.com": _make_ev_station_tuple(),
            "bad-rate.example.com": _make_ev_station_tuple(rate_flag="USD_FX_CONFLICT"),
        },
    }
    (snap_dir / "evidence-stations.json").write_text(
        json.dumps(ev_stations, ensure_ascii=False),
        encoding="utf-8",
    )

    # models.json row: [slug, canonical, display_name, family, is_flagship, o_in, o_out, o_cache, station_count, med_mon, cheap_mon, ...]
    models_doc = {
        "rows": [
            ["gpt-6.1-sol", "gpt-6.1-sol", "GPT-6.1 Sol", "gpt", True, 14.0, 56.0, 1.4, 4, 30.0, 18.0, 0, 0]
        ]
    }
    (snap_dir / "models.json").write_text(json.dumps(models_doc, ensure_ascii=False), encoding="utf-8")

    # market-gpt-6.1-sol.json: [station_idx, group_name, group_ratio, lane_idx, kind_idx, in_cny, out_cny, cache_cny, call_cny, mon_cny, savings_pct, is_free]
    market_rows = [
        [0, "default", 0.4, 0, 0, 5.6, 22.4, 0.56, None, 20.0, 60.0, 0],
        [1, "default", 0.45, 0, 0, 6.3, 25.2, 0.63, None, 22.5, 55.0, 0],
        [2, "default", 0.5, 0, 0, 7.0, 28.0, 0.70, None, 25.0, 50.0, 0],
        [3, "default", 0.4, 0, 0, 5.6, 22.4, 0.56, None, 20.0, 60.0, 0],
    ]
    (snap_dir / "market-gpt-6.1-sol.json").write_text(
        json.dumps({"rows": market_rows}, ensure_ascii=False),
        encoding="utf-8",
    )
    (snap_dir / "evidence-m-gpt-6.1-sol.json").write_text(
        json.dumps(
            {
                "alpha.example.com": ["gpt-6.1-sol", 1, ["openai", "responses"], 0, [["default", 0.4, 0, "standard"]]],
                "beta.example.com": ["gpt-6.1-sol", 1, ["openai", "responses"], 0, [["default", 0.45, 0, "standard"]]],
                "alpha-clone.example.com": ["gpt-6.1-sol", 1, ["openai", "responses"], 0, [["default", 0.5, 0, "standard"]]],
                "bad-rate.example.com": ["gpt-6.1-sol", 1, ["openai", "responses"], 0, [["default", 0.4, 0, "standard"]]],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    (data_dir / "owner-clusters-v2.json").write_text(
        json.dumps(
            {
                "clusters": [
                    {
                        "id": "cluster-alpha",
                        "domains": ["alpha.example.com", "alpha-clone.example.com"],
                        "size": 2,
                        "signals": ["shared_ip", "shared_notice"],
                    }
                ]
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (data_dir / "infra-profile.json").write_text(
        json.dumps(
            {
                "stations": {
                    "alpha.example.com": {
                        "ip": "10.10.1.1",
                        "asn": 45102,
                        "asnOrg": "Alibaba Cloud",
                        "cdn": "阿里云",
                        "server": "nginx",
                        "tlsValid": True,
                        "tlsDays": 120,
                        "protocols": {"openai": True, "responses": True, "anthropic": True},
                    },
                    "beta.example.com": {
                        "ip": "20.20.2.2",
                        "asn": 132203,
                        "asnOrg": "Tencent Cloud",
                        "cdn": "腾讯云",
                        "server": "caddy",
                        "tlsValid": True,
                        "tlsDays": 150,
                        "protocols": {"openai": True, "responses": True, "anthropic": True},
                    },
                    "alpha-clone.example.com": {
                        "ip": "10.10.1.1",
                        "asn": 45102,
                        "asnOrg": "Alibaba Cloud",
                        "cdn": "阿里云",
                        "server": "nginx",
                        "tlsValid": True,
                        "tlsDays": 120,
                        "protocols": {"openai": True, "responses": True, "anthropic": True},
                    },
                    "bad-rate.example.com": {
                        "ip": "30.30.3.3",
                        "asn": 13335,
                        "asnOrg": "Cloudflare",
                        "cdn": "Cloudflare",
                        "server": "cloudflare",
                        "tlsValid": True,
                        "tlsDays": 100,
                        "protocols": {"openai": True, "responses": True, "anthropic": True},
                    },
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (data_dir / "deep-enrichment.json").write_text(json.dumps({"stations": {}}), encoding="utf-8")
    (data_dir / "changes.json").write_text("[]", encoding="utf-8")
    (data_dir / "station-config-changes.json").write_text("{}", encoding="utf-8")
    (data_dir / "official-prices.json").write_text(
        json.dumps(
            {
                "models": {
                    "gpt-6.1-sol": {
                        "slug": "gpt-6.1-sol",
                        "canonical": "gpt-6.1-sol",
                        "in_cny": 14.0,
                        "out_cny": 56.0,
                        "cache_cny": 1.4,
                    }
                }
            }
        ),
        encoding="utf-8",
    )


def _write_synthetic_rfq(path: Path) -> None:
    rfq_yaml = """\
title: "Synthetic E2E CLI Procurement"
models:
  - slug: "gpt-6.1-sol"
    required: true
    monthly_weight: 1.0
    monthly_input_m: 50.0
    monthly_output_m: 15.0
    monthly_cache_m: 20.0
    max_input_cny: 12.0
    max_output_cny: 50.0
    max_monthly_cny: 100.0
    protocols: ["openai", "responses"]
budget:
  monthly_cap_cny: 5000.0
  pilot_per_station_cny: 20.0
sla:
  min_uptime30d: 99.0
compliance:
  allowed_rate_grades: ["L-A", "L-B"]
  banned_channel_tags: ["official_reverse", "kiro", "welfare_free"]
  require_invoice: false
  min_domain_age_days: 90
  min_support_grade: "BASIC"
  max_min_topup_cny: 500.0
  max_price_hike_30d_pct: 20.0
portfolio:
  primary_count: 1
  hot_backup_count: 1
  overflow_count: 0
  require_heterogeneous: true
"""
    path.write_text(rfq_yaml, encoding="utf-8")


def _run_cli(args: list[str]) -> subprocess.CompletedProcess[str]:
    cmd = [sys.executable, "-m", "procurement.cli.run", *args]
    return subprocess.run(
        cmd,
        cwd=str(DEFAULT_REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )


class TestCliE2E(unittest.TestCase):
    def test_synthetic_all_offline_replay_manifest_and_leak_block(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            fake_repo = tmp_root / "fake-repo"
            runs_dir = tmp_root / "private-runs"
            rfq_path = tmp_root / "rfq.yaml"

            _write_synthetic_repo(fake_repo)
            _write_synthetic_rfq(rfq_path)

            # 1. all-offline end-to-end
            res = _run_cli(
                [
                    "--rfq",
                    str(rfq_path),
                    "--stage",
                    "all-offline",
                    "--runs-dir",
                    str(runs_dir),
                    "--repo-root",
                    str(fake_repo),
                    "--json",
                ]
            )
            self.assertEqual(res.returncode, 0, msg=f"stderr={res.stderr}\nstdout={res.stdout}")
            out = json.loads(res.stdout)
            run_id = out["run_id"]
            run_dir = Path(out["run_dir"])
            self.assertTrue(run_dir.is_dir())
            self.assertTrue(out["key_leak_check"]["passed"])
            self.assertTrue((run_dir / "manifest.json").is_file())
            self.assertTrue((run_dir / "inputs" / "frozen-bundle.json").is_file())
            self.assertTrue((run_dir / "stage-1" / "candidate-list.json").is_file())
            self.assertTrue((run_dir / "stage-2" / "dd-report.md").is_file())
            self.assertTrue((run_dir / "stage-4" / "decision-pack.md").is_file())
            self.assertTrue((run_dir / "stage-4" / "portfolio-manifest.json").is_file())
            self.assertTrue((run_dir / "stage-4" / "channel-manifest.json").is_file())
            self.assertTrue((run_dir / "gates" / "gate-2-pending.yaml").is_file())

            # Verify Stage 1 accounting identity & cluster dedup
            s1_data = json.loads((run_dir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8"))
            self.assertEqual(s1_data["input_pool_size"], 4)
            self.assertEqual(
                sum(s1_data["elimination_summary"].values()) + len(s1_data["candidates"]),
                s1_data["input_pool_size"],
            )
            shortlisted_domains = [c["domain"] for c in s1_data["candidates"]]
            self.assertEqual(set(shortlisted_domains), {"alpha.example.com", "beta.example.com"})

            # 2. --replay-stage 1 deterministic SHA-256 check
            replay_res = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--replay-stage",
                    "1",
                    "--runs-dir",
                    str(runs_dir),
                    "--repo-root",
                    str(fake_repo),
                    "--json",
                ]
            )
            self.assertEqual(replay_res.returncode, 0, msg=replay_res.stdout)
            replay_out = json.loads(replay_res.stdout)
            self.assertTrue(replay_out["match"])
            self.assertEqual(replay_out["original_sha256"], replay_out["replay_sha256"])
            self.assertEqual(
                sha256_file(run_dir / "stage-1" / "candidate-list.json"),
                sha256_file(run_dir / "stage-1" / "replay-candidate-list.json"),
            )

            # 3. --finalize-manifest clean check
            fin_res = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--finalize-manifest",
                    "--runs-dir",
                    str(runs_dir),
                    "--repo-root",
                    str(fake_repo),
                    "--json",
                ]
            )
            self.assertEqual(fin_res.returncode, 0, msg=fin_res.stdout)
            fin_out = json.loads(fin_res.stdout)
            self.assertTrue(fin_out["key_leak_check"]["passed"])

            # 4. Inject fake sk- secret and assert --finalize-manifest blocks with non-zero exit code
            (run_dir / "stage-2" / "leaked-debug.txt").write_text(
                "debug_key=sk-fakeleak1234567890abcdef\n",
                encoding="utf-8",
            )
            leak_res = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--finalize-manifest",
                    "--runs-dir",
                    str(runs_dir),
                    "--repo-root",
                    str(fake_repo),
                    "--json",
                ]
            )
            self.assertNotEqual(leak_res.returncode, 0)
            leak_out = json.loads(leak_res.stdout)
            self.assertFalse(leak_out["key_leak_check"]["passed"])
            self.assertGreaterEqual(leak_out["key_leak_check"]["findings_count"], 1)

    def test_cli_gate2_block_dry_run_bill_xray_and_feedback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            fake_repo = tmp_root / "fake-repo"
            runs_dir = tmp_root / "private-runs"
            rfq_path = tmp_root / "rfq.yaml"
            feedback_dir = tmp_root / "feedback-out"

            _write_synthetic_repo(fake_repo)
            _write_synthetic_rfq(rfq_path)

            res = _run_cli(
                [
                    "--rfq",
                    str(rfq_path),
                    "--stage",
                    "all-offline",
                    "--runs-dir",
                    str(runs_dir),
                    "--repo-root",
                    str(fake_repo),
                    "--json",
                ]
            )
            self.assertEqual(res.returncode, 0, msg=res.stdout)
            out = json.loads(res.stdout)
            run_id = out["run_id"]
            run_dir = Path(out["run_dir"])

            # Stage 3 must be blocked before Gate 2 is signed
            blocked = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--stage",
                    "3",
                    "--dry-run",
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertNotEqual(blocked.returncode, 0)
            self.assertEqual(json.loads(blocked.stdout).get("error"), "GATE_BLOCKED")

            # Sign Gate 2
            (run_dir / "gates" / "gate-2.yaml").write_text(
                "\n".join(
                    [
                        "approved: true",
                        "approver: ops-lead",
                        'approved_at: "2026-12-10T12:00:00Z"',
                        "authorized_pilot_budget_cny: 40.0",
                        "approved_domains:",
                        '  - "alpha.example.com"',
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            # Stage 3 dry-run succeeds now
            s3_dry = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--stage",
                    "3",
                    "--dry-run",
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertEqual(s3_dry.returncode, 0, msg=s3_dry.stdout)

            # Bill X-Ray tri-match reconciliation via CLI
            ev_path = tmp_root / "bill-evidence.json"
            ev_path.write_text(
                json.dumps(
                    {
                        "actual_topup_cny": 20.0,
                        "credited_usd_or_quota": 20.0,
                        "effective_fx_cny_per_usd": 1.0,
                        "pre_probe_balance_raw": 20.0,
                        "post_probe_balance_raw": 19.99,
                        "observed_usage": {
                            "prompt_tokens": 1000,
                            "completion_tokens": 200,
                            "cached_tokens": 0,
                        },
                        "quoted_rates_cny_per_m": {
                            "input": 5.6,
                            "output": 22.4,
                            "cache": 0.56,
                        },
                        "tri_match_hashes": {
                            "pre_topup_shot_sha256": "a" * 64,
                            "payment_receipt_sha256": "b" * 64,
                            "post_probe_shot_sha256": "c" * 64,
                        },
                    }
                ),
                encoding="utf-8",
            )
            bx = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--bill-xray",
                    str(ev_path),
                    "--domain",
                    "alpha.example.com",
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertEqual(bx.returncode, 0, msg=bx.stdout)
            bx_out = json.loads(bx.stdout)
            self.assertEqual(bx_out["result"]["verdict"], "PASS")

            # Export de-identified L-A feedback
            fb = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--export-feedback",
                    str(feedback_dir),
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertEqual(fb.returncode, 0, msg=fb.stdout)
            exported_path = Path(json.loads(fb.stdout)["exported_path"])
            self.assertTrue(exported_path.is_file())
            fb_doc = json.loads(exported_path.read_text(encoding="utf-8"))
            self.assertEqual(len(fb_doc["records"]), 1)
            self.assertEqual(
                set(fb_doc["records"][0].keys()),
                {"domain", "verified_topup_cny", "observed_at", "evidence_kind", "grade"},
            )

    def test_real_local_snapshot_stage0_1_2_smoke(self) -> None:
        snap_dir = DEFAULT_REPO_ROOT / "v2" / "apps" / "web" / "public" / "_internal_snap"
        if not (snap_dir / "stations.json").is_file():
            self.skipTest("_internal_snap not present in workspace")

        template_rfq = DEFAULT_REPO_ROOT / "procurement" / "templates" / "rfq-spec-template.yaml"
        self.assertTrue(template_rfq.is_file())

        with tempfile.TemporaryDirectory() as tmp:
            runs_dir = Path(tmp) / "real-smoke-runs"

            s0 = _run_cli(
                [
                    "--rfq",
                    str(template_rfq),
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertEqual(s0.returncode, 0, msg=s0.stdout)
            s0_out = json.loads(s0.stdout)
            run_id = s0_out["run_id"]
            run_dir = Path(s0_out["run_dir"])

            s1 = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--stage",
                    "1",
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertEqual(s1.returncode, 0, msg=s1.stdout)
            cand_doc = json.loads((run_dir / "stage-1" / "candidate-list.json").read_text(encoding="utf-8"))
            pool = cand_doc["input_pool_size"]
            self.assertGreater(pool, 100)
            self.assertEqual(
                sum(cand_doc["elimination_summary"].values()) + len(cand_doc["candidates"]),
                pool,
            )

            s2 = _run_cli(
                [
                    "--run-id",
                    run_id,
                    "--stage",
                    "2",
                    "--top-k",
                    "5",
                    "--runs-dir",
                    str(runs_dir),
                    "--json",
                ]
            )
            self.assertEqual(s2.returncode, 0, msg=s2.stdout)
            self.assertTrue((run_dir / "stage-2" / "dd-summary.json").is_file())
            self.assertTrue((run_dir / "stage-2" / "dd-report.md").is_file())
            self.assertTrue((run_dir / "gates" / "gate-2-pending.yaml").is_file())

    def test_gitignore_contains_procurement_runs_and_default_isolation(self) -> None:
        gitignore = (DEFAULT_REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
        lines = [line.strip() for line in gitignore.splitlines()]
        self.assertIn("procurement-runs/", lines)
        self.assertFalse(DEFAULT_RUNS_ROOT.is_relative_to(DEFAULT_REPO_ROOT))


if __name__ == "__main__":
    unittest.main()

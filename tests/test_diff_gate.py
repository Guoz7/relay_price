"""Tests for Gate 8 cross-run diff circuit breaker (tools/diff_gate.py), capture_shots autopilot & CI workflows."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import capture_shots as CS  # noqa: E402
import diff_gate as DG  # noqa: E402

VALID_WEBP = b"RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"


def _mk_state(n: int, *, prefix: str = "s", parsed: int | None = None, fails: int = 0) -> dict:
    out = {}
    for i in range(n):
        rec = {
            "consecutive_failures": fails,
            "last_success_at": f"2026-12-02T01:{i % 60:02d}:00+00:00",
            "last_pricing_http": 200,
            "last_status_http": 200,
        }
        if parsed is not None:
            rec["parsed"] = parsed
        out[f"{prefix}{i:03d}.test"] = rec
    return out


class DiffGateCircuitBreakerTests(unittest.TestCase):
    def test_pass_case_and_no_baseline_graceful_pass(self):
        base = _mk_state(60, parsed=100)
        cur = _mk_state(58, parsed=100)
        rep = DG.run_diff_gate(cur_state=cur, base_state=base, base_source="fixture")
        self.assertTrue(rep["passed"])
        self.assertEqual(rep["hard_fails"], [])
        self.assertEqual(rep["stats"]["base_stage1_active"], 60)
        self.assertEqual(rep["stats"]["cur_stage1_active"], 58)
        self.assertEqual(rep["stats"]["top50_collapsed"], 2)

        rep_nb = DG.run_diff_gate(cur_state=cur, base_state=None, base_source="none")
        self.assertTrue(rep_nb["passed"])
        self.assertTrue(any("no_baseline" in w for w in rep_nb["warnings"]))

    def test_stage1_drop_hard_fail_and_small_baseline_exemption(self):
        # 40 -> 30 active = 25% drop (> 15%) -> hard fail
        base = _mk_state(40)
        cur = _mk_state(30)
        rep = DG.run_diff_gate(cur_state=cur, base_state=base, base_source="fixture")
        self.assertFalse(rep["passed"])
        self.assertTrue(any(h.startswith("stage1_drop:") for h in rep["hard_fails"]))

        # Baseline < 20 stations -> exempt from mass-drop circuit breaker
        rep_small = DG.run_diff_gate(cur_state=_mk_state(5), base_state=_mk_state(15), base_source="fixture")
        self.assertTrue(rep_small["passed"])

    def test_top50_mass_collapse_trips_even_without_total_count_drop(self):
        base = _mk_state(60, parsed=120)
        # Ensure s000..s049 are strictly Top-50 by giving them higher model counts than s050..s059
        for i in range(50):
            base[f"s{i:03d}.test"]["parsed"] = 300
        cur = {k: dict(v) for k, v in base.items()}
        # Collapse 15 of Top-50 stations (>= 50% model loss or inactive) while adding 15 tiny replacements
        for i in range(15):
            dom = f"s{i:03d}.test"
            if i < 8:
                cur[dom]["parsed"] = 100  # 100 <= 300 * 0.5 -> collapsed
            else:
                cur[dom]["consecutive_failures"] = 5  # inactive -> collapsed
        cur.update(_mk_state(15, prefix="new", parsed=10))
        rep = DG.run_diff_gate(cur_state=cur, base_state=base, base_source="fixture")
        self.assertFalse(rep["passed"])
        self.assertFalse(any(h.startswith("stage1_drop:") for h in rep["hard_fails"]))
        self.assertTrue(any(h.startswith("top50_collapse:") for h in rep["hard_fails"]))
        self.assertEqual(rep["stats"]["top50_collapsed"], 15)

    def test_auth_required_closed_stations_do_not_poison_public_top50_or_drop_gate(self):
        base = _mk_state(60, parsed=120)
        # Add 50 newer auth-required stations that succeed locally with credentials
        auth_base = _mk_state(50, prefix="closed", parsed=200)
        for rec in auth_base.values():
            rec["last_success_at"] = "2026-12-04T11:19:00+00:00"
            rec["auth_required"] = True
        base.update(auth_base)
        # Simulate unauthenticated CI run where all 50 closed stations return HTTP 401
        cur = {k: dict(v) for k, v in base.items()}
        for d in auth_base:
            cur[d]["last_pricing_http"] = 401
            cur[d]["consecutive_failures"] = 1
        rep = DG.run_diff_gate(cur_state=cur, base_state=base, base_source="fixture")
        self.assertTrue(rep["passed"], f"Expected pass when only auth_required stations return 401: {rep['hard_fails']}")
        self.assertEqual(rep["stats"]["top50_collapsed"], 0)
        self.assertEqual(rep["stats"]["stage1_drop_pct"], 0.0)

    def test_price_scale_shift_hard_fail_and_ignores_old_runs_or_small_samples(self):
        # Latest run has 25 flagship reprices: 10 jumped >= 4x or dropped <= 0.25x (40% >= 30%) -> HARD FAIL
        changes = []
        for i in range(25):
            old_p = 10.0
            new_p = 45.0 if i < 6 else (2.0 if i < 10 else 11.0)
            ctype = "up" if new_p > old_p else "down"
            changes.append({
                "run_at": "2026-12-02T06:00:00+00:00",
                "type": ctype,
                "domain": f"r{i}.test",
                "model": "claude-sonnet-5-5" if i % 2 == 0 else "gpt-6-astra",
                "old": ["token", old_p, old_p * 5, None],
                "new": ["token", new_p, new_p * 5, None],
            })
        rep = DG.run_diff_gate(cur_state=_mk_state(30), base_state=_mk_state(30), changes=changes)
        self.assertFalse(rep["passed"])
        self.assertTrue(any(h.startswith("price_scale_shift:") for h in rep["hard_fails"]))
        self.assertEqual(rep["stats"]["flagship_repriced"], 25)
        self.assertEqual(rep["stats"]["flagship_extreme_scale"], 10)

        # Adding a newer clean run supersedes the old bad run -> PASS
        changes.append({
            "run_at": "2026-12-02T07:00:00+00:00",
            "type": "up",
            "domain": "clean.test",
            "model": "deepseek-v4.1-flash",
            "old": ["token", 1.0, 2.0, None],
            "new": ["token", 1.1, 2.2, None],
        })
        rep2 = DG.run_diff_gate(cur_state=_mk_state(30), base_state=_mk_state(30), changes=changes)
        self.assertTrue(rep2["passed"])

    def test_watchlist_surge_verdict_and_low_balance_alerts_and_cap(self):
        changes = [
            {
                "run_at": "2026-12-02T06:00:00+00:00",
                "type": "up",
                "domain": "hike.test",
                "model": "deepseek-v4.1-flash",
                "old": ["token", 1.0, 2.0, None],
                "new": ["token", 1.45, 2.9, None],  # +45% >= 30%
            },
            {
                "run_at": "2026-12-02T06:00:00+00:00",
                "type": "up",
                "domain": "smallbump.test",
                "model": "deepseek-v4.1-flash",
                "old": ["token", 1.0, 2.0, None],
                "new": ["token", 1.10, 2.2, None],  # +10% < 30% -> ignored
            },
        ]
        for i in range(45):
            changes.append({
                "run_at": "2026-12-02T06:00:00+00:00",
                "type": "removed",
                "domain": f"rem{i:02d}.test",
                "model": "gpt-5.4",
                "old": ["token", 5.0, 15.0, None],
            })
        verifs = {
            "stations": {
                "spoof.test": {"verdict": "fake", "source_name": "aiapipk", "summary": "fake tokens"},
                "ok.test": {"verdict": "authentic", "source_name": "hvoyai", "summary": "good"},
            }
        }
        probes = {
            "stations": {
                "degraded.test": {"downgrade_alert": True, "downgrade_reason": "sig tamper"},
                "broke.test": {"low_balance_alert": True, "balance_cny": 1.2, "low_balance_note": "top up"},
            }
        }
        rep = DG.run_diff_gate(
            cur_state=_mk_state(25), base_state=_mk_state(25),
            changes=changes, verifications=verifs, probes=probes,
        )
        self.assertTrue(rep["passed"])
        self.assertEqual(len(rep["resnap_domains"]), DG.RESNAP_CAP)
        # Verdict alerts are prioritized at the front of resnap_domains, followed by surge
        self.assertIn("spoof.test", rep["resnap_domains"][:3])
        self.assertIn("degraded.test", rep["resnap_domains"][:3])
        self.assertIn("hike.test", rep["resnap_domains"][:4])
        self.assertNotIn("smallbump.test", rep["resnap_domains"])
        self.assertEqual(len(rep["verdict_alerts"]), 2)
        self.assertEqual([b["domain"] for b in rep["low_balance_alerts"]], ["broke.test"])

    def test_webhook_skips_when_clean_posts_on_alert_and_never_raises(self):
        clean = DG.run_diff_gate(cur_state=_mk_state(25), base_state=_mk_state(25))
        with mock.patch("urllib.request.urlopen") as m_open:
            self.assertFalse(DG.send_webhook(clean, "https://hooks.example/secret-token"))
            self.assertFalse(m_open.called)

        alert = DG.run_diff_gate(
            cur_state=_mk_state(10), base_state=_mk_state(40),
            probes={"stations": {"low.test": {"low_balance_alert": True}}},
        )

        class _Resp:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False

        captured = {}
        def _fake_open(req, timeout=8.0):
            captured["url"] = req.full_url
            captured["body"] = json.loads(req.data.decode("utf-8"))
            captured["timeout"] = timeout
            return _Resp()

        with mock.patch("urllib.request.urlopen", side_effect=_fake_open):
            self.assertTrue(DG.send_webhook(alert, "https://hooks.example/secret-token"))
        self.assertEqual(captured["body"]["msg_type"], "text")
        self.assertIn("stage1_drop", captured["body"]["text"])
        self.assertIn("low.test", captured["body"]["content"]["text"])
        self.assertNotIn("secret-token", captured["body"]["text"])

        # Network error must return False without raising
        with mock.patch("urllib.request.urlopen", side_effect=OSError("connection refused")):
            self.assertFalse(DG.send_webhook(alert, "https://hooks.example/secret-token"))

    def test_cli_strict_exit_codes_watchlist_and_summary_md(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            base_p, cur_p = d / "base.json", d / "cur.json"
            wl_p, md_p = d / "ops" / "watchlist.json", d / "summary.md"
            base_p.write_text(json.dumps(_mk_state(30)), encoding="utf-8")
            cur_p.write_text(json.dumps(_mk_state(10)), encoding="utf-8")
            with mock.patch.dict(os.environ, {"ALERT_WEBHOOK_URL": ""}, clear=False):
                rc = DG.main([
                    "--baseline-state", str(base_p),
                    "--state", str(cur_p),
                    "--changes", str(d / "missing.json"),
                    "--verifications", str(d / "missing-v.json"),
                    "--probes", str(d / "missing-p.json"),
                    "--watchlist-out", str(wl_p),
                    "--summary-md", str(md_p),
                    "--strict",
                ])
            self.assertEqual(rc, 1)
            self.assertTrue(wl_p.is_file())
            self.assertFalse(json.loads(wl_p.read_text(encoding="utf-8"))["passed"])
            self.assertIn("BLOCKED", md_p.read_text(encoding="utf-8"))


class CaptureShotsAutopilotTests(unittest.TestCase):
    def test_load_watchlist_and_select_top_domains(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            # Missing watchlist -> []
            self.assertEqual(CS.load_watchlist_domains(d / "none.json"), [])
            wl = d / "watchlist.json"
            wl.write_text(json.dumps({"resnap_domains": ["Bad.Com", "bad.com", "good.ai", "not-a-domain"]}), encoding="utf-8")
            self.assertEqual(CS.load_watchlist_domains(wl), ["bad.com", "good.ai"])

            # State with 1 live pilot, 1 dead pilot, 2 live non-pilots, 1 closed 403
            st_p = d / "stations-state.json"
            st_p.write_text(json.dumps({
                "pilot-ok.com": {"consecutive_failures": 0, "last_success_at": "2026-12-02T01:00:00Z", "last_pricing_http": 200},
                "pilot-dead.com": {"consecutive_failures": 5, "last_success_at": "2026-11-01T00:00:00Z", "last_pricing_http": 500},
                "top-scored.ai": {"consecutive_failures": 0, "last_success_at": "2026-12-02T01:00:00Z", "last_pricing_http": 200},
                "mid-scored.ai": {"consecutive_failures": 0, "last_success_at": "2026-12-02T01:00:00Z", "last_pricing_http": 200},
                "closed.ai": {"consecutive_failures": 1, "last_success_at": None, "last_pricing_http": 403},
            }), encoding="utf-8")
            idx_p = d / "station-index.json"
            idx_p.write_text(json.dumps({
                "rows": [
                    {"d": "mid-scored.ai", "sc": 68.0, "mc": 50},
                    {"d": "top-scored.ai", "sc": 74.0, "mc": 200},
                    {"d": "closed.ai", "sc": 90.0, "mc": 300},
                ]
            }), encoding="utf-8")
            picked = CS.select_top_domains(
                4,
                state_path=st_p,
                station_index_path=idx_p,
                pilot_domains=("pilot-ok.com", "pilot-dead.com"),
            )
            self.assertEqual(picked, ["pilot-ok.com", "top-scored.ai", "mid-scored.ai"])

            # Fallback without station-index.json still returns live stations from state
            picked2 = CS.select_top_domains(
                3,
                state_path=st_p,
                station_index_path=d / "missing-idx.json",
                pilot_domains=("pilot-ok.com",),
            )
            self.assertEqual(picked2[0], "pilot-ok.com")
            self.assertEqual(len(picked2), 3)
            self.assertNotIn("closed.ai", picked2)
            self.assertNotIn("pilot-dead.com", picked2)

    def test_launch_browser_linux_and_windows_fallback(self):
        calls = []
        class _FakeChromium:
            def __init__(self, fail_edge=False):
                self.fail_edge = fail_edge
            def launch(self, **kwargs):
                calls.append(kwargs)
                if self.fail_edge and kwargs.get("channel") == "msedge":
                    raise RuntimeError("msedge not installed")
                return kwargs

        class _FakeP:
            def __init__(self, fail_edge=False):
                self.chromium = _FakeChromium(fail_edge)

        # Linux: bundled Chromium directly (never tries msedge)
        calls.clear()
        CS._launch_browser(_FakeP(), platform="linux")
        self.assertEqual(calls, [{"headless": True}])

        # Windows with Edge missing: tries msedge, falls back cleanly to bundled Chromium
        calls.clear()
        CS._launch_browser(_FakeP(fail_edge=True), platform="win32")
        self.assertEqual(calls, [{"channel": "msedge", "headless": True}, {"headless": True}])

    def test_upload_r2_and_enforce_max_local_shots(self):
        with tempfile.TemporaryDirectory() as td:
            shots_dir = Path(td)
            for dom in ("p1.com", "w1.com", "extra1.com", "extra2.com"):
                (shots_dir / dom).mkdir()
                (shots_dir / dom / "pricing.webp").write_bytes(VALID_WEBP)

            cmds = []
            def _runner(cmd, **kw):
                cmds.append(cmd)
                return mock.Mock(returncode=0)

            ok, errs = CS.upload_shots_to_r2(["p1.com/pricing.webp", "../evil.webp"], "relay-shots", shots_dir=shots_dir, runner=_runner)
            self.assertEqual((ok, errs), (1, []))
            self.assertEqual(cmds[0][:6], ["npx", "--yes", "wrangler", "r2", "object", "put"])
            self.assertIn("relay-shots/p1.com/pricing.webp", cmds[0])
            self.assertIn("--remote", cmds[0])

            # Invalid bucket rejected
            self.assertEqual(CS.upload_shots_to_r2(["p1.com/pricing.webp"], "BAD BUCKET!", shots_dir=shots_dir, runner=_runner)[0], 0)

            # Local shot cap keeps watchlist + newest and prunes excess files + manifest entries
            man = {
                "stations": {
                    "w1.com": {"captured_at": "2026-12-01T00:00:00Z", "shots": [{"file": "w1.com/pricing.webp"}], "announcements": [], "notice_excerpt": ""},
                    "extra1.com": {"captured_at": "2026-12-02T05:00:00Z", "shots": [{"file": "extra1.com/pricing.webp"}], "announcements": [], "notice_excerpt": ""},
                    "extra2.com": {"captured_at": "2026-12-01T00:00:00Z", "shots": [{"file": "extra2.com/pricing.webp"}], "announcements": [{"title": "keep"}], "notice_excerpt": ""},
                }
            }
            pruned = CS.enforce_max_local_shots(man, 2, priority_domains=["w1.com"], shots_dir=shots_dir)
            self.assertEqual(pruned, 1)
            self.assertTrue((shots_dir / "w1.com" / "pricing.webp").is_file())
            self.assertTrue((shots_dir / "extra1.com" / "pricing.webp").is_file())
            self.assertFalse((shots_dir / "extra2.com" / "pricing.webp").exists())
            self.assertEqual(man["stations"]["extra2.com"]["shots"], [])


class WorkflowYamlSanityTests(unittest.TestCase):
    def _read(self, name: str) -> str:
        txt = (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")
        self.assertNotIn("\t", txt, f"{name} must not contain tabs")
        self.assertIn("on:", txt)
        self.assertIn("jobs:", txt)
        return txt

    def test_daily_and_hourly_refresh_wire_gate8_before_commit_and_deploy(self):
        daily = self._read("daily-refresh.yml")
        self.assertIn("python tools/verifications.py import-probes || true", daily)
        self.assertLess(daily.index("verifications.py sync-external"), daily.index("verifications.py import-probes"))
        self.assertIn("python tools/diff_gate.py --baseline-git-ref HEAD --strict", daily)
        self.assertIn("ALERT_WEBHOOK_URL: ${{ secrets.ALERT_WEBHOOK_URL }}", daily)
        self.assertLess(daily.index("audit_data.py --strict"), daily.index("diff_gate.py --baseline-git-ref HEAD --strict"))
        self.assertLess(daily.index("diff_gate.py --baseline-git-ref HEAD --strict"), daily.index("git commit"))
        self.assertLess(daily.index("git commit"), daily.index("wrangler pages deploy"))
        self.assertIn("data/ops/watchlist.json", daily)

        hourly = self._read("hourly-hot-refresh.yml")
        self.assertIn("python tools/diff_gate.py --baseline-git-ref HEAD --strict", hourly)
        self.assertIn("ALERT_WEBHOOK_URL: ${{ secrets.ALERT_WEBHOOK_URL }}", hourly)
        self.assertLess(hourly.index("refresh.py fetch --top 150"), hourly.index("diff_gate.py --baseline-git-ref HEAD --strict"))
        self.assertLess(hourly.index("diff_gate.py --baseline-git-ref HEAD --strict"), hourly.index("wrangler pages deploy"))

    def test_daily_shots_workflow_structure(self):
        shots = self._read("daily-shots.yml")
        self.assertIn('cron: "20 19 * * *"', shots)
        self.assertIn("workflow_dispatch:", shots)
        self.assertIn("playwright install chromium", shots)
        self.assertIn("--from-watchlist data/ops/watchlist.json", shots)
        self.assertIn("--upload-r2-bucket", shots)
        self.assertIn("--max-local-shots 30", shots)


if __name__ == "__main__":
    unittest.main()

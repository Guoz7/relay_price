"""Unit tests for daily rotating Baidu SEO URL push automation."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from datetime import date
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import push_baidu_seo as PBS  # noqa: E402
import push_urls as PU  # noqa: E402


def _make_sitemap_xml(urls: list[tuple[str, float]]) -> str:
    items = [
        f"<url><loc>{loc}</loc><priority>{prio:.2f}</priority></url>"
        for loc, prio in urls
    ]
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(items)
        + "\n</urlset>\n"
    )


class _FakeHTTPResponse:
    def __init__(self, body: str, status: int = 200) -> None:
        self._body = body.encode("utf-8")
        self.status = status

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> _FakeHTTPResponse:
        return self

    def __exit__(self, exc_type, exc, tb) -> bool:
        return False


def _build_25_url_sitemap(site: str = "https://agentied.work") -> list[str]:
    """Return 15 unique `/model/*` URLs; combined with 10 PRIORITY_PATHS -> pool size 25."""
    return [f"{site}/model/model-{i:02d}" for i in range(1, 16)]


class PushBaiduSeoRotationTests(unittest.TestCase):
    def test_deterministic_rotation_days_0_1_2_and_wrap_around(self) -> None:
        site = "https://agentied.work"
        sitemap_urls = _build_25_url_sitemap(site)
        expected_pool = [f"{site}{p}" for p in PBS.PRIORITY_PATHS] + sitemap_urls
        self.assertEqual(len(expected_pool), 25)

        day0 = PBS.build_rotating_url_batch(site, sitemap_urls, limit=10, target_date=date(2026, 12, 23))
        self.assertEqual(day0["day_index"], 0)
        self.assertEqual(day0["pool_size"], 25)
        self.assertEqual(day0["start_offset"], 0)
        self.assertEqual(day0["next_offset"], 10)
        self.assertFalse(day0["wrapped"])
        self.assertEqual(day0["urls"], expected_pool[0:10])

        day1 = PBS.build_rotating_url_batch(site, sitemap_urls, limit=10, target_date=date(2026, 12, 24))
        self.assertEqual(day1["day_index"], 1)
        self.assertEqual(day1["start_offset"], 10)
        self.assertEqual(day1["next_offset"], 20)
        self.assertFalse(day1["wrapped"])
        self.assertEqual(day1["urls"], expected_pool[10:20])
        self.assertTrue(set(day0["urls"]).isdisjoint(set(day1["urls"])))

        day2 = PBS.build_rotating_url_batch(site, sitemap_urls, limit=10, target_date=date(2026, 12, 25))
        self.assertEqual(day2["day_index"], 2)
        self.assertEqual(day2["start_offset"], 20)
        self.assertEqual(day2["next_offset"], 5)
        self.assertTrue(day2["wrapped"])
        self.assertEqual(day2["urls"], expected_pool[20:25] + expected_pool[0:5])
        self.assertEqual(len(day2["urls"]), len(set(day2["urls"])))

        # Day 3 picks up seamlessly where Day 2 wrapped
        day3 = PBS.build_rotating_url_batch(site, sitemap_urls, limit=10, target_date=date(2026, 12, 26))
        self.assertEqual(day3["day_index"], 3)
        self.assertEqual(day3["start_offset"], 5)
        self.assertEqual(day3["next_offset"], 15)
        self.assertFalse(day3["wrapped"])
        self.assertEqual(day3["urls"], expected_pool[5:15])

    def test_offset_override_and_wrap_modulo(self) -> None:
        site = "https://agentied.work"
        sitemap_urls = _build_25_url_sitemap(site)
        expected_pool = [f"{site}{p}" for p in PBS.PRIORITY_PATHS] + sitemap_urls

        batch = PBS.build_rotating_url_batch(
            site,
            sitemap_urls,
            limit=10,
            target_date=date(2026, 12, 23),
            offset=23,
        )
        self.assertEqual(batch["start_offset"], 23)
        self.assertEqual(batch["next_offset"], 8)
        self.assertTrue(batch["wrapped"])
        self.assertEqual(batch["urls"], expected_pool[23:25] + expected_pool[0:8])

        batch_mod = PBS.build_rotating_url_batch(
            site,
            sitemap_urls,
            limit=10,
            target_date=date(2026, 12, 23),
            offset=48,  # 48 % 25 == 23
        )
        self.assertEqual(batch_mod["urls"], batch["urls"])

    def test_small_pool_n_less_than_limit_returns_all_without_duplicates(self) -> None:
        site = "https://agentied.work"
        sitemap_urls = [f"{site}/model/only-one", f"{site}/model/only-two"]
        # 10 priority paths + 2 models = 12 < limit=20
        for d in (date(2026, 12, 23), date(2026, 12, 24), date(2026, 12, 25)):
            batch = PBS.build_rotating_url_batch(site, sitemap_urls, limit=20, target_date=d)
            self.assertEqual(batch["pool_size"], 12)
            self.assertEqual(len(batch["urls"]), 12)
            self.assertEqual(len(batch["urls"]), len(set(batch["urls"])))
            self.assertFalse(batch["wrapped"])
            self.assertEqual(batch["start_offset"], 0)
            self.assertEqual(batch["next_offset"], 0)

    def test_deduplication_and_priority_pool_ordering(self) -> None:
        site = "https://agentied.work"
        xml_text = _make_sitemap_xml(
            [
                (f"{site}/", 1.0),
                (f"{site}/stations", 0.9),
                (f"{site}/model/b-model", 0.7),
                (f"{site}/model/a-model", 0.95),
                (f"{site}/model/a-model", 0.95),  # duplicate
                (f"{site}/guide/setup", 0.8),
                (f"{site}/guide/setup", 0.6),  # duplicate
                ("https://other.example/model/evil", 1.0),  # off-site must be dropped
            ]
        )
        parsed = PBS.parse_sitemap_xml(xml_text, site)
        self.assertNotIn("https://other.example/model/evil", parsed)

        pool = PBS.build_url_pool(site, parsed)
        self.assertEqual(len(pool), len(set(pool)))
        # Core priority paths come first
        self.assertEqual(pool[: len(PBS.PRIORITY_PATHS)], [f"{site}{p}" for p in PBS.PRIORITY_PATHS])
        # Models come before non-model sitemap pages, sorted by priority DESC
        tail = pool[len(PBS.PRIORITY_PATHS) :]
        self.assertEqual(
            tail,
            [
                f"{site}/model/a-model",
                f"{site}/model/b-model",
                f"{site}/guide/setup",
            ],
        )


class PushBaiduSeoStateAndResilienceTests(unittest.TestCase):
    def _write_temp_sitemap(self, tmpdir: str, site: str = "https://agentied.work") -> Path:
        entries = [(f"{site}{p}", 0.9) for p in PBS.PRIORITY_PATHS]
        entries += [(u, 0.8) for u in _build_25_url_sitemap(site)]
        sm_path = Path(tmpdir) / "sitemap.xml"
        sm_path.write_text(_make_sitemap_xml(entries), encoding="utf-8")
        return sm_path

    def _run_main_capture(self, argv: list[str]) -> tuple[int, str, str]:
        out_buf = io.StringIO()
        err_buf = io.StringIO()
        with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
            rc = PBS.main(argv)
        return rc, out_buf.getvalue(), err_buf.getvalue()

    def test_state_file_not_mutated_on_dry_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            sm_path = self._write_temp_sitemap(tmpdir)
            state_path = Path(tmpdir) / "state.json"

            # Case 1: state file does not exist -> stays nonexistent
            rc, stdout, _ = self._run_main_capture(
                [
                    "--site",
                    "https://agentied.work",
                    "--sitemap-file",
                    str(sm_path),
                    "--rotate-daily",
                    "--date",
                    "2026-12-23",
                    "--limit",
                    "10",
                    "--state-file",
                    str(state_path),
                    "--dry-run",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertFalse(state_path.exists())
            data = json.loads(stdout)
            self.assertTrue(data["dry_run"])
            self.assertFalse(data["state_updated"])

            # Case 2: pre-existing state file -> byte-for-byte unchanged
            initial_state = {
                "last_date": "2026-12-23",
                "next_offset": 10,
                "last_pushed_count": 10,
                "last_remain": 0,
                "last_urls": ["https://agentied.work/"],
            }
            initial_text = json.dumps(initial_state, indent=2) + "\n"
            state_path.write_text(initial_text, encoding="utf-8")

            rc2, stdout2, _ = self._run_main_capture(
                [
                    "--site",
                    "https://agentied.work",
                    "--sitemap-file",
                    str(sm_path),
                    "--rotate-daily",
                    "--date",
                    "2026-12-24",
                    "--limit",
                    "10",
                    "--state-file",
                    str(state_path),
                    "--dry-run",
                ]
            )
            self.assertEqual(rc2, 0)
            self.assertEqual(state_path.read_text(encoding="utf-8"), initial_text)
            data2 = json.loads(stdout2)
            self.assertEqual(data2["start_offset"], 10)
            self.assertFalse(data2["state_updated"])

    def test_state_file_not_mutated_on_failure_or_zero_success(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            sm_path = self._write_temp_sitemap(tmpdir)
            state_path = Path(tmpdir) / "state.json"

            err_400 = urllib.error.HTTPError(
                url="http://data.zz.baidu.com/urls?site=https://agentied.work&token=FAKE_FAIL_TOKEN",
                code=400,
                msg="Bad Request",
                hdrs={},
                fp=io.BytesIO(b'{"error":400,"message":"over quota"}'),
            )
            with mock.patch("urllib.request.urlopen", side_effect=err_400) as m_open:
                rc, stdout, _ = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--date",
                        "2026-12-23",
                        "--limit",
                        "15",
                        "--state-file",
                        str(state_path),
                        "--token",
                        "FAKE_FAIL_TOKEN",
                    ]
                )
            self.assertEqual(rc, 1)
            self.assertEqual(m_open.call_count, 1, "Must NOT spam retries on HTTP 400 over quota")
            self.assertFalse(state_path.exists())
            parsed = json.loads(stdout)
            self.assertFalse(parsed["ok"])
            self.assertTrue(parsed["over_quota"])
            self.assertEqual(parsed["recommended_limit"], 10)
            self.assertIn("hint", parsed)
            self.assertFalse(parsed["state_updated"])

            # Also verify HTTP 200 with success=0 does NOT mutate state
            zero_resp = _FakeHTTPResponse('{"remain": 0, "success": 0}', status=200)
            with mock.patch("urllib.request.urlopen", return_value=zero_resp):
                rc2, stdout2, _ = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--date",
                        "2026-12-23",
                        "--limit",
                        "10",
                        "--state-file",
                        str(state_path),
                        "--token",
                        "FAKE_ZERO_TOKEN",
                    ]
                )
            self.assertEqual(rc2, 0)
            self.assertFalse(state_path.exists())
            parsed2 = json.loads(stdout2)
            self.assertFalse(parsed2["state_updated"])

    def test_state_file_advances_on_mocked_success(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            sm_path = self._write_temp_sitemap(tmpdir)
            state_path = Path(tmpdir) / "nested" / "state.json"

            # Day 0 push succeeds: offset 0 -> 10
            resp0 = _FakeHTTPResponse('{"remain": 0, "success": 10}', status=200)
            with mock.patch("urllib.request.urlopen", return_value=resp0):
                rc0, stdout0, _ = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--date",
                        "2026-12-23",
                        "--limit",
                        "10",
                        "--state-file",
                        str(state_path),
                        "--token",
                        "FAKE_OK_TOKEN",
                    ]
                )
            self.assertEqual(rc0, 0)
            out0 = json.loads(stdout0)
            self.assertTrue(out0["ok"])
            self.assertTrue(out0["state_updated"])
            st0 = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(
                set(st0.keys()),
                {"last_date", "next_offset", "last_pushed_count", "last_remain", "last_urls"},
            )
            self.assertEqual(st0["last_date"], "2026-12-23")
            self.assertEqual(st0["next_offset"], 10)
            self.assertEqual(st0["last_pushed_count"], 10)
            self.assertEqual(st0["last_remain"], 0)
            self.assertEqual(len(st0["last_urls"]), 10)

            # Day 1 push succeeds: offset 10 -> 20
            resp1 = _FakeHTTPResponse('{"remain": 0, "success": 10}', status=200)
            with mock.patch("urllib.request.urlopen", return_value=resp1):
                rc1, stdout1, _ = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--date",
                        "2026-12-24",
                        "--limit",
                        "10",
                        "--state-file",
                        str(state_path),
                        "--token",
                        "FAKE_OK_TOKEN",
                    ]
                )
            self.assertEqual(rc1, 0)
            out1 = json.loads(stdout1)
            self.assertEqual(out1["start_offset"], 10)
            self.assertEqual(out1["next_offset"], 20)
            st1 = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(st1["last_date"], "2026-12-24")
            self.assertEqual(st1["next_offset"], 20)
            self.assertTrue(set(st0["last_urls"]).isdisjoint(set(st1["last_urls"])))

            # Day 2 push wraps around 25: offset 20 -> 5
            resp2 = _FakeHTTPResponse('{"remain": 0, "success": 10}', status=200)
            with mock.patch("urllib.request.urlopen", return_value=resp2):
                rc2, _, _ = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--date",
                        "2026-12-25",
                        "--limit",
                        "10",
                        "--state-file",
                        str(state_path),
                        "--token",
                        "FAKE_OK_TOKEN",
                    ]
                )
            self.assertEqual(rc2, 0)
            st2 = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(st2["next_offset"], 5)

    def test_token_redaction_in_json_output_and_errors(self) -> None:
        fake_secret = "FAKE_SECRET_TOKEN_XYZ_98765"
        with tempfile.TemporaryDirectory() as tmpdir:
            sm_path = self._write_temp_sitemap(tmpdir)

            # 1) Dry-run with --token
            rc_dry, out_dry, err_dry = self._run_main_capture(
                [
                    "--site",
                    "https://agentied.work",
                    "--sitemap-file",
                    str(sm_path),
                    "--rotate-daily",
                    "--limit",
                    "10",
                    "--token",
                    fake_secret,
                    "--dry-run",
                ]
            )
            self.assertEqual(rc_dry, 0)
            self.assertNotIn(fake_secret, out_dry)
            self.assertNotIn(fake_secret, err_dry)
            self.assertIn("token=***", out_dry)

            # 2) URLError containing raw URL with secret token
            url_err = urllib.error.URLError(
                f"Failed POST http://data.zz.baidu.com/urls?site=https://agentied.work&token={fake_secret}"
            )
            with mock.patch("urllib.request.urlopen", side_effect=url_err):
                rc_err, out_err, err_err = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--limit",
                        "10",
                        "--token",
                        fake_secret,
                    ]
                )
            self.assertEqual(rc_err, 1)
            self.assertNotIn(fake_secret, out_err)
            self.assertNotIn(fake_secret, err_err)
            parsed_err = json.loads(out_err)
            self.assertIn("token=***", parsed_err["error"])

            # 3) HTTPError echoing token in body
            http_err = urllib.error.HTTPError(
                url=f"http://data.zz.baidu.com/urls?site=https://agentied.work&token={fake_secret}",
                code=401,
                msg="Unauthorized",
                hdrs={},
                fp=io.BytesIO(f'{{"error":401,"message":"bad token {fake_secret}"}}'.encode("utf-8")),
            )
            with mock.patch("urllib.request.urlopen", side_effect=http_err):
                rc_http, out_http, err_http = self._run_main_capture(
                    [
                        "--site",
                        "https://agentied.work",
                        "--sitemap-file",
                        str(sm_path),
                        "--rotate-daily",
                        "--limit",
                        "10",
                        "--token",
                        fake_secret,
                    ]
                )
            self.assertEqual(rc_http, 1)
            self.assertNotIn(fake_secret, out_http)
            self.assertNotIn(fake_secret, err_http)
            self.assertIn("***", out_http)


class PushUrlsDelegationTests(unittest.TestCase):
    def test_push_urls_dry_run_delegates_to_push_baidu_seo(self) -> None:
        site = "https://agentied.work"
        entries = [(f"{site}{p}", 0.9) for p in PBS.PRIORITY_PATHS]
        entries += [(u, 0.8) for u in _build_25_url_sitemap(site)]

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_dist = Path(tmpdir)
            sm_path = tmp_dist / "sitemap.xml"
            sm_path.write_text(_make_sitemap_xml(entries), encoding="utf-8")

            out_buf = io.StringIO()
            with (
                mock.patch.object(PU, "DIST", tmp_dist),
                contextlib.redirect_stdout(out_buf),
            ):
                rc = PU.main(
                    [
                        "--all",
                        "--rotate-daily",
                        "--date",
                        "2026-12-24",
                        "--baidu-limit",
                        "10",
                        "--indexnow-limit",
                        "15",
                        "--baidu-token",
                        "FAKE_DELEGATED_SECRET",
                        "--dry-run",
                    ]
                )
            self.assertEqual(rc, 0)
            raw_out = out_buf.getvalue()
            self.assertNotIn("FAKE_DELEGATED_SECRET", raw_out)
            results = json.loads(raw_out)
            self.assertEqual(len(results), 2)

            idx_res = next(r for r in results if r["engine"] == "indexnow")
            self.assertTrue(idx_res["dry_run"])
            self.assertEqual(idx_res["count"], 15)

            bd_res = next(r for r in results if r["engine"] == "baidu")
            self.assertTrue(bd_res["dry_run"])
            self.assertTrue(bd_res["rotate_daily"])
            self.assertEqual(bd_res["date"], "2026-12-24")
            self.assertEqual(bd_res["day_index"], 1)
            self.assertEqual(bd_res["start_offset"], 10)
            self.assertEqual(bd_res["count"], 10)
            self.assertEqual(len(bd_res["urls"]), 10)
            self.assertEqual(bd_res["urls"][0], f"{site}/model/model-01")
            self.assertIn("token=***", bd_res["endpoint"])

    def test_push_urls_live_baidu_delegates_to_push_to_baidu(self) -> None:
        site = "https://agentied.work"
        entries = [(f"{site}{p}", 0.9) for p in PBS.PRIORITY_PATHS]
        entries += [(u, 0.8) for u in _build_25_url_sitemap(site)]
        fake_token = "FAKE_LIVE_DELEGATE_TOKEN"

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_dist = Path(tmpdir)
            sm_path = tmp_dist / "sitemap.xml"
            sm_path.write_text(_make_sitemap_xml(entries), encoding="utf-8")

            fake_resp = {
                "ok": True,
                "status": 200,
                "endpoint": f"{PBS.BAIDU_PUSH_API_BASE}?site={site}&token=***",
                "submitted": 10,
                "remain": 0,
                "success": 10,
                "not_same_site": [],
                "not_valid": [],
            }
            out_buf = io.StringIO()
            with (
                mock.patch.object(PU, "DIST", tmp_dist),
                mock.patch.object(PU, "push_to_baidu", return_value=fake_resp) as m_push,
                contextlib.redirect_stdout(out_buf),
            ):
                rc = PU.main(
                    [
                        "--baidu",
                        "--rotate-daily",
                        "--date",
                        "2026-12-24",
                        "--baidu-token",
                        fake_token,
                    ]
                )
            self.assertEqual(rc, 0)
            self.assertEqual(m_push.call_count, 1)
            called_site, called_token, called_urls = m_push.call_args.args
            self.assertEqual(called_site, site)
            self.assertEqual(called_token, fake_token)
            self.assertEqual(len(called_urls), 10)  # default --baidu-limit is 10
            self.assertTrue(m_push.call_args.kwargs.get("auto_downsize"))

            raw_out = out_buf.getvalue()
            self.assertNotIn(fake_token, raw_out)
            results = json.loads(raw_out)
            self.assertEqual(len(results), 1)
            self.assertEqual(results[0]["engine"], "baidu")
            self.assertTrue(results[0]["ok"])
            self.assertEqual(results[0]["success"], 10)


class WorkflowConfigurationTests(unittest.TestCase):
    def test_baidu_workflow_and_daily_refresh_wiring(self) -> None:
        baidu_wf = (ROOT / ".github" / "workflows" / "baidu-seo-push.yml").read_text(encoding="utf-8")
        self.assertNotIn("\t", baidu_wf)
        self.assertIn('cron: "15 1 * * *"', baidu_wf)
        self.assertIn("--rotate-daily", baidu_wf)
        self.assertIn("secrets.BAIDU_PUSH_TOKEN", baidu_wf)
        self.assertIn("GITHUB_STEP_SUMMARY", baidu_wf)

        daily_wf = (ROOT / ".github" / "workflows" / "daily-refresh.yml").read_text(encoding="utf-8")
        self.assertNotIn("\t", daily_wf)
        self.assertIn("python tools/push_urls.py --indexnow --indexnow-limit 300 || true", daily_wf)
        self.assertNotIn("python tools/push_urls.py --all --limit 50", daily_wf)


if __name__ == "__main__":
    unittest.main()

"""Offline unit tests for tools/run_standard_pipeline.py (Sprint #10 standard data factory).

Every test builds an isolated temporary repository root; no production data,
network, snapshot or repository file is read or written by the tests.
"""
from __future__ import annotations

import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import collect_postlogin_telemetry as CPT  # noqa: E402
import run_standard_pipeline as RSP  # noqa: E402

SNAP_REL = Path("v2/apps/web/public/_internal_snap")


def _write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def _benchmark_doc(aa_open_weights: int = 47, total_models: int = 390) -> dict:
    return {
        "updated_at": "2026-12-09T19:10:54Z",
        "counts": {
            "total_models": total_models,
            "aa_scored": 97,
            "aa_open_weights": aa_open_weights,
            "vals_scored": 38,
            "or_perf": 188,
            "or_spend_ranked": 93,
            "livebench": 28,
            "swebench_verified": 62,
            "aider_polyglot": 48,
        },
        "models": {},
        "leaderboards": {},
    }


def make_fixture(
    root: Path,
    *,
    evidence_rows: int = 8100,
    min_topup_rows: int = 950,
    signup_bonus_rows: int = 1050,
    stability_rows: int | None = None,
    aa_open_weights: int = 47,
    model_traffic_models: int | None = 15618,
) -> None:
    """Create a healthy, minimal repository fixture satisfying all five gates."""
    root = Path(root)
    snap = root / SNAP_REL
    ops = root / "data/ops"
    verifications = root / "data/verifications"
    for directory in (snap, ops, verifications, root / "tools"):
        directory.mkdir(parents=True, exist_ok=True)

    _write_json(
        snap / "core.json",
        {
            "schema": 1,
            "dataVersion": "20261220T082940Z",
            "updatedAt": "2026-12-20T08:20:22Z",
            "corpus": {"pricedStations": 8787},
        },
    )

    rows: dict[str, list] = {}
    for index in range(evidence_rows):
        row = [None] * 29
        row[1] = "2026-12-20T15:00:00Z"
        row[2] = "OPEN"
        if index < min_topup_rows:
            row[0] = 5.0
        if index < signup_bonus_rows:
            row[27] = [0.5, None, None, "2026-12-20T14:29:28Z"]
        if stability_rows is None or index < stability_rows:
            row[28] = [100.0, 2, 2, 200, False]
        rows[f"s{index:05d}.example"] = row
    _write_json(
        snap / "evidence-stations.json",
        {"schema": 3, "updatedAt": "2026-12-20T15:17:29Z", "trackedModels": [], "s": rows},
    )
    _write_json(
        snap / "public-telemetry.json",
        {
            "schema": 1,
            "generatedAt": "2026-12-20T14:55:14Z",
            "count": 5618,
            "byDomain": {},
        },
    )
    if model_traffic_models is not None:
        _write_json(
            snap / "model-traffic.json",
            {
                "schema": "model_traffic_v1",
                "generatedAt": "2026-12-20T17:01:55Z",
                "stats": {"totalModels": model_traffic_models},
                "bySlug": {},
            },
        )

    _write_json(
        ops / "signup-bonus-facts.json",
        {
            "schema": "signup_bonus_facts_v1",
            "generated_at": "2026-12-20T14:55:14Z",
            "stats": {"total_stations": 1782, "observed_count": 985},
            "stations": {"a.example": {"observed_usd": 0.5}},
        },
    )
    _write_json(
        ops / "overall-stability-facts.json",
        {
            "schema": "overall_stability_facts_v1",
            "generated_at": "2026-12-20T14:55:14Z",
            "stats": {"total_stations": 9884},
            "stations": {"a.example": {"uptime30d": 100.0}},
        },
    )
    _write_json(
        ops / "public-telemetry-facts.json",
        {
            "schema": 1,
            "generatedAt": "2026-12-20T14:55:14Z",
            "count": 5618,
            "byDomain": {},
        },
    )
    _write_json(
        ops / "postlogin-l1-l2-facts.json",
        {
            "schema": 1,
            "generated_at": "2026-12-20T14:55:14Z",
            "stats": {"total": 7769},
            "stations": {},
        },
    )
    _write_json(
        ops / "rate-topup-facts.json",
        {
            "schema": 1,
            "generated_at": "2026-12-20T07:24:32Z",
            "stats": {"emitted_stations": 5395},
            "stations": {},
        },
    )
    _write_json(root / "data/postlogin-l1.json", {"stations": {}})
    (verifications / "events.jsonl").write_text(
        '{"event_id":"e1","domain":"a.example","verdict":"authentic"}\n', encoding="utf-8"
    )
    _write_json(
        verifications / "latest.json",
        {
            "reduced_at": "2026-12-20T15:18:39+00:00",
            "verified_stations": 952,
            "stations": {"a.example": {}},
        },
    )
    _write_json(
        root / "data/status-pages.json",
        {
            "generated_at": "2026-12-20T14:56:22Z",
            "station_count": 865,
            "stations": {"a.example": {}},
        },
    )
    _write_json(
        root / "data/intel.json",
        {
            "a.example": {"root": "a.example"},
            "b.example": {"root": "b.example", "tranco_rank": 10},
        },
    )
    _write_json(root / "data/model-benchmarks.json", _benchmark_doc(aa_open_weights=aa_open_weights))


class StandardPipelineTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        make_fixture(self.root)
        self._saved_root = RSP.ROOT
        RSP.ROOT = self.root

    def tearDown(self) -> None:
        RSP.ROOT = self._saved_root
        self._tmp.cleanup()

    # -- helpers ---------------------------------------------------------

    def _guards(self) -> tuple[dict[str, dict], list[dict]]:
        ordered = RSP.run_gates(self.root)
        return {guard["name"]: guard for guard in ordered}, ordered

    def _run_main(self, argv: list[str]) -> tuple[int, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = RSP.main(argv)
        return code, stdout.getvalue()

    def _write_fake_tool(self, rel: str, body: str) -> None:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body, encoding="utf-8")

    def _install_fake_tools(self, *, benchmarks_doc: dict | None = None) -> None:
        benchmarks_doc = benchmarks_doc if benchmarks_doc is not None else _benchmark_doc()
        self._write_fake_tool(
            "tools/verifications.py",
            "import json, sys\n"
            "from pathlib import Path\n"
            "with Path('stage-log.jsonl').open('a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps({'tool': 'verifications', 'args': sys.argv[1:]}) + '\\n')\n",
        )
        self._write_fake_tool(
            "tools/harvest_external_monitors.py",
            "import json, sys\n"
            "from pathlib import Path\n"
            "with Path('stage-log.jsonl').open('a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps({'tool': 'harvest', 'args': sys.argv[1:]}) + '\\n')\n",
        )
        self._write_fake_tool(
            "tools/model_benchmarks.py",
            "import json, sys\n"
            "from pathlib import Path\n"
            f"doc = json.loads({json.dumps(benchmarks_doc)!r})\n"
            "Path('data/model-benchmarks.json').write_text(json.dumps(doc), encoding='utf-8')\n"
            "with Path('stage-log.jsonl').open('a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps({'tool': 'model_benchmarks', 'args': sys.argv[1:]}) + '\\n')\n",
        )
        self._write_fake_tool(
            "tools/build_model_traffic.py",
            "import json, sys\n"
            "from pathlib import Path\n"
            "out = Path('v2/apps/web/public/_internal_snap/model-traffic.json')\n"
            "out.write_text(json.dumps({'schema': 'model_traffic_v1', "
            "'generatedAt': '2026-12-20T17:01:55Z', "
            "'stats': {'totalModels': 15618}, 'bySlug': {}}), encoding='utf-8')\n"
            "with Path('stage-log.jsonl').open('a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps({'tool': 'build_model_traffic', 'args': sys.argv[1:]}) + '\\n')\n",
        )
        self._write_fake_tool(
            "v2/scripts/build_model_evidence.py",
            "import json, sys\n"
            "from pathlib import Path\n"
            "with Path('stage-log.jsonl').open('a', encoding='utf-8') as fh:\n"
            "    fh.write(json.dumps({'tool': 'build_model_evidence', 'args': sys.argv[1:]}) + '\\n')\n",
        )

    def _stage_log(self) -> list[tuple[str, list[str]]]:
        path = self.root / "stage-log.jsonl"
        if not path.exists():
            return []
        lines = [line for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
        return [(entry["tool"], entry["args"]) for entry in (json.loads(line) for line in lines)]

    # -- all five gates pass --------------------------------------------

    def test_all_five_gates_pass_on_healthy_fixture(self) -> None:
        guards, ordered = self._guards()
        self.assertEqual(
            [guard["name"] for guard in ordered],
            [
                "core_scale_non_regression",
                "model_traffic_coverage",
                "snapshot_size_redline",
                "secret_leak_scan",
                "psl_domain_hygiene",
            ],
        )
        for guard in ordered:
            self.assertTrue(guard["passed"], guard)
            self.assertIsInstance(guard["detail"], str)
            self.assertNotIn(str(self.root), guard["detail"])
        scale = guards["core_scale_non_regression"]["detail"]
        for fragment in (
            "pricedStations=8787/7500",
            "evidenceStationsTotal=8100/8000",
            "minTopup=950/900",
            "signupBonus=1050/1000",
            "overallStability=8100/8000",
            "publicTelemetry=5618/5000",
            "verifiedStations=952/900",
            "aaOpenWeights=47/10",
        ):
            self.assertIn(fragment, scale)
        self.assertIn("totalModels=15618/150", guards["model_traffic_coverage"]["detail"])
        self.assertIn("hits=0", guards["secret_leak_scan"]["detail"])
        self.assertIn("polluted=0", guards["psl_domain_hygiene"]["detail"])

    # -- gate 1: aa_open_weights regression ------------------------------

    def test_aa_open_weights_zero_blocks_gate_and_strict_exits_nonzero(self) -> None:
        _write_json(self.root / "data/model-benchmarks.json", _benchmark_doc(aa_open_weights=0))
        guard = RSP.gate_core_scale(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("aaOpenWeights=0<10", guard["detail"])

        out = self.root / "out" / "manifest.json"
        code, _ = self._run_main(["--stage", "gate", "--manifest-out", str(out)])
        self.assertEqual(code, 0)
        manifest = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(manifest["overallStatus"], "failed")
        self.assertEqual(manifest["stages"][0]["status"], "failed")
        scale = next(g for g in manifest["guards"] if g["name"] == "core_scale_non_regression")
        self.assertFalse(scale["passed"])
        self.assertIn("aaOpenWeights=0<10", scale["detail"])

        strict_code, _ = self._run_main(["--stage", "gate", "--strict", "--manifest-out", str(out)])
        self.assertEqual(strict_code, 1)

    def test_core_scale_gate_blocks_evidence_total_and_min_topup_regression(self) -> None:
        evidence_path = self.root / SNAP_REL / "evidence-stations.json"
        doc = json.loads(evidence_path.read_text(encoding="utf-8"))
        for index in range(120):
            doc["s"][f"s{index:05d}.example"][0] = None
        _write_json(evidence_path, doc)
        guard = RSP.gate_core_scale(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("minTopup=830<900", guard["detail"])

        small = {"schema": 3, "updatedAt": "2026-12-20T15:17:29Z", "s": {
            f"s{i:05d}.example": [5.0, None, "OPEN"] for i in range(7999)
        }}
        _write_json(evidence_path, small)
        guard = RSP.gate_core_scale(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("evidenceStationsTotal=7999<8000", guard["detail"])

    # -- gate 2: model traffic coverage ----------------------------------

    def test_model_traffic_coverage_gate(self) -> None:
        self.assertTrue(RSP.gate_model_traffic(self.root)["passed"])

        traffic_path = self.root / SNAP_REL / "model-traffic.json"
        _write_json(traffic_path, {"stats": {"totalModels": 150}})
        self.assertTrue(RSP.gate_model_traffic(self.root)["passed"])

        _write_json(traffic_path, {"stats": {"totalModels": 149}})
        failed = RSP.gate_model_traffic(self.root)
        self.assertFalse(failed["passed"])
        self.assertIn("totalModels=149/150", failed["detail"])

        _write_json(traffic_path, {"bySlug": {}})
        self.assertFalse(RSP.gate_model_traffic(self.root)["passed"])

        traffic_path.unlink()
        skipped = RSP.gate_model_traffic(self.root)
        self.assertTrue(skipped["passed"])
        self.assertIn("skipped", skipped["detail"])
        manifest = RSP.run_pipeline(self.root, ["gate"])
        self.assertEqual(manifest["overallStatus"], "degraded")
        dataset = next(d for d in manifest["datasets"] if d["key"] == "model_traffic")
        self.assertEqual(dataset["status"], "missing")
        self.assertEqual(dataset["count"], 0)

    # -- gate 3: snapshot size red line ----------------------------------

    def test_snapshot_file_at_16mib_is_blocked(self) -> None:
        oversize = RSP.snap_dir(self.root) / "oversize.json"
        with open(oversize, "wb") as handle:
            handle.truncate(RSP.MAX_SNAPSHOT_BYTES)
        guard = RSP.gate_snapshot_sizes(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("over-limit", guard["detail"].replace("over limit", "over-limit"))
        self.assertIn("oversize.json", guard["detail"])
        self.assertIn(f"limit={RSP.MAX_SNAPSHOT_BYTES}B", guard["detail"])

        # one byte below the red line must still pass
        with open(oversize, "wb") as handle:
            handle.truncate(RSP.MAX_SNAPSHOT_BYTES - 1)
        self.assertTrue(RSP.gate_snapshot_sizes(self.root)["passed"])

        out = self.root / "oversize-manifest.json"
        _write_json(oversize, {})
        with open(oversize, "wb") as handle:
            handle.truncate(RSP.MAX_SNAPSHOT_BYTES)
        code, _ = self._run_main(["--stage", "gate", "--strict", "--manifest-out", str(out)])
        self.assertEqual(code, 1)
        manifest = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(manifest["overallStatus"], "failed")
        snapshot_guard = next(g for g in manifest["guards"] if g["name"] == "snapshot_size_redline")
        self.assertFalse(snapshot_guard["passed"])

    # -- gate 4: zero secret leak scan -----------------------------------

    def test_secret_re_hit_blocks_gate_without_leaking_value(self) -> None:
        secret_value = "sk-live-secret-abc123"
        email_value = "owner@example.com"
        _write_json(
            self.root / "data/ops/leak-facts.json",
            {"contact": email_value, "note": secret_value},
        )
        guard = RSP.gate_secret_scan(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("data/ops/leak-facts.json", guard["detail"])
        self.assertNotIn(email_value, guard["detail"])
        self.assertNotIn(secret_value, guard["detail"])
        self.assertIsNone(CPT.SECRET_RE.search(guard["detail"]))

        out = self.root / "secret-manifest.json"
        code, _ = self._run_main(["--stage", "gate", "--manifest-out", str(out)])
        self.assertEqual(code, 0)
        text = out.read_text(encoding="utf-8")
        self.assertIsNone(CPT.SECRET_RE.search(text))
        self.assertNotIn(email_value, text)
        self.assertNotIn(secret_value, text)
        manifest = json.loads(text)
        self.assertEqual(manifest["overallStatus"], "failed")
        secret_guard = next(g for g in manifest["guards"] if g["name"] == "secret_leak_scan")
        self.assertFalse(secret_guard["passed"])
        self.assertIn("hits=2", secret_guard["detail"])

    def test_secret_scan_flags_postlogin_and_verification_events(self) -> None:
        (self.root / "data/postlogin-l1.json").write_text(
            json.dumps({"stations": {"a.example": {"note": "bearer abc"}}}), encoding="utf-8"
        )
        guard = RSP.gate_secret_scan(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("data/postlogin-l1.json", guard["detail"])
        self.assertNotIn("bearer abc", guard["detail"])

        (self.root / "data/postlogin-l1.json").write_text('{"stations":{}}', encoding="utf-8")
        with (self.root / "data/verifications/events.jsonl").open("a", encoding="utf-8") as handle:
            handle.write('{"event_id":"e2","note":"authorization: fake"}\n')
        guard = RSP.gate_secret_scan(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("data/verifications/events.jsonl", guard["detail"])

    # -- gate 5: PSL domain hygiene --------------------------------------

    def test_psl_hygiene_blocks_shared_domain_pollution_without_modifying_file(self) -> None:
        intel_path = self.root / "data/intel.json"
        _write_json(
            intel_path,
            {"tenant.pages.dev": {"root": "pages.dev", "tranco_rank": 42}},
        )
        before = intel_path.read_text(encoding="utf-8")
        guard = RSP.gate_psl_hygiene(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("polluted=1", guard["detail"])
        self.assertIn("tenant.pages.dev", guard["detail"])
        self.assertEqual(intel_path.read_text(encoding="utf-8"), before)

        _write_json(
            intel_path,
            {"pages.dev": {"root": "pages.dev"}, "a.example": {"root": "a.example"}},
        )
        guard = RSP.gate_psl_hygiene(self.root)
        self.assertFalse(guard["passed"])
        self.assertIn("removed=1", guard["detail"])

        _write_json(intel_path, {"a.example": {"root": "a.example"}})
        self.assertTrue(RSP.gate_psl_hygiene(self.root)["passed"])

    # -- manifest schema, safety, mirror ---------------------------------

    def test_manifest_schema_public_safety_and_mirror(self) -> None:
        out = self.root / "public" / "pipeline-manifest.json"
        code, stdout = self._run_main(["--stage", "gate", "--manifest-out", str(out)])
        self.assertEqual(code, 0)
        self.assertIn('"overallStatus": "healthy"', stdout)

        text = out.read_text(encoding="utf-8")
        manifest = json.loads(text)
        self.assertEqual(manifest["schema"], "pipeline_manifest_v1")
        self.assertEqual(manifest["overallStatus"], "healthy")
        self.assertTrue(manifest["generatedAt"].endswith("Z"))
        self.assertEqual([s["name"] for s in manifest["stages"]], ["gate"])
        self.assertEqual(manifest["stages"][0]["status"], "ok")
        self.assertGreaterEqual(manifest["stages"][0]["durationSec"], 0)

        self.assertEqual(
            [d["key"] for d in manifest["datasets"]],
            [
                "priced_stations",
                "signup_bonus",
                "public_telemetry",
                "overall_stability",
                "postlogin_l1_l2",
                "verifications",
                "status_pages",
                "model_traffic",
            ],
        )
        self.assertEqual(
            {d["key"]: d["label"] for d in manifest["datasets"]},
            {
                "priced_stations": "活跃比价站点",
                "signup_bonus": "注册赠金与签到",
                "public_telemetry": "站点与模型公开流量",
                "overall_stability": "全站整体稳定性",
                "postlogin_l1_l2": "登录态起充与实测目录",
                "verifications": "验真与流式实测",
                "status_pages": "独立公开状态页",
                "model_traffic": "全网与中转模型热度",
            },
        )
        self.assertEqual(
            {d["key"]: d["count"] for d in manifest["datasets"]},
            {
                "priced_stations": 8787,
                "signup_bonus": 1782,
                "public_telemetry": 5618,
                "overall_stability": 9884,
                "postlogin_l1_l2": 7769,
                "verifications": 952,
                "status_pages": 865,
                "model_traffic": 15618,
            },
        )
        self.assertTrue(all(d["status"] == "ok" for d in manifest["datasets"]))
        self.assertEqual(len(manifest["guards"]), 5)
        self.assertTrue(all(g["passed"] for g in manifest["guards"]))
        self.assertEqual(CPT.checked_json(manifest), RSP.validate_manifest_public(manifest))

        # zero absolute host paths and zero secret patterns in the raw JSON text
        self.assertIsNone(CPT.SECRET_RE.search(text))
        self.assertNotIn(str(self.root), text)
        self.assertNotIn(self.root.as_posix(), text)
        self.assertIsNone(re.search(r"[A-Za-z]:[\\/]", text))
        self.assertIsNone(re.search(r"/(?:Users|home|root)/", text))
        self.assertNotIn("\\\\", text)

        mirror = RSP.snap_dir(self.root) / "pipeline-manifest.json"
        self.assertTrue(mirror.is_file())
        self.assertEqual(mirror.read_text(encoding="utf-8"), text)

    def test_validate_manifest_public_fails_closed(self) -> None:
        with self.assertRaises(ValueError):
            RSP.validate_manifest_public({"schema": RSP.SCHEMA, "path": "C:\\Users\\alice\\data.json"})
        with self.assertRaises(ValueError):
            RSP.validate_manifest_public({"schema": RSP.SCHEMA, "note": "contact owner@example.com"})

    # -- stage orchestration ---------------------------------------------

    def test_stage_argument_parsing(self) -> None:
        self.assertEqual(RSP.expand_stages(None), ["gate"])
        self.assertEqual(RSP.expand_stages(["all"]), list(RSP.STAGE_ORDER))
        self.assertEqual(RSP.expand_stages(["gate,benchmarks", "evidence"]), ["benchmarks", "evidence", "gate"])
        self.assertEqual(RSP.expand_stages(["ALL,gate"]), list(RSP.STAGE_ORDER))
        with self.assertRaises(ValueError):
            RSP.expand_stages(["not-a-stage"])
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            RSP.main(["--stage", "not-a-stage"])

    def test_all_stage_order_and_clean_manifest(self) -> None:
        self._install_fake_tools()
        out = self.root / "all-manifest.json"
        code, _ = self._run_main(["--stage", "all", "--manifest-out", str(out)])
        self.assertEqual(code, 0)
        self.assertEqual(
            self._stage_log(),
            [
                ("verifications", ["sync-external"]),
                ("harvest", []),
                ("verifications", ["reduce"]),
                ("model_benchmarks", []),
                ("build_model_traffic", ["--skip-raw-scan"]),
                ("build_model_evidence", []),
            ],
        )
        manifest = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(manifest["overallStatus"], "healthy")
        self.assertEqual(
            [(s["name"], s["status"]) for s in manifest["stages"]],
            [
                ("external", "ok"),
                ("benchmarks", "ok"),
                ("model-traffic", "ok"),
                ("evidence", "ok"),
                ("gate", "ok"),
            ],
        )
        self.assertEqual(len(manifest["guards"]), 5)
        self.assertTrue(all(g["passed"] for g in manifest["guards"]))

    def test_skip_network_runs_only_offline_rebuilds_and_gates(self) -> None:
        self._install_fake_tools()
        out = self.root / "skip-network-manifest.json"
        code, _ = self._run_main(["--stage", "all", "--skip-network", "--manifest-out", str(out)])
        self.assertEqual(code, 0)
        self.assertEqual(
            self._stage_log(),
            [
                ("verifications", ["reduce"]),
                ("build_model_traffic", ["--skip-raw-scan"]),
                ("build_model_evidence", []),
            ],
        )
        manifest = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(
            [(s["name"], s["status"]) for s in manifest["stages"]],
            [
                ("external", "ok"),
                ("benchmarks", "skipped"),
                ("model-traffic", "ok"),
                ("evidence", "ok"),
                ("gate", "ok"),
            ],
        )
        self.assertEqual(manifest["overallStatus"], "degraded")
        self.assertTrue(all(g["passed"] for g in manifest["guards"]))

    def test_optional_scripts_are_gracefully_skipped(self) -> None:
        out = self.root / "missing-scripts-manifest.json"
        code, _ = self._run_main(["--stage", "all", "--manifest-out", str(out)])
        self.assertEqual(code, 0)
        manifest = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(
            [(s["name"], s["status"]) for s in manifest["stages"]],
            [
                ("external", "skipped"),
                ("benchmarks", "skipped"),
                ("model-traffic", "skipped"),
                ("evidence", "skipped"),
                ("gate", "ok"),
            ],
        )
        self.assertEqual(manifest["overallStatus"], "degraded")
        self.assertTrue(all(g["passed"] for g in manifest["guards"]))

    # -- benchmark anti-regression circuit breaker -----------------------

    def test_benchmark_circuit_breaker_restores_previous_snapshot(self) -> None:
        benchmark_path = self.root / "data/model-benchmarks.json"
        previous_bytes = benchmark_path.read_bytes()

        degraded = _benchmark_doc(aa_open_weights=0)
        degraded["counts"]["aa_scored"] = 0
        self._install_fake_tools(benchmarks_doc=degraded)
        manifest = RSP.run_pipeline(self.root, ["benchmarks"])
        self.assertEqual(manifest["overallStatus"], "failed")
        self.assertEqual(manifest["stages"][0]["status"], "failed")
        self.assertIn("circuit breaker", manifest["stages"][0]["note"])
        self.assertEqual(benchmark_path.read_bytes(), previous_bytes)

        # healthy refresh is kept as-is
        healthy = _benchmark_doc(aa_open_weights=50, total_models=400)
        self._install_fake_tools(benchmarks_doc=healthy)
        manifest = RSP.run_pipeline(self.root, ["benchmarks"])
        self.assertEqual(manifest["overallStatus"], "healthy")
        self.assertEqual(manifest["stages"][0]["status"], "ok")
        self.assertEqual(json.loads(benchmark_path.read_text(encoding="utf-8"))["counts"]["aa_open_weights"], 50)
        self.assertEqual(json.loads(benchmark_path.read_text(encoding="utf-8"))["counts"]["total_models"], 400)


if __name__ == "__main__":
    unittest.main()

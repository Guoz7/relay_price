"""Contract tests for procurement-catalog Schema-3 evidence decoding and --skip-procurement flag."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))
if str(ROOT / "v2" / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "v2" / "scripts"))

import build_procurement_catalog as BPC  # noqa: E402
import build_snapshots as BS  # noqa: E402


class ProcurementCatalogContractTests(unittest.TestCase):
    def test_evidence_stations_schema3_s_key_decoded_in_ci_compile_only(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            snap_dir = tmp / "_internal_snap"
            snap_dir.mkdir(parents=True)
            tdef = next(t for t in BPC.TRACK_DEFS if t.get("category") == "text")
            slug = tdef["modelSlug"]

            # Minimal 38-field stations.json row matching build_procurement_catalog.py indices
            st_row = [None] * 38
            st_row[0] = "alpha.example"
            st_row[1] = "Alpha Relay"
            st_row[3] = 88.0
            st_row[5] = "active"
            st_row[6] = 0
            st_row[8] = 99.5
            st_row[9] = 250
            st_row[12] = 50000
            st_row[13] = 400
            st_row[17] = 1.0
            st_row[22] = 120
            st_row[37] = "independent"
            (snap_dir / "stations.json").write_text(
                json.dumps({"schema": 1, "rows": [st_row]}, ensure_ascii=False),
                encoding="utf-8",
            )
            # Market snapshot row (len>=12): [s_idx, group, ..., lane_num, kind(0=token), in, out, cache, call, ..., is_free]
            (snap_dir / f"market-{slug}.json").write_text(
                json.dumps({"rows": [[0, "default", 0, 0, 0, 0.5, 1.5, 0.1, None, None, None, 0]]}),
                encoding="utf-8",
            )
            # Schema-3 25-element tuple under "s" (NOT legacy "stations")
            tup = [None] * 25
            tup[0] = 10.0
            tup[5] = "VERIFIED"
            tup[8] = 4 | 8  # emailVerify + turnstile
            tup[9] = ["alipay", "wechat_pay"]
            tup[20] = ["tg", "qq"]
            (snap_dir / "evidence-stations.json").write_text(
                json.dumps({"schema": 3, "s": {"alpha.example": tup}}, ensure_ascii=False),
                encoding="utf-8",
            )
            (snap_dir / "public-telemetry.json").write_text(json.dumps({"byDomain": {}}), encoding="utf-8")
            out_cat = snap_dir / "procurement-catalog.json"

            with (
                mock.patch.object(BPC, "SNAP_DIR", snap_dir),
                mock.patch.object(BPC, "RUNS_ROOT", tmp / "missing-runs"),
                mock.patch.object(BPC, "OUT_CATALOG", out_cat),
                mock.patch.object(BPC, "VAULT_PATH", tmp / "missing-vault.json"),
                mock.patch.object(BPC, "LIVE_VAULT_DB", tmp / "missing-vault.db"),
                mock.patch.object(BPC, "TRACK_DEFS", [tdef]),
                mock.patch.object(sys, "argv", ["build_procurement_catalog.py", "--compile-only"]),
            ):
                BPC.main()

            doc = json.loads(out_cat.read_text(encoding="utf-8"))
            projects = doc.get("projects") or []
            self.assertEqual(len(projects), 1)
            rows = projects[0].get("rows") or []
            self.assertEqual(len(rows), 1)
            row = rows[0]
            self.assertEqual(row.get("domain"), "alpha.example")
            self.assertEqual(row.get("rateGrade"), "L-A", "Schema-3 's' tuple rateFlag VERIFIED must yield L-A")
            self.assertEqual(row.get("onboardingGate"), "TURNSTILE")
            self.assertEqual(row.get("minTopupCny"), 10.0)
            self.assertIn("alipay", str(row.get("payMethods") or ""))

    def test_build_snapshots_parse_args_skip_procurement(self) -> None:
        args = BS.parse_args(["--skip-procurement"])
        self.assertTrue(args.skip_procurement)
        args_default = BS.parse_args([])
        self.assertFalse(args_default.skip_procurement)


if __name__ == "__main__":
    unittest.main()

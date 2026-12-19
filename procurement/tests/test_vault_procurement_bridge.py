"""Offline inventory projection, route isolation and verification-only discovery."""
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from procurement.lib.loader import load_vault_inventory, load_postlogin_l1
from procurement.lib.manifest import scan_dir_for_secret_leaks, sha256_file
from procurement.stages.stage0_rfq import run_stage0
from procurement.stages.stage1_shortlist import run_stage1
from procurement.stages.stage25_onboarding import (
    init_stage25_onboarding, record_post_login_evidence, verify_stage25_deliverables,
)
from procurement.tests.test_cli_e2e import _write_synthetic_repo, _write_synthetic_rfq


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj), encoding="utf-8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


class BridgeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.repo = root / "repo"
        self.runs = root / "procurement-runs"
        self.db = self.runs / "relay-vault" / "relay-vault-live.db"
        self.db.parent.mkdir(parents=True)
        self.source = self.runs / "gpt-nondegraded-fixture"
        _write_synthetic_repo(self.repo)
        self.rfq = root / "rfq.yaml"
        _write_synthetic_rfq(self.rfq)
        self.canaries = {"sk-" + "x" * 23, "private@example.org", "cookie_canary", "session_canary", "pw_canary"}
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("""CREATE TABLE stations(domain, status, api_key, access_token, system_type,
                          models_count, groups_count, updated_at, email, password, cookies_json)""")
            for dom, system, state in (("beta", "sub2api", "LOGGED_IN"), ("alpha", "new-api", "LOGGED_IN"),
                                       ("other", "sub2api", "EXPIRED")):
                db.execute("INSERT INTO stations VALUES (?,?,?,?,?,?,?,?,?,?,?)", (
                    dom + ".example.com", state, "sk-" + "x" * 23, "session_canary", system,
                    10, 2, "2026-12-15T00:00:00Z", "private@example.org", "pw_canary", "cookie_canary"))
            db.commit()
        self.route = dict(domain="beta.example.com", model="gpt-6.1-sol", group="default")
        self.monitor = {"group_name": "default", "primary_model": "gpt-6.1-sol", "uptime": 98,
                        "cookie": "cookie_canary"}
        write(self.repo / "data/postlogin-l1-shards/3f.json", {"stations": {"beta.example.com": {
            "channel_monitors": [self.monitor], "observed_at": "2026-12-14T00:00:00Z"}}})

    def test_read_only_projection_and_missing_vault(self):
        before = sha256_file(self.db)
        with patch("procurement.lib.loader.sqlite3.connect", wraps=sqlite3.connect) as connect:
            inventory = load_vault_inventory(self.db)
            connect.assert_called_once_with(self.db.resolve().as_uri() + "?mode=ro", uri=True)
        self.assertEqual(sha256_file(self.db), before)
        self.assertEqual(set(inventory["beta.example.com"]), {
            "logged_in", "has_api_key", "has_access_token", "system_type", "models_count", "groups_count", "updated_at"})
        self.assertFalse(inventory["other.example.com"]["logged_in"])
        self.assertTrue(inventory["other.example.com"]["has_api_key"])
        missing = self.db.with_name("missing.db")
        self.assertEqual(load_vault_inventory(missing), {})
        self.assertFalse(missing.exists())

    def test_l1_newer_empty_observation_and_shards(self):
        self.assertEqual(load_postlogin_l1(self.repo, {})["beta.example.com"]["channel_monitors"][0]["uptime"], 98)
        write(self.repo / "data/postlogin-l1.json", {"stations": {"beta.example.com": {
            "channel_monitors": [], "observed_at": "2026-12-15T00:00:00Z"}}})
        self.assertEqual(load_postlogin_l1(self.repo, {})["beta.example.com"]["channel_monitors"], [])

    def test_frozen_priority_isolation_and_gates(self):
        write(self.repo / "data/deep-enrichment.json", {"stations": {"beta.example.com": {
            "announcement": "contact private@example.org", "password": "pw_canary"}}})
        write(self.source / "iq-verification-results.json", {"results": [
            dict(self.route, level="pass", iq_score=99), dict(self.route, group="wrong", level="fail"),
            dict(self.route, model="other", level="fail"), dict(self.route, group=None, level="fail")]})
        write(self.source / "pelican-results.json", [dict(self.route, ok=True, svg_elements=8),
                                                    dict(self.route, model=None, ok=False)])
        write(self.source / "all-loose-astra-ranked.json", [dict(self.route, domain="other.example.com"),
                                                           dict(self.route, model="other")])
        run = Path(run_stage0(self.rfq, self.runs, self.repo)["run_dir"])
        self.db.rename(self.db.with_name("offline.db"))
        run_stage1(run)
        self.assertTrue(run_stage1(run, replay=True)["sha256_match"])
        doc = read(run / "stage-1/candidate-list.json")
        self.assertEqual(doc["review_counts"]["reuse_ready"], 2)
        first = doc["candidates"][0]
        self.assertEqual(first["domain"], "beta.example.com")
        self.assertEqual(first["same_group_l3_count"], 2)
        self.assertFalse(first["l3_failed"])
        self.assertEqual(first["channel_monitor_count"], 1)
        self.assertEqual(first["same_group_monitor_count"], 1)
        self.assertEqual(len(doc["verification_only"]), 1)
        self.assertFalse(doc["verification_only"][0]["reuse_ready"])
        summary = init_stage25_onboarding(run)
        self.assertEqual(summary["total_candidates"], 2)
        self.assertEqual(summary["complete_count"], 0)
        self.assertEqual(summary["review_counts"]["sub2api"], 1)
        self.assertEqual(summary["verification_only"]["total"], 1)
        self.assertEqual(summary["verification_only"]["same_group_monitor_sites"], 0)
        self.assertNotIn("other.example.com", summary["suppliers"])
        self.assertFalse((run / "gates/gate-2.yaml").exists())
        self.assertFalse((run / "gates/gate-3.yaml").exists())
        with self.assertRaises(PermissionError):
            verify_stage25_deliverables(run, strict=True)
        record_post_login_evidence(run, "beta.example.com", {"console_pricing": {"target_models_logged_in": [
            {"slug": "gpt-6.1-sol", "logged_in_group_name": "wrong", "logged_in_verified": True}]}})
        pack = read(run / summary["suppliers"]["beta.example.com"]["pack_rel_path"])
        self.assertFalse(pack["console_tokens"]["test_key_created"])
        self.assertIn("免注册", pack["next_action"])
        models = pack["console_pricing"]["target_models_logged_in"]
        self.assertFalse(models[0]["logged_in_verified"])
        self.assertNotIn("same_group_l3", models[1])
        self.assertEqual(scan_dir_for_secret_leaks(run, self.canaries), [])

    def test_no_credit_for_other_groups_and_failed_route_deprioritized(self):
        write(self.source / "iq-verification-results.json", {"results": [
            dict(self.route, level="fail", iq_score=0), dict(self.route, group="other", level="pass", iq_score=100)]})
        write(self.repo / "data/postlogin-l1.json", {"stations": {"beta.example.com": {
            "channel_monitors": [dict(self.monitor, group_name="other")], "observed_at": "2026-12-15T00:00:00Z"}}})
        run = Path(run_stage0(self.rfq, self.runs, self.repo)["run_dir"])
        run_stage1(run)
        last = read(run / "stage-1/candidate-list.json")["candidates"][-1]
        self.assertEqual(last["domain"], "beta.example.com")
        self.assertTrue(last["l3_failed"])
        self.assertFalse(last["l3_passed"])
        self.assertEqual(last["same_group_monitor_count"], 0)
        self.assertEqual(init_stage25_onboarding(run, top_k=1)["total_candidates"], 1)

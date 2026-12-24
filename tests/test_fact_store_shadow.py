"""Unit tests for Stage 1C lossless, zero-secret local shadow fact store (tools/fact_store.py).

Uses stdlib `unittest` so it runs cleanly under both `py -3.12 -B -m unittest` and `pytest`.
"""
from __future__ import annotations

import ast
from datetime import datetime, timedelta, timezone
import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import fact_store as FS  # noqa: E402


def _write_gz_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False)


def _fresh_iso(offset_hours: int = 0) -> str:
    dt = datetime.now(timezone.utc) + timedelta(hours=offset_hours)
    return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _sample_raw_snap(
    domain: str,
    *,
    fetched_at: str,
    price: float = 1.0,
    models: list[dict] | None = None,
    group_ratio: dict | None = None,
    usable_group: dict | None = None,
    system_name: str = "DemoRelay",
    unlisted: bool = False,
) -> dict:
    snap = {
        "domain": domain,
        "system": "new-api",
        "fetched_at": fetched_at,
        "status": {
            "system_name": system_name,
            "price": price,
            "quota_per_unit": 500000,
            "usd_exchange_rate": 7.2,
            "quota_display_type": "CNY",
        },
        "pricing": {
            "group_ratio": group_ratio or {"default": 1.0, "vip": 0.8},
            "usable_group": usable_group or {"default": "Default group", "vip": "VIP group"},
            "data": models
            if models is not None
            else [
                {
                    "model_name": "gpt-5.4",
                    "quota_type": 0,
                    "model_ratio": 1.0,
                    "completion_ratio": 3.0,
                    "enable_groups": ["default", "vip"],
                },
            ],
        },
    }
    if unlisted:
        snap["unlisted"] = True
    return snap


class FactStoreShadowTests(unittest.TestCase):
    # -------------------------------------------------------------- 1. Multi-group catalog_models PK
    def test_multi_group_catalog_models_preserved(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            con = FS.open_store(db)
            try:
                with con:
                    n1 = FS.upsert_catalog_models(
                        con,
                        domain="alpha.example.com",
                        models=["gpt-5.4", "claude-opus-5-5"],
                        source="auth_cat:/api/pricing",
                        visibility="authenticated",
                        group_name="default",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                    n2 = FS.upsert_catalog_models(
                        con,
                        domain="alpha.example.com",
                        models=["gpt-5.4"],
                        source="auth_cat:/api/pricing",
                        visibility="authenticated",
                        group_name="vip",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                self.assertEqual(n1, 2)
                self.assertEqual(n2, 1)
                rows = con.execute(
                    """SELECT group_name, model_name, visibility
                       FROM catalog_models
                       WHERE domain = 'alpha.example.com' AND model_name = 'gpt-5.4'
                       ORDER BY group_name"""
                ).fetchall()
                self.assertEqual(
                    rows,
                    [
                        ("default", "gpt-5.4", "authenticated"),
                        ("vip", "gpt-5.4", "authenticated"),
                    ],
                )
            finally:
                con.close()

    # -------------------------------------------------------------- 2. Multi-raw_model quote_facts PK
    def test_multi_raw_model_quote_facts_preserved(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            con = FS.open_store(db)
            try:
                with con:
                    n = FS.upsert_quote_facts(
                        con,
                        domain="alpha.example.com",
                        quotes=[
                            {
                                "raw_model": "gpt-5.4",
                                "model_slug": "gpt-5.4",
                                "group_name": "default",
                                "lane": "standard",
                                "kind": "token",
                                "input_cny": 2.0,
                                "output_cny": 6.0,
                            },
                            {
                                "raw_model": "gpt-5.4-high",
                                "model_slug": "gpt-5.4",
                                "group_name": "default",
                                "lane": "standard",
                                "kind": "token",
                                "input_cny": 4.0,
                                "output_cny": 12.0,
                            },
                        ],
                        visibility="public",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                self.assertEqual(n, 2)
                rows = con.execute(
                    """SELECT raw_model, model_slug, group_name, input_cny, output_cny
                       FROM quote_facts
                       WHERE domain = 'alpha.example.com'
                       ORDER BY raw_model"""
                ).fetchall()
                self.assertEqual(
                    rows,
                    [
                        ("gpt-5.4", "gpt-5.4", "default", 2.0, 6.0),
                        ("gpt-5.4-high", "gpt-5.4", "default", 4.0, 12.0),
                    ],
                )
            finally:
                con.close()

    def test_sync_preserves_multi_raw_models_and_all_groups_losslessly(self) -> None:
        """Same canonical slug (`gpt-5.4` vs `openai/gpt-5.4`) AND multiple groups (`default`, `vip`) are ALL preserved."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / "repo"
            repo.mkdir()
            (repo / "config.json").write_text(json.dumps({"hide_after_days": 14, "stale_days": 2}), encoding="utf-8")
            _write_gz_json(
                repo / "data" / "raw" / "multi.example.com.json.gz",
                _sample_raw_snap(
                    "multi.example.com",
                    fetched_at=_fresh_iso(-1),
                    models=[
                        {
                            "model_name": "gpt-5.4",
                            "quota_type": 0,
                            "model_ratio": 1.0,
                            "completion_ratio": 3.0,
                            "enable_groups": ["default", "vip"],
                        },
                        {
                            "model_name": "openai/gpt-5.4",
                            "quota_type": 0,
                            "model_ratio": 1.5,
                            "completion_ratio": 3.0,
                            "enable_groups": ["default", "vip"],
                        },
                        {
                            "model_name": "unpriced-placeholder-model",
                            "quota_type": 0,
                            "model_ratio": 37.5,
                            "enable_groups": ["default", "vip"],
                        },
                    ],
                ),
            )

            db = Path(td) / "shadow.db"
            res = FS.sync_from_repo(repo, db_path=db, run_id="sync_multi")
            self.assertEqual(res["publicQuoteRows"], 4)  # 2 raw_models x 2 groups
            self.assertEqual(res["multiGroupCatalogModels"], 1)  # unpriced placeholder in 2 groups

            con = FS.open_store(db)
            try:
                qrows = con.execute(
                    """SELECT raw_model, model_slug, group_name, input_cny, is_primary_in_lane
                       FROM quote_facts WHERE domain = 'multi.example.com'
                       ORDER BY raw_model, group_name"""
                ).fetchall()
                self.assertEqual(
                    qrows,
                    [
                        ("gpt-5.4", "gpt-5.4", "default", 2.0, 0),
                        ("gpt-5.4", "gpt-5.4", "vip", 1.6, 1),
                        ("openai/gpt-5.4", "gpt-5.4", "default", 3.0, 0),
                        ("openai/gpt-5.4", "gpt-5.4", "vip", 2.4, 1),
                    ],
                )
                crows = con.execute(
                    """SELECT group_name, model_name, visibility
                       FROM catalog_models WHERE domain = 'multi.example.com'
                       ORDER BY group_name"""
                ).fetchall()
                self.assertEqual(
                    crows,
                    [
                        ("default", "unpriced-placeholder-model", "public"),
                        ("vip", "unpriced-placeholder-model", "public"),
                    ],
                )
            finally:
                con.close()

    # -------------------------------------------------------------- 3. Monotonic observed_at guard
    def test_monotonic_observed_at_guard_all_tables(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            newer = "2026-12-22T12:00:00Z"
            older = "2026-12-20T08:00:00Z"
            newest = "2026-12-23T00:00:00Z"

            con = FS.open_store(db)
            try:
                with con:
                    FS.upsert_quote_facts(
                        con,
                        domain="mono.example.com",
                        quotes=[{"raw_model": "gpt-5.4", "model_slug": "gpt-5.4", "group_name": "default", "input_cny": 10.0}],
                        visibility="public",
                        observed_at=newer,
                        run_id="run_new",
                    )
                    FS.upsert_catalog_models(
                        con,
                        domain="mono.example.com",
                        models=["gpt-5.4"],
                        source="new_source",
                        visibility="authenticated",
                        group_name="vip",
                        observed_at=newer,
                        run_id="run_new",
                    )
                    FS.upsert_station_raw_meta(
                        con,
                        domain="mono.example.com",
                        system_name="NewBrand",
                        display_name="NewBrand",
                        price=2.0,
                        quota_per_unit=500000,
                        usd_exchange_rate=7.2,
                        currency="CNY",
                        all_groups=[{"name": "default", "ratio": 1.0}],
                        pricing_schema="new_api_list",
                        unlisted=False,
                        observed_at=newer,
                        run_id="run_new",
                    )
                    FS.upsert_station_identity(
                        con,
                        domain="mono.example.com",
                        canonical_domain="mono.example.com",
                        system_type="new-api",
                        unlisted=False,
                        observed_at=newer,
                    )
                    FS.upsert_station_alias(
                        con,
                        alias_domain="mirror.example.com",
                        canonical_domain="mono.example.com",
                        merge_reason="hash_mirror_alias",
                        observed_at=newer,
                        run_id="run_new",
                    )

                    # Attempt to overwrite with OLDER timestamps -> MUST NOT overwrite!
                    FS.upsert_quote_facts(
                        con,
                        domain="mono.example.com",
                        quotes=[{"raw_model": "gpt-5.4", "model_slug": "gpt-5.4", "group_name": "default", "input_cny": 999.0}],
                        visibility="public",
                        observed_at=older,
                        run_id="run_old",
                    )
                    FS.upsert_catalog_models(
                        con,
                        domain="mono.example.com",
                        models=["gpt-5.4"],
                        source="old_source",
                        visibility="authenticated",
                        group_name="vip",
                        observed_at=older,
                        run_id="run_old",
                    )
                    FS.upsert_station_raw_meta(
                        con,
                        domain="mono.example.com",
                        system_name="OldBrand",
                        display_name="OldBrand",
                        price=9.9,
                        quota_per_unit=100000,
                        usd_exchange_rate=6.0,
                        currency="USD",
                        all_groups=[{"name": "old", "ratio": 9.0}],
                        pricing_schema="dict_data",
                        unlisted=True,
                        observed_at=older,
                        run_id="run_old",
                    )
                    FS.upsert_station_identity(
                        con,
                        domain="mono.example.com",
                        canonical_domain="stale-canon.example.com",
                        system_type="one-api",
                        unlisted=True,
                        observed_at=older,
                    )
                    FS.upsert_station_alias(
                        con,
                        alias_domain="mirror.example.com",
                        canonical_domain="stale.example.com",
                        merge_reason="old_reason",
                        observed_at=older,
                        run_id="run_old",
                    )

                self.assertEqual(
                    con.execute("SELECT input_cny, run_id, observed_at FROM quote_facts WHERE domain='mono.example.com'").fetchone(),
                    (10.0, "run_new", "2026-12-22T12:00:00.000000Z"),
                )
                self.assertEqual(
                    con.execute("SELECT source, run_id, observed_at FROM catalog_models WHERE domain='mono.example.com'").fetchone(),
                    ("new_source", "run_new", "2026-12-22T12:00:00.000000Z"),
                )
                self.assertEqual(
                    con.execute(
                        "SELECT system_name, price, currency, pricing_schema, unlisted, run_id FROM station_raw_meta WHERE domain='mono.example.com'"
                    ).fetchone(),
                    ("NewBrand", 2.0, "CNY", "new_api_list", 0, "run_new"),
                )
                self.assertEqual(
                    con.execute(
                        "SELECT canonical_domain, system_type, unlisted, first_seen_at, last_seen_at FROM station_identity WHERE domain='mono.example.com'"
                    ).fetchone(),
                    (
                        "mono.example.com",
                        "new-api",
                        0,
                        "2026-12-20T08:00:00.000000Z",
                        "2026-12-22T12:00:00.000000Z",
                    ),
                )
                self.assertEqual(
                    con.execute("SELECT canonical_domain, merge_reason, run_id FROM station_alias WHERE alias_domain='mirror.example.com'").fetchone(),
                    ("mono.example.com", "hash_mirror_alias", "run_new"),
                )

                # Newer snapshot updates cleanly
                with con:
                    FS.upsert_quote_facts(
                        con,
                        domain="mono.example.com",
                        quotes=[{"raw_model": "gpt-5.4", "model_slug": "gpt-5.4", "group_name": "default", "input_cny": 12.5}],
                        visibility="public",
                        observed_at=newest,
                        run_id="run_newest",
                    )
                    FS.upsert_station_raw_meta(
                        con,
                        domain="mono.example.com",
                        system_name="NewestBrand",
                        display_name="NewestBrand",
                        price=3.0,
                        observed_at=newest,
                        run_id="run_newest",
                    )
                self.assertEqual(
                    con.execute("SELECT input_cny, run_id FROM quote_facts WHERE domain='mono.example.com'").fetchone(),
                    (12.5, "run_newest"),
                )
                self.assertEqual(
                    con.execute("SELECT system_name, price, run_id FROM station_raw_meta WHERE domain='mono.example.com'").fetchone(),
                    ("NewestBrand", 3.0, "run_newest"),
                )
            finally:
                con.close()

    def test_sync_from_repo_monotonic_stale_quote_replacement(self) -> None:
        """Re-running sync_from_repo with an older snapshot does NOT clobber newer quotes,
        while a newer snapshot cleanly purges removed models without touching authenticated quotes."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / "repo"
            repo.mkdir()
            (repo / "config.json").write_text(json.dumps({"hide_after_days": 14, "stale_days": 2}), encoding="utf-8")
            db = Path(td) / "shadow.db"

            t_old = _fresh_iso(-12)
            t_mid = _fresh_iso(-6)
            t_new = _fresh_iso(-1)

            _write_gz_json(
                repo / "data" / "raw" / "retest.example.com.json.gz",
                _sample_raw_snap(
                    "retest.example.com",
                    fetched_at=t_mid,
                    group_ratio={"default": 1.0},
                    usable_group={"default": "Default"},
                    models=[
                        {"model_name": "model-a", "quota_type": 0, "model_ratio": 1.0, "completion_ratio": 1.0, "enable_groups": ["default"]},
                        {"model_name": "model-b", "quota_type": 0, "model_ratio": 2.0, "completion_ratio": 1.0, "enable_groups": ["default"]},
                    ],
                ),
            )
            FS.sync_from_repo(repo, db_path=db, run_id="r_mid")

            con = FS.open_store(db)
            with con:
                FS.upsert_quote_facts(
                    con,
                    domain="retest.example.com",
                    quotes=[{"raw_model": "private-model", "model_slug": "private-model", "group_name": "vip", "input_cny": 5.0}],
                    visibility="authenticated",
                    observed_at=t_mid,
                    run_id="r_auth",
                )
            con.close()

            # Older snapshot MUST be skipped without deleting newer quotes
            _write_gz_json(
                repo / "data" / "raw" / "retest.example.com.json.gz",
                _sample_raw_snap(
                    "retest.example.com",
                    fetched_at=t_old,
                    group_ratio={"default": 1.0},
                    usable_group={"default": "Default"},
                    models=[
                        {"model_name": "model-old", "quota_type": 0, "model_ratio": 9.0, "completion_ratio": 1.0, "enable_groups": ["default"]},
                    ],
                ),
            )
            res_old = FS.sync_from_repo(repo, db_path=db, run_id="r_old")
            self.assertEqual(res_old["skippedOlderDomains"], 1)

            con = FS.open_store(db)
            pub_models_after_old = [
                r[0]
                for r in con.execute(
                    "SELECT raw_model FROM quote_facts WHERE domain='retest.example.com' AND visibility='public' ORDER BY raw_model"
                )
            ]
            con.close()
            self.assertEqual(pub_models_after_old, ["model-a", "model-b"])

            # Newer snapshot cleanly purges removed model-b while leaving authenticated quote untouched
            _write_gz_json(
                repo / "data" / "raw" / "retest.example.com.json.gz",
                _sample_raw_snap(
                    "retest.example.com",
                    fetched_at=t_new,
                    group_ratio={"default": 1.0},
                    usable_group={"default": "Default"},
                    models=[
                        {"model_name": "model-a", "quota_type": 0, "model_ratio": 1.5, "completion_ratio": 1.0, "enable_groups": ["default"]},
                    ],
                ),
            )
            res_new = FS.sync_from_repo(repo, db_path=db, run_id="r_new")
            self.assertEqual(res_new["skippedOlderDomains"], 0)

            con = FS.open_store(db)
            try:
                self.assertEqual(
                    con.execute("SELECT raw_model, input_cny FROM quote_facts WHERE domain='retest.example.com' AND visibility='public'").fetchall(),
                    [("model-a", 3.0)],
                )
                self.assertEqual(
                    con.execute("SELECT raw_model, input_cny FROM quote_facts WHERE domain='retest.example.com' AND visibility='authenticated'").fetchall(),
                    [("private-model", 5.0)],
                )
            finally:
                con.close()

    # -------------------------------------------------------------- 4. Zero circular read of stations.json
    def test_zero_circular_dependency_on_stations_json(self) -> None:
        """sync_from_repo passes even when v2/apps/web/public/_internal_snap does not exist,
        computes flags purely from upstream verifications/probes, and preserves unlisted/gateway/closed domains."""
        # AST check: no executable string constant in tools/fact_store.py references _internal_snap or stations.json
        tree = ast.parse((TOOLS / "fact_store.py").read_text(encoding="utf-8"))
        docstring_nodes: set[int] = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                if node.body and isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant):
                    docstring_nodes.add(id(node.body[0].value))
        exec_strings = [
            node.value
            for node in ast.walk(tree)
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstring_nodes
        ]
        for s in exec_strings:
            self.assertNotIn("_internal_snap", s)
            self.assertNotIn("stations.json", s)

        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / "isolated_repo"
            repo.mkdir()
            (repo / "config.json").write_text(json.dumps({"hide_after_days": 14, "stale_days": 2}), encoding="utf-8")
            (repo / "data" / "verifications").mkdir(parents=True, exist_ok=True)
            self.assertFalse((repo / "v2" / "apps" / "web" / "public" / "_internal_snap").exists())

            _write_gz_json(
                repo / "data" / "raw" / "clean.example.com.json.gz",
                _sample_raw_snap("clean.example.com", fetched_at=_fresh_iso(-1), system_name="CleanHub"),
            )
            _write_gz_json(
                repo / "data" / "raw" / "bad.example.org.json.gz",
                _sample_raw_snap("bad.example.org", fetched_at=_fresh_iso(-1), system_name="BadHub"),
            )
            _write_gz_json(
                repo / "data" / "raw" / "veto.probe-test.org.json.gz",
                _sample_raw_snap("veto.probe-test.org", fetched_at=_fresh_iso(-1), system_name="VetoHub"),
            )
            _write_gz_json(
                repo / "data" / "raw" / "old.example.net.json.gz",
                _sample_raw_snap("old.example.net", fetched_at=_fresh_iso(-24 * 30), system_name="OldHub"),
            )
            (repo / "data" / "verifications" / "latest.json").write_text(
                json.dumps({"stations": {"bad.example.org": {"verdict": "downgraded"}}}),
                encoding="utf-8",
            )
            (repo / "data" / "probes.json").write_text(
                json.dumps({
                    "stations": {
                        "veto.probe-test.org": {
                            "total_samples": 25,
                            "success_rate": 0.96,
                            "billing_drift_pct": 1.0,
                            "billing_samples": 10,
                            "tamper_accepted_count": 2,
                        }
                    }
                }),
                encoding="utf-8",
            )
            (repo / "data" / "stations-state.json").write_text(
                json.dumps({
                    "gw.example.io": {"last_gateway_ok": True, "last_pricing_http": 404, "last_site_name": "GwRelay", "last_system": "sub2api"},
                    "closed.example.io": {"last_gateway_ok": False, "last_pricing_http": 403, "last_site_name": "ClosedRelay", "last_system": "new-api"},
                }),
                encoding="utf-8",
            )

            db = Path(td) / "shadow.db"
            res = FS.sync_from_repo(repo, db_path=db, run_id="no_snap_run")
            self.assertEqual(res["decisions"]["priced"], 1)
            self.assertEqual(res["decisions"]["flagged"], 2)
            self.assertEqual(res["decisions"]["dropped"], 1)
            self.assertEqual(res["decisions"]["gateway_only"], 2)

            con = FS.open_store(db)
            try:
                decs = {
                    r[0]: (r[1], r[2], r[3])
                    for r in con.execute("SELECT domain, decision, reason, is_flagged FROM station_decisions WHERE run_id='no_snap_run'")
                }
                self.assertEqual(decs["clean.example.com"], ("priced", "eligible", 0))
                self.assertEqual(decs["bad.example.org"], ("flagged", "downgraded", 1))
                self.assertEqual(decs["veto.probe-test.org"][0], "flagged")
                self.assertEqual(decs["veto.probe-test.org"][2], 1)
                self.assertEqual(decs["old.example.net"], ("dropped", "expired_hide_after_14d", 0))
                self.assertEqual(decs["gw.example.io"], ("gateway_only", "gateway_only", 0))
                self.assertEqual(decs["closed.example.io"], ("gateway_only", "closed_http_403", 0))

                meta_unlisted = dict(con.execute("SELECT domain, unlisted FROM station_raw_meta").fetchall())
                self.assertEqual(meta_unlisted["clean.example.com"], 0)
                self.assertEqual(meta_unlisted["old.example.net"], 1)
                self.assertEqual(meta_unlisted["gw.example.io"], 1)
                self.assertEqual(meta_unlisted["closed.example.io"], 1)
            finally:
                con.close()

    # -------------------------------------------------------------- 5. Secret / email / host-path rejection
    def test_secret_email_host_path_rejection_raises_value_error(self) -> None:
        bad_values = [
            "sk-live1234567890abcdef",
            "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig1234567890",
            "api_key=supersecretvalue",
            "A" * 52,
            "admin@relay-example.com",
            r"C:\Users\alice\secrets\vault.db",
            "D:/workspace/relay/private.json",
            "/Users/bob/Desktop/keys.txt",
            "/home/deploy/.env",
        ]
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            con = FS.open_store(db)
            try:
                for bad_value in bad_values:
                    with self.subTest(bad_value=bad_value):
                        with self.assertRaises(ValueError):
                            FS.upsert_quote_facts(
                                con,
                                domain="safe.example.com",
                                quotes=[{"raw_model": bad_value, "model_slug": "gpt-5.4", "group_name": "default"}],
                                visibility="public",
                                observed_at="2026-12-22T10:00:00Z",
                                run_id="r1",
                            )
                        with self.assertRaises(ValueError):
                            FS.upsert_catalog_models(
                                con,
                                domain="safe.example.com",
                                models=[bad_value],
                                source="manual",
                                visibility="authenticated",
                                group_name="default",
                                observed_at="2026-12-22T10:00:00Z",
                                run_id="r1",
                            )
                        with self.assertRaises(ValueError):
                            FS.upsert_station_raw_meta(
                                con,
                                domain="safe.example.com",
                                system_name=bad_value,
                                observed_at="2026-12-22T10:00:00Z",
                                run_id="r1",
                            )
            finally:
                con.close()

    def test_legitimate_long_kebab_and_at_model_ids_accepted(self) -> None:
        """Real model IDs with hyphens (>=48 chars) or Vertex/CF `@` markers must NOT false-positive."""
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            con = FS.open_store(db)
            try:
                with con:
                    n = FS.upsert_quote_facts(
                        con,
                        domain="safe.example.com",
                        quotes=[
                            {
                                "raw_model": "gpt-image-wiro-bytedance--seedream-5-5-uncensored-advanced",
                                "model_slug": "gpt-image-wiro-bytedance--seedream-5-5-uncensored-advanced",
                                "group_name": "default",
                                "kind": "call",
                                "call_cny": 0.12,
                            },
                            {
                                "raw_model": "workers-ai/@cf/openai/gpt-oss-120b",
                                "model_slug": "gpt-oss-120b",
                                "group_name": "default",
                                "kind": "token",
                                "input_cny": 1.0,
                            },
                        ],
                        visibility="public",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                self.assertEqual(n, 2)
            finally:
                con.close()

    # -------------------------------------------------------------- 6. v_public_quotes strict isolation
    def test_v_public_quotes_strict_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            con = FS.open_store(db)
            try:
                with con:
                    FS.upsert_quote_facts(
                        con,
                        domain="pub.example.com",
                        quotes=[
                            {
                                "raw_model": "gpt-5.4",
                                "model_slug": "gpt-5.4",
                                "group_name": "default",
                                "input_cny": 2.0,
                                "is_anomaly": 0,
                            },
                            {
                                "raw_model": "gpt-5.4-glitch",
                                "model_slug": "gpt-5.4",
                                "group_name": "default",
                                "input_cny": 0.0001,
                                "is_anomaly": 1,
                            },
                        ],
                        visibility="public",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                    FS.upsert_quote_facts(
                        con,
                        domain="auth.example.com",
                        quotes=[
                            {
                                "raw_model": "gpt-5.4",
                                "model_slug": "gpt-5.4",
                                "group_name": "private",
                                "input_cny": 1.5,
                                "is_anomaly": 0,
                            },
                        ],
                        visibility="authenticated",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                    FS.upsert_catalog_models(
                        con,
                        domain="catonly.example.com",
                        models=["gpt-5.4"],
                        source="closed_catalog",
                        visibility="public",
                        group_name="default",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                    FS.upsert_quote_facts(
                        con,
                        domain="anomonly.example.com",
                        quotes=[
                            {
                                "raw_model": "gpt-5.4",
                                "model_slug": "gpt-5.4",
                                "group_name": "default",
                                "input_cny": 0.0001,
                                "is_anomaly": 1,
                            },
                        ],
                        visibility="public",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )
                    FS.upsert_catalog_models(
                        con,
                        domain="anomonly.example.com",
                        models=["gpt-5.4"],
                        source="raw_unpriced_catalog",
                        visibility="public",
                        group_name="default",
                        observed_at="2026-12-22T10:00:00Z",
                        run_id="r1",
                    )

                self.assertEqual(
                    con.execute("SELECT domain, raw_model, visibility, is_anomaly FROM v_public_quotes").fetchall(),
                    [("pub.example.com", "gpt-5.4", "public", 0)],
                )
                self.assertEqual(
                    con.execute("SELECT domain, raw_model FROM v_authenticated_quotes").fetchall(),
                    [("auth.example.com", "gpt-5.4")],
                )
                self.assertEqual(
                    sorted(r[0] for r in con.execute("SELECT domain FROM v_catalog_only_domains").fetchall()),
                    ["anomonly.example.com", "catonly.example.com"],
                )
            finally:
                con.close()

    def test_observation_idempotent_replay(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "shadow.db"
            con = FS.open_store(db)
            try:
                with con:
                    first = FS.record_observation(
                        con,
                        event_id="evt_001",
                        domain="obs.example.com",
                        source="raw_snapshot",
                        scope="public_pricing",
                        observed_at="2026-12-22T10:00:00Z",
                        payload_hash="a1b2c3d4e5f60708",
                        run_id="r1",
                    )
                    second = FS.record_observation(
                        con,
                        event_id="evt_001",
                        domain="obs.example.com",
                        source="raw_snapshot",
                        scope="public_pricing",
                        observed_at="2026-12-22T10:00:00Z",
                        payload_hash="a1b2c3d4e5f60708",
                        run_id="r2",
                    )
                self.assertTrue(first)
                self.assertFalse(second)
                self.assertEqual(con.execute("SELECT COUNT(*) FROM observations").fetchone()[0], 1)
            finally:
                con.close()

    def test_sync_prefers_root_domains_in_hash_dedup_and_mirror_merge(self) -> None:
        """Shadow fact store matches build.py: registrable roots beat subdomains in hash dedup and mirror merge."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / "repo"
            repo.mkdir()
            (repo / "config.json").write_text(json.dumps({"hide_after_days": 14, "stale_days": 2}), encoding="utf-8")
            (repo / "seeds.txt").write_text(
                "api.niceai.dev\napac.milorouter.com\napi-eo.ddtnew.com\nddtnew.com\nniceai.dev\nmilorouter.com\n",
                encoding="utf-8",
            )
            t1 = _fresh_iso(-2)
            t2 = _fresh_iso(-1)
            # Hash-identical pairs: niceai.dev and milorouter.com
            _write_gz_json(repo / "data" / "raw" / "api.niceai.dev.json.gz", _sample_raw_snap("api.niceai.dev", fetched_at=t2, system_name="NiceAI"))
            _write_gz_json(repo / "data" / "raw" / "niceai.dev.json.gz", _sample_raw_snap("niceai.dev", fetched_at=t1, system_name="NiceAI"))
            _write_gz_json(repo / "data" / "raw" / "apac.milorouter.com.json.gz", _sample_raw_snap("apac.milorouter.com", fetched_at=t2, system_name="MiloRouter"))
            _write_gz_json(repo / "data" / "raw" / "milorouter.com.json.gz", _sample_raw_snap("milorouter.com", fetched_at=t1, system_name="MiloRouter"))
            # Name-mirror pair with close quote counts (10 vs 11, 90.9% >= 85%): ddtnew.com
            m10 = [{"model_name": f"m{i}", "quota_type": 0, "model_ratio": 1.0, "completion_ratio": 2.0, "enable_groups": ["default"]} for i in range(10)]
            m11 = m10 + [{"model_name": "m10", "quota_type": 0, "model_ratio": 1.0, "completion_ratio": 2.0, "enable_groups": ["default"]}]
            _write_gz_json(repo / "data" / "raw" / "api-eo.ddtnew.com.json.gz", _sample_raw_snap("api-eo.ddtnew.com", fetched_at=t2, system_name="DDTokens", models=m11))
            _write_gz_json(repo / "data" / "raw" / "ddtnew.com.json.gz", _sample_raw_snap("ddtnew.com", fetched_at=t1, system_name="DDTokens", models=m10))

            db = Path(td) / "shadow.db"
            FS.sync_from_repo(repo, db_path=db, run_id="root_pref_run")
            con = FS.open_store(db)
            try:
                priced = sorted(
                    r[0] for r in con.execute("SELECT domain FROM station_decisions WHERE run_id='root_pref_run' AND decision='priced'")
                )
                self.assertEqual(priced, ["ddtnew.com", "milorouter.com", "niceai.dev"])
                aliases = dict(con.execute("SELECT alias_domain, canonical_domain FROM station_alias").fetchall())
                self.assertEqual(aliases["api.niceai.dev"], "niceai.dev")
                self.assertEqual(aliases["apac.milorouter.com"], "milorouter.com")
                self.assertEqual(aliases["api-eo.ddtnew.com"], "ddtnew.com")
            finally:
                con.close()


if __name__ == "__main__":
    unittest.main()

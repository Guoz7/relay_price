"""v2 regression cases. HTTP transport is replaced locally, with no real accounts."""
import json
from pathlib import Path
import tempfile
from unittest import TestCase
from unittest.mock import patch

from procurement.lib.economics import contribution_margin_per_1k_requests, exposure, route_metrics, stress_case
from procurement.lib.routes import identity, route_id
from procurement.stages import stage1_shortlist as s1, stage3_benchmark as b, stage4_portfolio as p
from procurement.stages.stage3_bill_xray import reconcile_bill_xray, _compute_expected_cost_cny
from procurement.tests.test_stage3_4 import _setup_run_dir, _make_station, _make_quote, _sign_gate2, _sign_gate3


DOMAIN = "example.invalid"
MODEL = "deepseek-v4.1-flash"
ROUTE = dict(domain=DOMAIN, model=MODEL, group="default", protocol="chat", price_version="v9")


def save(path, doc):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def fake_http(url, headers, body):
    if "tools" in body:
        if url.endswith("/responses"):
            return 400, {"error": "rejected"}, 15
        return 200, {"choices": [{"message": {"tool_calls": [
            {"function": {"name": "get_exchange_rate"}}]}}]}, 18
    return 200, {"model": MODEL, "choices": [{"message": {"content": "OK"}}],
                 "usage": {"prompt_tokens_details": {"cached_tokens": 20}}}, 50


class RouteTests(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.run_dir = _setup_run_dir(Path(tmp.name), {DOMAIN: _make_station(DOMAIN, "c", "1.2.3.4", 123)},
                                       [_make_quote(DOMAIN, 1, 4)], [dict(domain=DOMAIN, enterprise_score=90)])
        _sign_gate2(self.run_dir, [DOMAIN])
        self.pack = self.run_dir / "stage-2.5" / DOMAIN / "post-login-pack.json"
        self.price = dict(slug=MODEL, price_version="v9", logged_in_verified=True,
                          logged_in_group_name="default", logged_in_input_cny=1, logged_in_output_cny=4)
        self.set_price()
        self.evidence = dict(**ROUTE, actual_topup_cny=10, credited_usd_or_quota=10, effective_fx_cny_per_usd=1,
                             pre_probe_balance_raw=10, post_probe_balance_raw=9,
                             observed_usage={"prompt_tokens": 1000000}, quoted_rates_cny_per_m={"input": 1, "output": 4},
                             ledger=[dict(id="a", type=2, quota=2), dict(id="b", type=6, quota=1)],
                             tri_match_hashes=dict(pre_topup_shot_sha256="a"*64, payment_receipt_sha256="b"*64,
                                                   post_probe_shot_sha256="c"*64))

    def set_price(self, **changes):
        save(self.pack, dict(domain=DOMAIN, deliverable_status="DELIVERABLE_COMPLETE",
                             console_pricing=dict(target_models_logged_in=[dict(self.price, **changes)])))

    def bill(self, **changes):
        return reconcile_bill_xray(self.run_dir, DOMAIN, dict(self.evidence, **changes))

    def benchmark(self, routes=None, dry=False):
        config = self.run_dir.parent / "config.json"
        save(config, {"targets": [dict(domain=DOMAIN, routes=routes or [ROUTE], api_key="dummy-local-only")]})
        with patch.object(b, "_http_post_json", side_effect=fake_http):
            res = b.run_stage3_benchmark(self.run_dir, config, dry_run=dry)
        return res["results_by_domain"][DOMAIN]

    def sign(self, ids):
        _sign_gate3(self.run_dir, [DOMAIN])
        file = self.run_dir / "gates/gate-3.json"
        save(file, dict(load(file), approved_route_ids=ids))

    def release(self):
        return p.run_stage4_portfolio(self.run_dir, require_gate3=True)

    def test_exact_join_and_stale_price(self):
        self.benchmark()
        self.assertEqual(self.bill()["verdict"], "PASS")
        draft = p.run_stage4_portfolio(self.run_dir)
        self.assertFalse(draft["released"])
        self.assertEqual(draft["allocations"][0]["primary"]["protocol"], "chat")
        self.sign([])
        self.assertFalse(self.release()["released"])
        self.sign([route_id(ROUTE)])
        self.assertEqual(self.release()["released_routes"], [ROUTE])
        self.assertEqual(len(load(self.run_dir / "stage-4/channel-manifest.json")["channels"]), 1)
        for changes in [dict(price_version="v10"), dict(logged_in_input_cny=2),
                        dict(logged_in_group_name="cheap"), dict(logged_in_group_name="")]:
            self.set_price(**changes)
            pack = self.release()
            self.assertFalse(pack["released"])
            self.assertTrue(pack["observation_only"])
            self.assertEqual(load(self.run_dir / "stage-4/channel-manifest.json")["channels"], [])

    def test_bill_only_dry_and_mismatches(self):
        self.sign([route_id(ROUTE)])
        self.bill()
        self.assertFalse(self.release()["released"])
        self.benchmark(dry=True)
        self.assertFalse(self.release()["released"])
        for changed in [dict(group="cheap"), dict(price_version="v8"), dict(protocol="responses"),
                        dict(model="other"), dict(group="")]:
            self.benchmark([dict(ROUTE, **changed)])
            self.assertFalse(self.release()["released"])
            self.assertFalse(b.refresh_acceptance_summary(self.run_dir)["accepted_domains"])

    def test_protocol_isolation(self):
        doc = self.benchmark([ROUTE, dict(ROUTE, protocol="responses")])
        self.assertEqual([r["passed"] for r in doc["routes"]], [True, False])
        self.assertFalse(doc["passed"])
        self.assertFalse(doc["cases"][1]["ok"])
        self.assertEqual(identity(dict(ROUTE, group=" "))["group"], "unknown_group")
        self.assertEqual(identity(dict(ROUTE, protocol="openai")), ROUTE)

    def test_separate_groups_and_no_empty_fallback(self):
        allocs = [dict(model=MODEL, primary=dict(ROUTE, group=g, group_name=g, observation_only=False))
                  for g in ("a", "b", "", "unknown_group")]
        out = p._build_channel_manifest("run", allocs, None)["channels"]
        self.assertEqual([r["group"] for r in out], ["a", "b"])
        self.assertEqual(len({r["api_key"] for r in out}), 2)

    def test_fx_conflict_independent_review_and_refunds(self):
        self.assertEqual(self.bill(actual_topup_cny=10.5)["verdict"], "PASS")
        args = dict(actual_topup_cny=11, collector_ref="a", fx_review_confirmed=True)
        self.assertEqual(self.bill(**args, fx_reviewer_ref="a")["verdict"], "FX_CONFLICT_FAIL")
        self.assertEqual(self.bill(**args, fx_reviewer_ref="b")["verdict"], "PASS")
        self.assertEqual(self.bill()["ledger_net"], 1)
        for bad in ([dict(type=2, quota=1), dict(type=6, quota=1)], [dict(type=2, quota=2)],
                    [dict(type=2, quota=1, group="elsewhere")], [dict(type=2, quota=1), dict(type=3, quota=1)]):
            self.assertEqual(self.bill(ledger=bad)["verdict"], "FAIL")

    def test_alias_echo_and_red_line(self):
        with patch.object(b, "_http_post_json", return_value=(200, {"model": MODEL+"-mini",
                          "choices": [{"message": {"content": "OK"}}]}, 50)):
            self.assertFalse(b._run_connectivity_case("", "dummy", MODEL, "chat")["ok"])
        sample = dict(first_content_ms=20000, reasoning_tokens=2, iq_status="PASS", pelican_status="PASS")
        self.assertTrue(b.route_quality([], [sample], True)["quality_passed"])
        for changes in (dict(first_content_ms=20001), dict(reasoning_tokens=0), dict(iq_status="FAIL"),
                        dict(pelican_status="FAIL")):
            self.assertFalse(b.route_quality([], [dict(sample, **changes)], True)["quality_passed"])
        stats = b.route_quality([], [dict(first_content_ms=30)]*20 + [dict(first_content_ms=21000,
                http_status=429, source_429="upstream", recovery_ms=3000, first_attempt_ok=False, retried=True, ok=True)], False)
        self.assertEqual(stats["first_content_p95_ms"], 30)
        self.assertTrue(stats["first_content_stall"])
        self.assertEqual((stats["first_attempt_successes"], stats["retry_rescued"]), (0, 1))
        self.assertEqual((stats["source_429"], stats["recovery_ms"]), (["upstream"], 3000))

    def test_audit_flags_override_generic_subtitle(self):
        st = dict(name="Sub2API", notice_excerpt="template", support_summary="docs",
                  operator_audit=dict(has_custom_brand=False, has_contact=False, has_notice=False))
        self.assertEqual(s1.operator_trust(st), ("LOW_TRUST_BARE_INSTALL", -35))

    def test_alias_excluded_from_draft_and_pilot(self):
        path = self.run_dir / "stage-1/candidate-list.json"
        doc = load(path)
        doc["candidates"][0]["selected_quotes"] = {
            MODEL: dict(raw_model_alias_mismatch=True, group_name="default", protocols=["openai"])}
        save(path, doc)
        portfolio = p.run_stage4_portfolio(self.run_dir)
        self.assertIsNone(portfolio["allocations"][0]["primary"])
        self.assertTrue(portfolio["observation_only"][0]["alias_mismatch"])

    def test_specialists_and_track_a_budget(self):
        rfq_path = self.run_dir / "stage-0/rfq-spec.json"
        rfq = load(rfq_path)
        rfq["models"].append(dict(slug="missing", required=True))
        save(rfq_path, rfq)
        s1.run_stage1(self.run_dir)
        candidates = self.run_dir / "stage-1/candidate-list.json"
        self.assertEqual(load(candidates)["per_model_specialists"][0]["model"], MODEL)
        rfq["models"].pop()
        rfq["procurement_mode"] = "wholesale"
        rfq["budget"]["monthly_cap_cny"] = 1
        frozen = self.run_dir / "inputs/frozen-bundle.json"
        doc = load(frozen)
        doc["market_quotes"][MODEL][0]["channel_tags"] = ["official"]
        save(frozen, doc)
        save(rfq_path, rfq)
        s1.run_stage1(self.run_dir)
        self.assertEqual(load(candidates)["over_budget_watchlist"][0]["domain"], DOMAIN)
        self.assertIsNone(p.run_stage4_portfolio(self.run_dir)["allocations"][0]["primary"])

    def test_account_changes_neither_cluster_nor_primary(self):
        frozen = self.run_dir / "inputs/frozen-bundle.json"
        doc = load(frozen)
        for dom, price, cluster in [("x.invalid", 2, "c"), ("other.invalid", 3, "d")]:
            doc["stations"][dom] = _make_station(dom, cluster, dom, 99)
            doc["market_quotes"][MODEL].append(_make_quote(dom, price, 4))
        for logged in ["x.invalid", "other.invalid", DOMAIN]:
            for dom, st in doc["stations"].items():
                st["vault"] = dict(logged_in=logged == dom, has_api_key=logged == dom)
            save(frozen, doc)
            s1.run_stage1(self.run_dir)
            candidates = load(self.run_dir / "stage-1/candidate-list.json")["candidates"]
            self.assertEqual({r["domain"] for r in candidates}, {DOMAIN, "other.invalid"})
            main = p.run_stage4_portfolio(self.run_dir)["allocations"][0]["primary"]
            self.assertEqual(main["domain"], DOMAIN)
            if logged == "other.invalid":
                self.assertEqual(candidates[0]["procurement_rank"], 2)


class EconomicsTests(TestCase):
    def test_margin_duplicates_and_cache(self):
        rows = [dict(request_id="1", net_revenue_cny=2, compensation_cny=.1,
                     attempts=[dict(net_cost_cny=.2), dict(net_cost_cny=.3), dict(net_cost_cny=.4)]),
                dict(request_id="2", net_revenue_cny=0, attempts=[dict(net_cost_cny=.2)])]
        self.assertEqual(contribution_margin_per_1k_requests(rows), 400)
        self.assertIsNone(contribution_margin_per_1k_requests(rows*2))
        usage = dict(prompt_tokens=1000000, cached_tokens=600000, cache_write_tokens=100000)
        rates = dict(input=1, cache=.1, cache_write=2)
        cost = _compute_expected_cost_cny(usage, rates, True)
        self.assertEqual(cost["uncached_prompt_tokens"], 300000)
        self.assertEqual(cost["expected_cost_cny"], .56)
        self.assertEqual(s1._compute_workload_monthly_cny(1, 2, .1, None, "token", False, None,
                         {"monthly_input_m": 1, "monthly_cache_m": .6}), .46)

    def test_operator_and_model_specific_kpi(self):
        for brand in ("Sub2API", "One API", "New-API"):
            self.assertEqual(s1.operator_trust(dict(name=brand))[0], "LOW_TRUST_BARE_INSTALL")
        self.assertEqual(s1.operator_trust(dict(name="brand"))[0], "WARN_NO_NOTICE_OR_CONTACT")
        self.assertEqual(s1.operator_trust(dict(name="New API", notice_excerpt="hello"))[1], 0)
        def score(gemini):
            return p._compute_wholesale_kpi_score({"infra": {"protocols": {"gemini": gemini}}},
                     {}, MODEL, 10, 20, {}, {"max_bulk_discount_pct": 30}, [MODEL])
        self.assertEqual(score(True), score(False))
        self.assertEqual(score(True)["effective_bulk_monthly_cny"], 10)

    def test_exposure_and_weights(self):
        wallet = dict(unspent_paid_cny=30, non_overlapping_pending_refund_cny=5, daily_net_burn_cny=5)
        self.assertEqual(exposure(wallet, 7)["prepaid_exposure_days"], 7)
        self.assertTrue(exposure(wallet, 6)["large_topup_blocked"])
        self.assertEqual(exposure(dict(wallet, daily_net_burn_cny=0), 7)["exposure_status"], "zero_burn")
        values = dict(target_margin_per_1k=10, requests=[dict(request_id="r", net_revenue_cny=0,
                      attempts=[dict(net_cost_cny=0)])], scores=dict(quality=100, capacity_recovery=0,
                      independence=0, capital_operations=0))
        self.assertEqual(route_metrics(values, wallet, 7)["role_scores"],
                         {"primary": 40, "overflow": 20, "hot_backup": 20})

    def test_dependencies_and_stress(self):
        a = dict(owner_cluster_id="a", infra=dict(ip="1"), operator_entity="a", payment_channel="p", supply_pool="s")
        other = dict(owner_cluster_id="b", infra=dict(ip="2"), operator_entity="b", payment_channel="q", supply_pool="t")
        self.assertTrue(p.check_heterogeneity(a, other)["guaranteed_independent"])
        for k in ("operator_entity", "payment_channel", "supply_pool"):
            self.assertFalse(p.check_heterogeneity(a, dict(other, **{k:a[k]}))["passed"])
        for k in ("owner_cluster_id", "infra", "payment_channel"):
            div = p.check_heterogeneity(a, dict(other, **{k:None}))
            self.assertTrue(div["unknown_independence"])
            self.assertFalse(div["guaranteed_independent"])
        primary = dict(supply_pool="s", sustainable_rpm=100, contribution_margin_per_1k_requests=50,
                       guaranteed_independent=False)
        spare = dict(primary, supply_pool="t", sustainable_rpm=40, guaranteed_independent=True)
        stress = stress_case(dict(model=MODEL, primary=primary, hot_backup=spare))
        self.assertEqual((stress["remaining_rpm"], stress["margin_gap_cny_min"]), (40, 5))

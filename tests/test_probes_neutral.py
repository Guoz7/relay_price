"""Identity-neutrality + secret-hygiene locks for the model-level liveness probes (tools/probes.py).

Red lines (B5/B6): the probe code never branches on a domain; extra targets merge generically and
de-duplicate; every upstream call is capped to a tiny max_tokens; and no plaintext API key may ever reach
data/probe-runs, data/probes.json or data/verifications/*.
"""
from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import probes as P  # noqa: E402
import verifications as V  # noqa: E402

KEY_BASE = "sk-BASEKEY0123456789abcdefABCDEF"
KEY_EXTRA = "sk-EXTRAKEY0123456789abcdefABCDEF"
KEY_ROUTE = "sk-ROUTEKEY0123456789abcdefABCDEF"
ALL_KEYS = (KEY_BASE, KEY_EXTRA, KEY_ROUTE)


def _base_doc() -> dict:
    return {
        "daily_call_cap": 50,
        "targets": [
            {
                "domain": "Shared.example",
                "base_url": "https://shared.example/v1",
                "api_key": KEY_BASE,
                "routes": [{"model": "m1", "protocol": "openai"}],
            }
        ],
    }


def _extra_doc() -> dict:
    return {
        "targets": [
            {
                "domain": "shared.example",
                "base_url": "https://other.example/v1",
                "api_key": KEY_EXTRA,
                "routes": [
                    {"model": "m1", "protocol": "openai"},  # duplicate route -> dropped
                    {"model": "m2", "protocol": "openai"},  # new route -> appended with the extra key
                ],
            },
            {
                "domain": "extra-only.example",
                "base_url": "https://extra-only.example/v1",
                "api_key": KEY_EXTRA,
                "routes": [
                    {"model": "x1", "protocol": "anthropic"},
                    {"model": "x2", "protocol": "openai", "api_key": KEY_ROUTE, "modes": ["check", "tool"]},
                ],
            },
        ]
    }


class NoIdentityBranchTests(unittest.TestCase):
    def test_probe_code_and_workflow_contain_no_operator_domain(self):
        banned = re.compile(r"agentied\.top|odys\.work|odys", re.I)
        for rel in ("tools/probes.py", ".github/workflows/v2-probes.yml"):
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIsNone(banned.search(text), f"{rel} must not hard-code any operator domain")

    def test_evidence_builder_has_no_operator_domain(self):
        text = (ROOT / "v2" / "scripts" / "build_model_evidence.py").read_text(encoding="utf-8")
        self.assertIsNone(re.search(r"agentied\.top|odys\.work", text), "build_model_evidence.py must be identity-neutral")


class MergeTests(unittest.TestCase):
    def test_merge_dedupes_by_domain_base_wins_and_extra_is_liveness_only(self):
        merged = P.merge_probe_configs(_base_doc(), _extra_doc())
        doms = [t["domain"].lower() for t in merged["targets"]]
        self.assertEqual(doms, ["shared.example", "extra-only.example"])
        shared = merged["targets"][0]
        # base credentials / url untouched
        self.assertEqual(shared["api_key"], KEY_BASE)
        self.assertEqual(shared["base_url"], "https://shared.example/v1")
        self.assertEqual([r["model"] for r in shared["routes"]], ["m1", "m2"])
        self.assertNotIn("modes", shared["routes"][0])  # base route keeps its full mode set
        self.assertEqual(shared["routes"][1]["modes"], ["check"])  # extra route: liveness only
        self.assertEqual(shared["routes"][1]["api_key"], KEY_EXTRA)  # keeps its own credential
        extra = merged["targets"][1]
        self.assertEqual(extra["routes"][0]["modes"], ["check"])
        self.assertEqual(extra["routes"][1]["modes"], ["check", "tool"])  # explicit modes respected
        self.assertEqual(merged["daily_call_cap"], 50)
        # inputs are not mutated
        self.assertNotIn("modes", _extra_doc()["targets"][0]["routes"][1])

    def test_merge_without_base_and_with_garbage(self):
        merged = P.merge_probe_configs(None, {"targets": [None, {"domain": ""}, {"domain": "a.example", "routes": [{"model": "z"}]}]})
        self.assertEqual([t["domain"] for t in merged["targets"]], ["a.example"])

    def test_load_config_from_files_and_json_never_echoes_content(self):
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            (td_p / "base.json").write_text(json.dumps(_base_doc()), encoding="utf-8")
            (td_p / "extra.json").write_text(json.dumps(_extra_doc()), encoding="utf-8")
            cfg = P.load_probe_config(td_p / "base.json", [td_p / "extra.json"], json.dumps({"targets": [{"domain": "env.example", "base_url": "u", "api_key": "k-env", "routes": [{"model": "e"}]}]}))
            self.assertEqual([t["domain"].lower() for t in cfg["targets"]], ["shared.example", "extra-only.example", "env.example"])
            # missing base file is fine when extras exist
            cfg2 = P.load_probe_config(td_p / "nope.json", [td_p / "extra.json"], None)
            self.assertEqual(len(cfg2["targets"]), 2)
            with self.assertRaises(ValueError) as cm:
                P.load_probe_config(None, None, '{"api_key": "' + KEY_EXTRA + '" oops')
            self.assertNotIn(KEY_EXTRA, str(cm.exception))
            (td_p / "bad.json").write_text('{"api_key": "' + KEY_EXTRA + '" oops', encoding="utf-8")
            with self.assertRaises(ValueError) as cm2:
                P.load_probe_config(None, [td_p / "bad.json"], None)
            self.assertNotIn(KEY_EXTRA, str(cm2.exception))


class MinimalCostTests(unittest.TestCase):
    def test_max_tokens_are_tiny_and_capped(self):
        for mode in ("check", "tool", "cache"):
            self.assertLessEqual(P.probe_max_tokens(mode), 64)
        self.assertLessEqual(P.probe_max_tokens("check"), 16)
        self.assertLessEqual(P.probe_max_tokens("cache"), 16)

    def test_check_request_payload_uses_capped_max_tokens_and_no_group_header(self):
        seen: list = []

        def fake_urlopen(req, timeout=None):
            seen.append(req)
            raise RuntimeError("stop here")

        with mock.patch.object(P.urllib.request, "urlopen", fake_urlopen):
            P._stream_check_openai("https://x.example/v1", KEY_BASE, "m1")
            P._stream_check_anthropic("https://x.example/v1", KEY_BASE, "m1")
        self.assertEqual(len(seen), 2)
        for req in seen:
            payload = json.loads(req.data.decode("utf-8"))
            self.assertLessEqual(payload["max_tokens"], 16)
            lowered = {k.lower() for k in req.headers}
            self.assertFalse({"x-priority", "x-group", "x-route-group", "new-api-group"} & lowered)


class SecretHygieneTests(unittest.TestCase):
    def _run(self, mode: str, td: Path, fn_name: str, result: dict):
        runs = td / "probe-runs"
        with mock.patch.object(P, fn_name, return_value=result) as m:
            recs = P.run_probes(
                td / "missing-base.json", mode, runs_dir=runs,
                extra_json=json.dumps(_extra_doc()),
            )
        return recs, runs, m

    def test_probe_runs_probes_json_and_verifications_never_contain_keys(self):
        leaky = {
            "ok": False, "http_status": 401, "ttft_ms": None, "total_ms": 12.0, "tpot_ms": None, "finish_reason": None,
            # upstream that echoes the credential back, in raw and Bearer form
            "error": f"invalid key {KEY_EXTRA} / Bearer {KEY_ROUTE} / also sk-ZZZZYYYYXXXX99998888",
        }
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            recs, runs, m = self._run("check", td_p, "_stream_check_openai", leaky)
            self.assertGreaterEqual(m.call_count, 1)
            self.assertTrue(recs)
            files = list(runs.glob("*.jsonl"))
            self.assertTrue(files)
            blob = "".join(f.read_text(encoding="utf-8") for f in files) + json.dumps(recs, ensure_ascii=False)
            for k in ALL_KEYS + ("sk-ZZZZYYYYXXXX99998888",):
                self.assertNotIn(k, blob)
            self.assertIn(P.REDACTED, blob)
            self.assertTrue(all(r.get("max_tokens", 99) <= 16 for r in recs if r.get("mode") == "check"))

            out = td_p / "probes.json"
            P.aggregate_runs(runs, out)
            probes_txt = out.read_text(encoding="utf-8")
            for k in ALL_KEYS:
                self.assertNotIn(k, probes_txt)

            # verifications bridge (import-probes) reads probes.json only
            data_dir = td_p / "data"
            data_dir.mkdir()
            (data_dir / "probes.json").write_text(probes_txt, encoding="utf-8")
            events = V.import_self_probes(data_dir)
            ev_txt = json.dumps(events, ensure_ascii=False)
            for k in ALL_KEYS:
                self.assertNotIn(k, ev_txt)

    def test_extra_routes_are_liveness_only_by_default(self):
        ok = {"ok": True, "http_status": 200, "tool_call_ok": True, "total_ms": 5.0}
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            base = td_p / "base.json"
            base.write_text(json.dumps(_base_doc()), encoding="utf-8")
            calls: list = []

            def fake_tool(target, route):
                calls.append((target["domain"].lower(), route["model"]))
                return dict(ok)

            with mock.patch.object(P, "_tool_and_billing_probe", side_effect=fake_tool):
                P.run_probes(base, "tool", runs_dir=td_p / "r", extra_json=json.dumps(_extra_doc()))
            # base m1 runs; extra-only m2 (check) / x1 (check) are skipped; x2 explicitly allows tool
            self.assertEqual(sorted(calls), [("extra-only.example", "x2"), ("shared.example", "m1")])

    def test_redact_helpers(self):
        secrets = P.collect_secrets({"targets": [{"api_key": KEY_BASE, "routes": [{"api_key": KEY_ROUTE}], "balance_token": "bal-tok-123456"}]})
        self.assertEqual(secrets, {KEY_BASE, KEY_ROUTE, "bal-tok-123456"})
        red = P.redact_obj({"a": [f"x {KEY_BASE} y", {"b": "Bearer abcdefghijkl"}], "n": 3}, secrets)
        self.assertNotIn(KEY_BASE, json.dumps(red))
        self.assertNotIn("abcdefghijkl", json.dumps(red))
        self.assertEqual(red["n"], 3)


class WorkflowWiringTests(unittest.TestCase):
    def test_workflow_passes_extra_secret_through_runner_temp_with_trap(self):
        text = (ROOT / ".github" / "workflows" / "v2-probes.yml").read_text(encoding="utf-8")
        self.assertIn("PROBE_TARGETS_JSON", text)
        self.assertIn("PROBE_TARGETS_EXTRA_JSON", text)
        self.assertIn("$RUNNER_TEMP", text)
        self.assertIn("--extra-config", text)
        self.assertIn("trap 'rm -f", text)
        self.assertIn("set +x", text)
        self.assertNotRegex(text, r"echo[^\n]*PROBE_TARGETS(_EXTRA)?_JSON\"?\s*(?:$|[|>])")


if __name__ == "__main__":
    unittest.main()

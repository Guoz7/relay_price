"""Unified CLI entrypoint for the Enterprise AI API Procurement Workflow (v1.1).

Supports running individual stages (0-4), offline end-to-end packaging
(`--stage all-offline`), deterministic Stage 1 replay verification
(`--replay-stage 1`), Bill X-Ray tri-match reconciliation (`--bill-xray`),
manifest finalization with secret leak scanning (`--finalize-manifest`),
and de-identified L-A feedback export (`--export-feedback`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

# Ensure repo root is importable whether run as `-m procurement.cli.run` or script path.
_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from procurement.feedback.deidentify import export_deidentified_feedback
from procurement.lib.loader import DEFAULT_REPO_ROOT, DEFAULT_RUNS_ROOT
from procurement.lib.manifest import build_manifest, scan_dir_for_secret_leaks
from procurement.stages.stage0_rfq import run_stage0
from procurement.stages.stage1_shortlist import run_stage1
from procurement.stages.stage2_dd import run_stage2
from procurement.stages.stage25_onboarding import (
    init_stage25_onboarding,
    record_post_login_evidence,
    verify_stage25_deliverables,
)
from procurement.stages.stage3_benchmark import run_stage3_benchmark
from procurement.stages.stage3_bill_xray import reconcile_bill_xray
from procurement.stages.stage4_portfolio import run_stage4_portfolio


def _configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def _sha256_file_local(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _read_json_safe(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _extract_run_meta(run_dir: Path, stage0_res: dict[str, Any] | None = None) -> tuple[str, str, str]:
    """Resolve (run_id, data_version, rfq_content_hash) from stage-0 or frozen bundle."""
    spec = _read_json_safe(run_dir / "stage-0" / "spec-validation-report.json")
    frozen = _read_json_safe(run_dir / "inputs" / "frozen-bundle.json")

    run_id = str(
        (stage0_res or {}).get("run_id")
        or spec.get("run_id")
        or run_dir.name
    )
    data_version = str(
        (stage0_res or {}).get("data_version")
        or spec.get("data_version")
        or frozen.get("data_version")
        or "unknown"
    )
    rfq_hash = str(
        (stage0_res or {}).get("rfq_content_hash")
        or (stage0_res or {}).get("rfq_hash")
        or spec.get("rfq_content_hash")
        or ""
    )
    return run_id, data_version, rfq_hash


def _list_artifacts(run_dir: Path) -> list[str]:
    if not run_dir.exists():
        return []
    items: list[str] = []
    for p in sorted(run_dir.rglob("*")):
        if p.is_file():
            items.append(p.relative_to(run_dir).as_posix())
    return items


def _finalize_manifest_action(
    run_dir: Path,
    repo_root: Path,
    stage0_res: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any]]:
    run_id, data_version, rfq_hash = _extract_run_meta(run_dir, stage0_res)
    manifest = build_manifest(
        run_dir=run_dir,
        run_id=run_id,
        data_version=data_version,
        rfq_hash=rfq_hash,
        repo_root=repo_root,
    )
    findings = scan_dir_for_secret_leaks(run_dir)
    key_check = manifest.get("key_leak_check") or {}
    passed = bool(key_check.get("passed", len(findings) == 0)) and len(findings) == 0

    exit_code = 0 if passed else 2
    summary = {
        "action": "finalize-manifest",
        "run_id": run_id,
        "run_dir": str(run_dir),
        "manifest_path": str(run_dir / "manifest.json"),
        "artifact_count": len(manifest.get("artifacts", {})),
        "key_leak_check": {
            "passed": passed,
            "findings_count": len(findings),
            "findings": findings,
        },
        "next_step": (
            "密钥零泄漏扫描通过。若尚未签署人工闸门，请审阅 stage-4/decision-pack.md 与 gates/gate-2-pending.yaml。"
            if passed
            else "ALERT: 检测到疑似密钥泄漏！已阻断放行，请立即清理泄漏文件并轮换密钥。"
        ),
    }
    return exit_code, summary


def _replay_stage1_action(run_dir: Path) -> tuple[int, dict[str, Any]]:
    orig_path = run_dir / "stage-1" / "candidate-list.json"
    if not orig_path.exists():
        return 1, {
            "action": "replay-stage-1",
            "run_id": run_dir.name,
            "run_dir": str(run_dir),
            "error": f"Original candidate-list.json not found: {orig_path}",
            "match": False,
        }

    orig_sha = _sha256_file_local(orig_path)
    res = run_stage1(run_dir, replay=True)

    replay_path = run_dir / "stage-1" / "replay-candidate-list.json"
    if not replay_path.exists() and isinstance(res, dict) and res.get("output_path"):
        candidate_p = Path(str(res["output_path"]))
        if candidate_p.exists():
            replay_path = candidate_p

    if not replay_path.exists():
        return 1, {
            "action": "replay-stage-1",
            "run_id": run_dir.name,
            "run_dir": str(run_dir),
            "original_sha256": orig_sha,
            "error": f"Replay output not found: {replay_path}",
            "match": False,
        }

    replay_sha = _sha256_file_local(replay_path)
    stage_reported_match = res.get("sha256_match") if isinstance(res, dict) else None
    matched = (orig_sha == replay_sha) and (stage_reported_match is not False)

    exit_code = 0 if matched else 3
    return exit_code, {
        "action": "replay-stage-1",
        "run_id": run_dir.name,
        "run_dir": str(run_dir),
        "original_path": str(orig_path),
        "replay_path": str(replay_path),
        "original_sha256": orig_sha,
        "replay_sha256": replay_sha,
        "match": matched,
        "next_step": (
            "确定性重放校验通过（SHA-256 100% 一致）。"
            if matched
            else "ERROR: Stage 1 重放 SHA-256 与原始产物不一致，禁止通过审计！"
        ),
    }


def _emit_output(payload: dict[str, Any], as_json_only: bool = False) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2, default=str))
    if as_json_only:
        return
    next_step = payload.get("next_step")
    if next_step:
        print(f"\n[NEXT] {next_step}", file=sys.stderr)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m procurement.cli.run",
        description="Enterprise AI API Procurement Workflow CLI (v1.1)",
    )
    parser.add_argument(
        "--rfq",
        type=Path,
        default=None,
        help="Path to RFQ YAML/JSON file (runs Stage 0 or starts all-offline).",
    )
    parser.add_argument(
        "--run-id",
        type=str,
        default=None,
        help="Existing procurement run_id under --runs-dir.",
    )
    parser.add_argument(
        "--stage",
        choices=["0", "1", "2", "2.5", "3", "4", "all-offline"],
        default=None,
        help="Stage to execute (0, 1, 2, 2.5, 3, 4, or all-offline).",
    )
    parser.add_argument(
        "--record-post-login",
        type=Path,
        default=None,
        help="Path to post-login evidence JSON to merge into Stage 2.5 for --domain.",
    )
    parser.add_argument(
        "--verify-post-login",
        action="store_true",
        help="Verify Stage 2.5 standardized post-login deliverables & screenshot SHA-256.",
    )
    parser.add_argument(
        "--strict-post-login",
        action="store_true",
        help="Fail with GATE_BLOCKED if any Stage 2.5 post-login deliverable is incomplete.",
    )
    parser.add_argument(
        "--replay-stage",
        type=int,
        choices=[1],
        default=None,
        help="Deterministically replay a stage from frozen-bundle.json (currently supports: 1).",
    )
    parser.add_argument(
        "--secrets",
        type=Path,
        default=None,
        help="Path to private secrets config JSON for Stage 3 real probing.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run Stage 3 benchmark in deterministic dry-run mode (no live HTTP calls).",
    )
    parser.add_argument(
        "--top-k",
        type=int,
        default=None,
        help="Optional top-K limit for Stage 2 and 2.5 (default: all shortlisted stations).",
    )
    parser.add_argument(
        "--require-gate3",
        action="store_true",
        help="Enforce signed Gate 3 approval when running Stage 4.",
    )
    parser.add_argument(
        "--bill-xray",
        type=Path,
        default=None,
        help="Path to Bill X-Ray evidence JSON for tri-match reconciliation.",
    )
    parser.add_argument(
        "--domain",
        type=str,
        default=None,
        help="Target station domain for --bill-xray reconciliation.",
    )
    parser.add_argument(
        "--max-drift-pct",
        type=float,
        default=15.0,
        help="Max allowed billing drift percentage for Bill X-Ray (default: 15.0).",
    )
    parser.add_argument(
        "--finalize-manifest",
        action="store_true",
        help="Generate manifest.json and run secret-leak scan.",
    )
    parser.add_argument(
        "--export-feedback",
        type=Path,
        default=None,
        help="Export strictly de-identified L-A topup evidence to output directory.",
    )
    parser.add_argument(
        "--runs-dir",
        type=Path,
        default=DEFAULT_RUNS_ROOT,
        help=f"Private runs root directory (default: {DEFAULT_RUNS_ROOT}).",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=DEFAULT_REPO_ROOT,
        help=f"Repository root containing _internal_snap and data/ (default: {DEFAULT_REPO_ROOT}).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit pure JSON to stdout without stderr hint line.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    _configure_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)

    runs_dir: Path = args.runs_dir.resolve()
    repo_root: Path = args.repo_root.resolve()

    # Validate mutually compatible action combinations
    has_action = any([
        args.rfq is not None,
        args.stage is not None,
        args.replay_stage is not None,
        args.bill_xray is not None,
        args.record_post_login is not None,
        args.verify_post_login,
        args.finalize_manifest,
        args.export_feedback is not None,
    ])
    if not has_action:
        parser.print_help()
        return 1

    try:
        # 1. `all-offline`: Stage 0 (if --rfq) -> Stage 1 -> Stage 2 -> Stage 4 -> finalize-manifest
        if args.stage == "all-offline":
            stage0_res: dict[str, Any] | None = None
            if args.rfq is not None:
                stage0_res = run_stage0(args.rfq.resolve(), runs_dir, repo_root)
                run_id = str(stage0_res["run_id"])
                run_dir = Path(str(stage0_res.get("run_dir") or (runs_dir / run_id)))
            elif args.run_id:
                run_id = args.run_id
                run_dir = runs_dir / run_id
                if not run_dir.exists():
                    raise FileNotFoundError(f"run_dir not found for run_id={run_id}: {run_dir}")
            else:
                parser.error("--stage all-offline requires --rfq <path> or --run-id <id>")
                return 2

            s1_res = run_stage1(run_dir, replay=False)
            s2_res = run_stage2(run_dir, top_k=args.top_k)
            s25_res = init_stage25_onboarding(run_dir, top_k=args.top_k)
            s4_res = run_stage4_portfolio(run_dir, require_gate3=args.require_gate3)
            exit_code, manifest_summary = _finalize_manifest_action(run_dir, repo_root, stage0_res)

            payload = {
                "action": "all-offline",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "stages": {
                    "stage0": stage0_res,
                    "stage1": {
                        "specialist_count": s1_res.get("specialist_count"),
                        "over_budget_count": s1_res.get("over_budget_count"),
                        "shortlist_count": s1_res.get("shortlist_count"),
                        "review_counts": s1_res.get("review_counts"),
                        "inventory_summary": s1_res.get("inventory_summary"),
                        "input_pool_size": s1_res.get("input_pool_size"),
                        "elimination_summary": s1_res.get("elimination_summary"),
                    } if isinstance(s1_res, dict) else s1_res,
                    "stage2": {
                        "dd_count": s2_res.get("dd_count") or len(s2_res.get("domains", [])),
                        "gate2_template": str(run_dir / "gates" / "gate-2-pending.yaml"),
                    } if isinstance(s2_res, dict) else s2_res,
                    "stage25": {
                        "total_candidates": s25_res.get("total_candidates"),
                        "review_counts": s25_res.get("review_counts"),
                        "verification_only": s25_res.get("verification_only"),
                        "complete_count": s25_res.get("complete_count"),
                        "dossier_path": str(run_dir / "stage-2.5" / "post-login-dossier.md"),
                    } if isinstance(s25_res, dict) else s25_res,
                    "stage4": {
                        "observation_count": len(s4_res["observation_only"]),
                        "released_routes": s4_res["released_routes"],
                        "provisional_pre_pilot": s4_res.get("provisional_pre_pilot"),
                        "decision_pack": str(run_dir / "stage-4" / "decision-pack.md"),
                        "portfolio_manifest": str(run_dir / "stage-4" / "portfolio-manifest.json"),
                        "channel_manifest": str(run_dir / "stage-4" / "channel-manifest.json"),
                    } if isinstance(s4_res, dict) else s4_res,
                },
                "manifest_path": manifest_summary["manifest_path"],
                "key_leak_check": manifest_summary["key_leak_check"],
                "artifacts": _list_artifacts(run_dir),
                "next_step": (
                    f"先复用账号完成 Stage 2.5 会话、同组价格与 Key 权限复核。人工审阅 {run_dir / 'stage-4' / 'decision-pack.md'} "
                    f"与 {run_dir / 'stage-2' / 'dd-report.md'}，并在签署 {run_dir / 'gates' / 'gate-2.yaml'} "
                    f"(由 gate-2-pending.yaml 批准改名) 后执行 Stage 3 实测。上线另需 Gate 3。"
                    if exit_code == 0
                    else manifest_summary["next_step"]
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return exit_code

        # 2. Stage 0 standalone (either `--rfq <path>` alone or `--rfq <path> --stage 0`)
        if args.rfq is not None and (args.stage is None or args.stage == "0"):
            s0_res = run_stage0(args.rfq.resolve(), runs_dir, repo_root)
            run_id = str(s0_res["run_id"])
            run_dir = Path(str(s0_res.get("run_dir") or (runs_dir / run_id)))
            payload = {
                "action": "stage-0",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "result": s0_res,
                "artifacts": [
                    str(run_dir / "inputs" / "frozen-bundle.json"),
                    str(run_dir / "stage-0" / "rfq-spec.json"),
                    str(run_dir / "stage-0" / "spec-validation-report.json"),
                ],
                "next_step": f"请运行 Stage 1 初筛: python -m procurement.cli.run --run-id {run_id} --stage 1",
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        # Remaining commands require --run-id
        if not args.run_id:
            parser.error("This operation requires --run-id <id>")
            return 2

        run_id = args.run_id
        run_dir = runs_dir / run_id
        if not run_dir.exists():
            raise FileNotFoundError(f"run_dir does not exist: {run_dir}")

        # 3. Deterministic Stage 1 replay
        if args.replay_stage == 1:
            exit_code, payload = _replay_stage1_action(run_dir)
            _emit_output(payload, as_json_only=args.json)
            return exit_code

        # 4. Individual stage execution (1, 2, 3, 4)
        if args.stage == "1":
            res = run_stage1(run_dir, replay=False)
            payload = {
                "action": "stage-1",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "result": res,
                "artifacts": [
                    str(run_dir / "stage-1" / "candidate-list.json"),
                    str(run_dir / "stage-1" / "eliminated-list.json"),
                    str(run_dir / "stage-1" / "shortlist-report.md"),
                ],
                "next_step": f"请运行 Stage 2 离线尽调: python -m procurement.cli.run --run-id {run_id} --stage 2",
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        if args.stage == "2":
            res = run_stage2(run_dir, top_k=args.top_k)
            payload = {
                "action": "stage-2",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "result": res,
                "artifacts": [
                    str(run_dir / "stage-2" / "dd-summary.json"),
                    str(run_dir / "stage-2" / "dd-report.md"),
                    str(run_dir / "gates" / "gate-2-pending.yaml"),
                ],
                "next_step": (
                    f"先完成 Stage 2.5 已有账号和同组价格复核，再人工审阅尽调报告并签署 Gate 2 ({run_dir / 'gates' / 'gate-2-pending.yaml'} -> gate-2.yaml)，"
                    f"然后运行 Stage 3 实测: python -m procurement.cli.run --run-id {run_id} --stage 3 --secrets <secrets.json>"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        if args.stage == "2.5":
            dom_list = [args.domain] if args.domain else None
            res = init_stage25_onboarding(run_dir, top_k=args.top_k, domains=dom_list)
            payload = {
                "action": "stage-2.5",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "result": res,
                "artifacts": [
                    str(run_dir / "stage-2.5" / "onboarding-summary.json"),
                    str(run_dir / "stage-2.5" / "post-login-dossier.md"),
                ],
                "next_step": (
                    f"已初始化 Stage 2.5 登录态标准化交付包 ({res['complete_count']}/{res['total_candidates']} 完成)。"
                    f"先复核已有会话和目标分组，留存 4 视图截图后用 --record-post-login 写入实见数据。付费点测须经 Gate 2。"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        if args.record_post_login is not None:
            if not args.domain:
                parser.error("--record-post-login requires --domain <domain>")
                return 2
            ev_path = args.record_post_login.resolve()
            ev_data = json.loads(ev_path.read_text(encoding="utf-8"))
            res = record_post_login_evidence(run_dir, domain=args.domain, evidence=ev_data)
            payload = {
                "action": "record-post-login",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "domain": args.domain,
                "result": res,
                "next_step": (
                    f"已更新 {args.domain} 登录后实景交付单（状态: {res['deliverable_status']}）。"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        if args.verify_post_login:
            res = verify_stage25_deliverables(run_dir, strict=args.strict_post_login)
            payload = {
                "action": "verify-post-login",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "result": res,
                "next_step": (
                    "Stage 2.5 登录态标准化交付全部达标！"
                    if res.get("all_complete")
                    else f"尚有 {res['total_candidates'] - res['complete_count']} 家未完成登录态取证，请补齐后再交付。"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        if args.stage == "3":
            res = run_stage3_benchmark(
                run_dir,
                secrets_config_path=args.secrets.resolve() if args.secrets else None,
                dry_run=args.dry_run,
            )
            payload = {
                "action": "stage-3",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "dry_run": args.dry_run,
                "result": res,
                "next_step": (
                    f"请对各试跑站点执行 Bill X-Ray 三单对账: "
                    f"python -m procurement.cli.run --run-id {run_id} --bill-xray <evidence.json> --domain <domain>"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        if args.stage == "4":
            res = run_stage4_portfolio(run_dir, require_gate3=args.require_gate3)
            payload = {
                "action": "stage-4",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "require_gate3": args.require_gate3,
                "result": res,
                "artifacts": [
                    str(run_dir / "stage-4" / "portfolio-manifest.json"),
                    str(run_dir / "stage-4" / "channel-manifest.json"),
                    str(run_dir / "stage-4" / "decision-pack.md"),
                ],
                "next_step": (
                    f"请审阅 {run_dir / 'stage-4' / 'decision-pack.md'} 并在签署 Gate 3 后执行 "
                    f"--finalize-manifest 与 --export-feedback。"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        # 5. Bill X-Ray tri-match reconciliation
        if args.bill_xray is not None:
            if not args.domain:
                parser.error("--bill-xray requires --domain <domain>")
                return 2
            evidence_path = args.bill_xray.resolve()
            evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
            res = reconcile_bill_xray(
                run_dir=run_dir,
                domain=args.domain,
                evidence=evidence,
                max_drift_pct=args.max_drift_pct,
            )
            payload = {
                "action": "bill-xray",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "domain": args.domain,
                "result": res,
                "next_step": (
                    f"已更新 {run_dir / 'stage-3' / 'acceptance-summary.json'} 与 "
                    f"{run_dir / 'gates' / 'gate-3-pending.yaml'}。先运行未签批的 Stage 4 核对路线和版本，再人工签署 Gate 3。"
                ),
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        # 6. Finalize manifest + secret leak check
        if args.finalize_manifest:
            exit_code, payload = _finalize_manifest_action(run_dir, repo_root)
            _emit_output(payload, as_json_only=args.json)
            return exit_code

        # 7. Export strictly de-identified L-A feedback
        if args.export_feedback is not None:
            out_dir = args.export_feedback.resolve()
            exported_path = export_deidentified_feedback(run_dir, out_dir)
            payload = {
                "action": "export-feedback",
                "run_id": run_id,
                "run_dir": str(run_dir),
                "exported_path": str(exported_path),
                "next_step": "脱敏 L-A 源数据已导出，可交由下次 build_model_evidence.py 消费。",
            }
            _emit_output(payload, as_json_only=args.json)
            return 0

        parser.error("Unsupported argument combination.")
        return 2

    except PermissionError as exc:
        _emit_output(
            {
                "error": "GATE_BLOCKED",
                "detail": str(exc),
                "run_id": args.run_id,
                "next_step": "请先完成对应人工 Gate 签字（gate-2.yaml / gate-3.yaml）后再执行。",
            },
            as_json_only=args.json,
        )
        return 4
    except Exception as exc:
        _emit_output(
            {
                "error": type(exc).__name__,
                "detail": str(exc),
                "run_id": args.run_id,
            },
            as_json_only=args.json,
        )
        return 1


if __name__ == "__main__":
    sys.exit(main())

"""Solidified Wave 3: 10+ parallel DeepSeek 4.1 (`agentied/deepseek-v4.1-flash`) post-login
multi-agent audit swarm over all Stage 2.5 DELIVERABLE_COMPLETE stations.

Spawns:
  - 1 dedicated DS 4.1 auditor per DELIVERABLE_COMPLETE Stage 2.5 station
  - PORTFOLIO-RANKING strategist (cross-station 3-model cost/coverage/allocation)
  - RISK-AND-GAPS red-team auditor (currency/rate traps, redirects, evidence boundaries)
  - T2-SCALE-PLANNER ops auditor (pipeline solidification & T2 queue rollout)

Usage:
  py -3.12 tools/run_ds41_postlogin_swarm.py --run-id proc-20261211T133947Z-79bd22ce
"""
from __future__ import annotations

import argparse
import concurrent.futures
import glob
import json
import os
import pathlib
import subprocess
import time
from typing import Any

DEFAULT_RUNS_ROOT = pathlib.Path(r"d:\workspace\中转\procurement-runs")


def resolve_codex_exe() -> str:
    pattern = os.path.expandvars(r"%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe")
    matches = sorted(glob.glob(pattern))
    if matches:
        return matches[-1]
    return r"C:\Users\54736\AppData\Local\pnpm\bin\codex.cmd"


CODEX_BIN = resolve_codex_exe()


def call_ds41(agent_id: str, target: str, prompt: str, out_dir: pathlib.Path, timeout: int = 120) -> dict[str, Any]:
    t0 = time.time()
    out_file = out_dir / f"{agent_id}_{target.replace('/', '_')}.md"
    if out_file.exists():
        out_file.unlink()
    try:
        proc = subprocess.run(
            [
                CODEX_BIN,
                "exec",
                "-m",
                "agentied/deepseek-v4.1-flash",
                "-c",
                'model_reasoning_effort="low"',
                "-s",
                "read-only",
                "--ephemeral",
                "--skip-git-repo-check",
                "-C",
                os.environ["TEMP"],
                "-o",
                str(out_file),
                "-",
            ],
            input=prompt,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        txt = out_file.read_text(encoding="utf-8", errors="replace").strip() if out_file.exists() else ""
        if not txt:
            txt = (proc.stdout or proc.stderr or "").strip()
        dur = round(time.time() - t0, 1)
        print(f"[{agent_id}] {target:24s} rc={proc.returncode} bytes={len(txt)} dur={dur}s", flush=True)
        return {"id": agent_id, "target": target, "rc": proc.returncode, "bytes": len(txt), "dur_s": dur, "output": txt}
    except subprocess.TimeoutExpired:
        dur = round(time.time() - t0, 1)
        print(f"[{agent_id}] {target:24s} TIMEOUT {dur}s", flush=True)
        return {"id": agent_id, "target": target, "rc": -1, "bytes": 0, "dur_s": dur, "output": "TIMEOUT"}


def load_completed_packs(run_dir: pathlib.Path) -> list[dict[str, Any]]:
    packs: list[dict[str, Any]] = []
    stage25 = run_dir / "stage-2.5"
    for p in sorted(stage25.glob("*/post-login-pack.json")):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        if d.get("deliverable_status") == "DELIVERABLE_COMPLETE":
            packs.append(d)
    return packs


def main() -> None:
    ap = argparse.ArgumentParser(description="10+ parallel DeepSeek 4.1 Stage 2.5 post-login audit swarm")
    ap.add_argument("--run-id", required=True)
    ap.add_argument("--runs-root", default=str(DEFAULT_RUNS_ROOT))
    ap.add_argument("--out-dir", default="")
    ap.add_argument("--timeout", type=int, default=120)
    args = ap.parse_args()

    t_all = time.time()
    run_dir = pathlib.Path(args.runs_root) / args.run_id
    out_dir = pathlib.Path(args.out_dir) if args.out_dir else (run_dir / "stage-3.5-ds41-audit")
    out_dir.mkdir(parents=True, exist_ok=True)

    packs = load_completed_packs(run_dir)
    print(f"LOADED_DELIVERABLE_COMPLETE_PACKS={len(packs)}", flush=True)
    if not packs:
        raise SystemExit("No DELIVERABLE_COMPLETE Stage 2.5 packs found.")

    tasks: list[tuple[str, str, str]] = []
    compact_all: list[dict[str, Any]] = []
    idx = 1

    for d in packs:
        dom = str(d.get("domain") or "unknown")
        slim = {
            "domain": dom,
            "deliverable_status": d.get("deliverable_status"),
            "account": d.get("account"),
            "console_wallet": d.get("console_wallet"),
            "console_pricing": d.get("console_pricing"),
            "console_tokens": d.get("console_tokens"),
            "screenshots": {
                k: {
                    "status": v.get("status"),
                    "bytes": v.get("bytes"),
                    "notes": v.get("notes"),
                    "sha256_prefix": str(v.get("sha256", ""))[:12],
                }
                for k, v in (d.get("screenshots") or {}).items()
            },
        }
        compact_all.append(slim)
        aid = f"DS-{idx:02d}"
        idx += 1
        prompt = f"""你是采购总指挥派出的 DeepSeek 4.1 登录后实证审计专员 `{aid}`，负责审计已完整交付 Stage 2.5 的站点 `{dom}`。
严禁调用任何工具，仅依据下方真实 `post-login-pack.json`（不编造任何未出现数据），用简洁中文输出（<=220字）：
1. **交付完备性核查**：账号登录态、UID、隔离测试 Key（`proc-v12-probe`）绑定分组、4 张截图状态/URL/字节数是否健康（标注是否有过小/空白/落到概览页的风险）。
2. **登录后真实报价核验**：逐一列出 `gemini-4-carbon`、`gemini-4-argon`、`gemini-3.8-flash` 的实见输入/输出人民币单价、绑定分组、钱包汇率（`topup_exchange_rate_cny_per_usd`）与支付方式；指出是否存在高倍率陷阱、超低汇率异常（如 `price=0.1` 需实充值核验）、按次计费或模型缺失。
3. **采购评级（P0主力 / P1热备 / P2观察 / 淘汰）**：一句话理由（必须区分“已验证登录态 `/api/pricing`”与“尚未做真实充值/扣费/TTFT实测”）。

登录后实证包：
{json.dumps(slim, ensure_ascii=False)}"""
        tasks.append((aid, dom, prompt))

    # Cross-site strategist 1: Portfolio Ranking
    aid_port = f"DS-{idx:02d}"
    idx += 1
    tasks.append((
        aid_port,
        "PORTFOLIO-RANKING",
        f"""你是采购总指挥派出的 DeepSeek 4.1 组合编排专员 `{aid_port}`。
严禁调用任何工具，仅基于以下 {len(compact_all)} 家已完成 Stage 2.5 登录后实证的站点数据，输出中文结论（<=360字）：
1. 按 `gemini-4-carbon`、`gemini-4-argon`、`gemini-3.8-flash` 三型号综合成本与全覆盖度排名（明确剔除高价陷阱或缺失核心型号的站点，并单列 `topup_exchange_rate_cny_per_usd < 0.5` 需充值核验的站）。
2. 给出推荐的 **P0 主供（2家）+ P1 热备（2-3家）+ 兜底** 组合（注明推荐分组、登录态实见单价，以及小额实扣验证优先级）。
3. 明确列出哪些站点适合做纯 Flash/Argon 补充而不适合做 Carbon 主供。

汇总数据：
{json.dumps(compact_all, ensure_ascii=False)}""",
    ))

    # Cross-site strategist 2: Red-team Risk & Evidence Boundaries
    aid_risk = f"DS-{idx:02d}"
    idx += 1
    tasks.append((
        aid_risk,
        "RISK-AND-GAPS",
        f"""你是采购总指挥派出的 DeepSeek 4.1 红队风控审计专员 `{aid_risk}`。
严禁调用任何工具，仅基于以下 {len(compact_all)} 家已完成 Stage 2.5 登录实证的站点数据，做红队挑刺（<=360字）：
1. **币种/汇率与充值入口风险**：列出 `topup_exchange_rate_cny_per_usd != 1.0` 或仅见 `redeem_code`（无支付宝/微信）的站点，提示“账面 price 字段不等于真实充值实付汇率”的核验动作。
2. **截图与价格陷阱检查**：检查 4 视图截图字节数与落地 URL（例如某站 `03_pricing_logged_in` 落到 `/dashboard/overview` 或字节偏小），以及按次计费/缺型号/37.5x 高价风险。
3. **严格证据边界**：明确区分已完成（登录、建隔离 Key、4 截图、登录后 `/api/pricing`）与尚未完成（真实充值、实扣 token 账单核对、TTFT/TPS 延迟实测），不得越界宣称已通过生产验收。

汇总数据：
{json.dumps(compact_all, ensure_ascii=False)}""",
    ))

    # Cross-site strategist 3: T2 Scale-Out & Ops Solidification
    aid_ops = f"DS-{idx:02d}"
    tasks.append((
        aid_ops,
        "T2-SCALE-OPS",
        f"""你是采购总指挥派出的 DeepSeek 4.1 规模化流水线审计专员 `{aid_ops}`。
严禁调用任何工具，结合当前 Stage 2.5 已完成的 {len(compact_all)}/39 批交付实证及本批次剩余未入库状态（`catapi.catcard.uk` 已完成 HTTP 登录与建 Key 但 `maomiapi.com` Playwright 超时；`aruhub.com` 触发拼图 CAPTCHA 须人工放行；`pro.gemai.cc` 验证码在独立 session 报失效），输出简洁中文建议（<=260字）：
1. 总结本轮固化后的 `email-mcp` 批量接码 + HTTP 优先流水线在扩大到 Top-39 与全量 T2 队列时的 3 条关键工程防线（含 CAPTCHA 隔离、同 session 验证码、并发落盘锁）。
2. 给出下一批小额充值实扣（Stage 3）优先挑哪 3 家站点、每家建议测哪 3 个指标（实扣账单误差、缓存命中计费、TTFT/TPS）。

当前已交付站点域名与汇率概览：
{json.dumps([{"domain": c["domain"], "rate": (c.get("console_wallet") or {}).get("topup_exchange_rate_cny_per_usd"), "group": (c.get("console_tokens") or {}).get("key_group")} for c in compact_all], ensure_ascii=False)}""",
    ))

    print(f"DISPATCHING {len(tasks)} PARALLEL DS 4.1 AGENTS...", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(tasks)) as ex:
        futs = [ex.submit(call_ds41, aid, tgt, prm, out_dir, args.timeout) for aid, tgt, prm in tasks]
        results = [f.result() for f in futs]

    ok_cnt = sum(1 for r in results if r["rc"] == 0 and r["bytes"] > 20)
    summary = {
        "run_id": args.run_id,
        "complete_packs_audited": len(packs),
        "total_agents": len(results),
        "ok_agents": ok_cnt,
        "total_dur_s": round(time.time() - t_all, 1),
        "results": results,
    }
    (out_dir / "ds_postlogin_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"WAVE3_DS_DONE ok={ok_cnt}/{len(results)} dur={summary['total_dur_s']}s out={out_dir}", flush=True)


if __name__ == "__main__":
    main()

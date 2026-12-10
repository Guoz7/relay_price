# 企业级 AI API 采购工作流 SOP（v1.1）

基于 `relay-compare` 本地快照与多维风控证据，将中转站筛选、合规尽调、低成本实测、三单账单对账与三异构主备编排固化为**可审计、可重放、零密钥泄密**的标准作业程序。

---

## 1. 总体架构与阶段流转

```
[RFQ 模板] ─▶ Stage 0 (立项 & 冻结输入)
                  │  inputs/frozen-bundle.json (SHA-256 锁定)
                  ▼
              Stage 1 (确定性初筛 & 同源去重)
                  │  会计恒等式: sum(eliminations) + shortlist == input_pool_size
                  ▼
              Stage 2 (纯离线 7 关尽调留证)
                  │  生成 gates/gate-2-pending.yaml (预审可同步产 Stage 4 草案)
                  ▼
         ═══════[ Gate 2: 人工签署充值试跑授权 ]═══════
                  │  approve 预算上限 + 白名单域名 -> gates/gate-2.yaml
                  ▼
              Stage 3 (5 类微额探活 + Bill X-Ray 三单对账)
                  │  强制 collect_secrets + redact_obj；缺三单哈希直接判 FAIL
                  ▼
         ═══════[ Gate 3: 人工签署综合验收与上线 ]═══════
                  │  approve 最终主备组合 -> gates/gate-3.yaml
                  ▼
              Stage 4 (三异构主备编排 & 占位符渠道清单)
                  │  强制异构: 不同 ownerCluster / IP / ASN(CDN)
                  ▼
       [ --finalize-manifest ] ──▶ [ --export-feedback ]
       (SHA-256 资产清单 + 密钥零泄漏扫描)   (严格白名单 L-A 脱敏反哺)
```

---

## 2. 隐私与安全隔离原则

1. **运行目录物理隔离**：所有采购运行产物默认写入仓库外独立目录 `../procurement-runs/<run_id>/`（即 `DEFAULT_RUNS_ROOT`），**绝不默认写入公开 Git 仓库**。`.gitignore` 末尾已强制添加 `procurement-runs/` 防护。
2. **密钥零落盘**：
   - Stage 3 实测前强制读取独立的私有 `--secrets <path>`，执行后立即经过 `collect_secrets` + `redact_obj` 脱敏再写入 `stage-3/benchmark-*.json`。
   - Stage 4 输出的 `stage-4/channel-manifest.json` 仅保留 `${SECRET_KEY_<DOMAIN>}` 占位符，严禁写入明文 Key。
   - `--finalize-manifest` 对整个 `run_dir` 执行正则与已知密钥扫描（`sk-*`、`Bearer *`、私钥头等），一旦命中立即返回**非 0 退出码**阻断放行。
3. **绝对零自营加权**：Stage 1 评分仅读取公开客观维度（价格性价比、稳定性与延迟、汇率/试跑证据、基础设施与站龄、30 天价格异动扣分），严禁读取 `isSelfOperated`。
4. **反哺数据严格白名单**：`--export-feedback` 仅导出经过三单实证的 `L-A` 充值汇率客观记录到源数据目录（如 `data/ops/procurement-feedback/`），绝不写入 `evidence-stations.json` 构建产物，也绝不泄露 RFQ 预算、候选排序或内部采购价。

---

## 3. 标准作业流程（SOP）

### Step 1：从模板新建 RFQ
复制 `procurement/templates/rfq-spec-template.yaml` 为业务项目文件（建议置于私有目录如 `../procurement-runs/rfq-my-project.yaml`），按需填写：
- `models`：目标模型 `slug`、月预估 token 权重与 `required: true/false`
- `budget`：`monthly_cap_cny`（月预算上限）与 `pilot_per_station_cny`（单站试跑上限）
- `sla`：`min_uptime30d` 等稳定性底线
- `compliance`：`allowed_rate_grades`（默认排除 `L-D`）、`banned_channel_tags`（如 `official_reverse`、`kiro`、`welfare_free`）、`min_domain_age_days`、`min_support_grade`、`max_min_topup_cny`、`max_price_hike_30d_pct`
- `portfolio`：`primary_count`、`hot_backup_count`、`require_heterogeneous: true`

### Step 2：一键离线生成初筛、尽调与预审决策包（零网络、零花费）
```powershell
py -3.12 -m procurement.cli.run --rfq ..\procurement-runs\rfq-my-project.yaml --stage all-offline
```
该命令依次执行 **Stage 0 → Stage 1 → Stage 2 → Stage 4（预审草案 `provisional_pre_pilot: true`）→ `--finalize-manifest`**，输出 `run_id`、`run_dir` 与完整资产清单：
- `stage-1/shortlist-report.md`：淘汰漏斗与 Top 候选对比表
- `stage-2/dd-report.md`：7 关证据详情、别名漂移、30 天涨价与同源关联簇
- `stage-4/decision-pack.md`：三异构主备预审草案、TCO 对比与三方评审要点
- `gates/gate-2-pending.yaml`：待签字充值试跑授权模板

### Step 3：人工签署 Gate 2（充值试跑授权）
1. 审阅 `stage-2/dd-report.md` 中列出的 `manual_checks_required`（开票主体、人工钱包页截图留证）。
2. 将 `gates/gate-2-pending.yaml` 复制为 `gates/gate-2.yaml`，填入：
   - `approved: true`
   - `approver`、`approved_at`
   - `authorized_pilot_budget_cny`（> 0）
   - `approved_domains`（批准试跑域名白名单）

> 未签署 `gate-2.yaml` 时执行 Stage 3 会直接被 `PermissionError` 阻断。

### Step 4：执行 Stage 3 标准化微额实测与 Bill X-Ray 三单对账
1. **先用 `--dry-run` 演练验证流程**（可选）：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --stage 3 --dry-run
   ```
2. **使用真实试跑 Key 执行 5 类微额探活**（`max_tokens <= 64`，仅测试 Gate 2 白名单域名且受预算封顶保护）：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --stage 3 --secrets ..\procurement-runs\secrets.local.json
   ```
3. **执行 Bill X-Ray 三单匹配防造假对账**（必须提供 `balance_api_verified: true` 或充值前截图/支付凭证/探活后余额三单 SHA-256 哈希，否则自动判 `FAIL`）：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --bill-xray ..\procurement-runs\bill-evidence-example.json --domain example.com
   ```
   - 漂移率 `<= 15%` 且三单齐备 → `PASS`
   - `15% < drift <= 30%` → `CONDITIONAL`
   - `> 30%` 或三单不全 → `FAIL`（单次样本 < ¥1 时自动附带小样本外推警示）

### Step 5：人工签署 Gate 3 与生成正式主备决策包
1. 根据 `stage-3/acceptance-summary.json` 与预填的 `gates/gate-3-pending.yaml`，签署生成 `gates/gate-3.yaml`（`approved: true` + `approved_portfolio_domains`）。
2. 重新生成正式版 Stage 4 主备编排（强制 `--require-gate3` 校验，仅纳入真实 `PASS`/`CONDITIONAL` 站点并校验证照三异构）：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --stage 4 --require-gate3
   ```
3. 封口生成最终 `manifest.json` 并执行全目录密钥零泄漏扫描：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --finalize-manifest
   ```
4. 导出严格脱敏的 `L-A` 充值汇率反哺文件（仅允许白名单客观汇率记录）：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --export-feedback data\ops\procurement-feedback
   ```

---

## 4. 确定性复现审计（Replay Audit）

即使数月后公开快照 `_internal_snap/` 已更新覆盖，仍可凭借冻结的 `inputs/frozen-bundle.json` 100% 确定性重放 Stage 1 并校验 `candidate-list.json` 的 SHA-256 指纹：

```powershell
py -3.12 -m procurement.cli.run --run-id <RUN_ID> --replay-stage 1
```
- 若 `replay-candidate-list.json` 与原始 `candidate-list.json` 的 SHA-256 完全一致，退出码为 `0`。
- 若存在任何字节漂移或非确定性行为，返回非 `0` 退出码并拒绝审计通过。

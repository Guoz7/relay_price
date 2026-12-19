# 企业级 AI API 采购工作流 SOP（v2.0）

基于 `relay-compare` 本地快照与多维风控证据，将中转站筛选、合规尽调、**注册账号登录态实景取证（Stage 2.5）**、低成本实测、三单账单对账与三异构主备编排固化为**可审计、可重放、零密钥泄密、登录后标准化交付**的标准作业程序。

---

## v2.0 采购与验收口径

离线报告用于选下一条要验证的路线。只有 `released_routes` 和签批后重新生成的非空 `channel-manifest.json.channels` 才表示通过采购程序。该程序不部署、不充值、不自动切流。历史 `selected_domains`、`rank`、站级摘要和预审角色仍供看板展示，不能用作生产白名单。

### 发现与排序

- `review_order` 和旧字段 `rank` 优先利用既有账号、Key 和监控，`procurement_rank` 只依据观察标记、同组失败、客观分和域名。同簇去重和主选使用采购顺序。批发另按证据层及批发 KPI 排序，协议分按目标模型族计算。
- `per_model_specialists` 保留缺少其他必选型号的报价线索，需另开单模型 RFQ。A 轨启用零售上限例外时，超限项保留展示并列入 `over_budget_watchlist`。这类观察项、空组和别名漂移不进入推荐试跑模板。原漏斗分母不变。
- 默认品牌 New API、One API、Sub2API 同时无公告和客服渠道时标 `LOW_TRUST_BARE_INSTALL`，扣 35 分。其他缺公告和客服的站标 `WARN_NO_NOTICE_OR_CONTACT`，扣 8 分。以上为本版评分参数。Astra 优先采用最近本地 gpt63-audit 批次的品牌、公告和联系三个布尔值，保留来源，避免模板副标题冒充公告。缺少站点资料标 UNKNOWN。扣分用于排查优先级。
- 旧版 schema 1.1 的重放复用历史计费和排序分支，升级须新开批次，避免覆盖已交付记录。

### 路线、证据和授权

1. 在 `targets[].routes[]` 登记逐组授权配置，同域放在一个 target，每条写明 `group`、`model`、`protocol`、`price_version`，可单独指定相应测试 Key。域名沿用 target。账单证据顶层写相同四字段，域名取 CLI 参数。五元组按域名小写、组名、型号、协议和价格版本精确匹配，openai 规范成 chat，openai-response 规范成 responses。组名区分大小写，空组标 `unknown_group`，缺坐标仅观察。
2. 在 Stage 2.5 登录价条目记录 `price_version`，缺省取冻结快照的 data_version。价格变化须更换版本。Stage 4 对照当前登录组、型号、协议、实际单价和版本，依赖登录证据完整状态。换组、变价、演练、缺实测、未签批不得生成可用渠道。Gate 2 签字和实充确认仍分开。
3. Stage 3 按路线报告 Chat 和 Responses 的工具结果。连通性回显必须完全相同。非流式 JSON 取首个完整有效内容耗时，不能当作 SSE 首字实测。将已有流式或重试证据放入路线的 `observations`，每条重复完整五元组，可含 `first_content_ms`、`first_attempt_ok`、`retried`、`ok`、`http_status`、`source_429`、`recovery_ms`、`reasoning_tokens`、`iq_status`、`pelican_status`。只汇总同路线记录，保留样本数、P95、429 来源和最长恢复耗时。单次超过 20000 ms 即否决，重试救回单列。Astra 或 RFQ 型号显式设 `require_anti_degradation: true` 时要求有正推理量且 IQ、Pelican 均为 PASS。其他型号的明确 IQ、Pelican 失败同样否决。未提供的外部证据不会自动生成。
4. 账单使用 `ledger` 中整数原始额度 `quota`，按 type 2 减 type 6，必须等于余额差且大于零。同一窗口附账号代号、请求 ID、单位及唯一流水 ID。无流水仍可看旧漂移结论，不可用于正式采购。充值实付除以到账额度与填报汇率偏差超过 5% 返回 `FX_CONFLICT_FAIL`。例外须独立复核，填写 `fx_review_confirmed: true` 和不同的 `collector_ref`、`fx_reviewer_ref`。程序检查字段，原件及人员身份由复核人确认。
5. 先运行未签批的 Stage 4 生成路线 ID 对照表。人工签署 Gate 3 时逐条审阅 `approved_route_ids` 和域名，再以 `--require-gate3` 重算。缺少授权的路线保留观察，渠道按五元组独立占位。正式验收仍执行下文跨日、计费样本和否决规则，人工确认样本来源、质量和独立财务复核。

### 成本、容量与风险

月度输入默认含缓存，未缓存输入按 max(0, 总输入 − 读 − 写) 计算。RFQ 读写量为 `monthly_cache_m` 和 `monthly_cache_write_m`，输入已经排除缓存时用 `input_includes_cache: false`。账单 usage 使用 `prompt_tokens`、`cached_tokens` 或 `cache_read`、`cache_write_tokens` 或 `cache_write`。缓存写价单列 `cache_write`，缺项按输入价估算。85/15 仅为月费情景，最高充值优惠不计入实际毛利。

RFQ 的 `portfolio.route_metrics` 为五元组记录数组。每条录入运营主体 `operator_entity`、发卡通道 `payment_channel`、供货池 `supply_pool`、可持续请求量 `sustainable_rpm` 和脱敏结算记录 `requests`。每个原始请求一行，包括失败，填写唯一 `request_id`、净收入 `net_revenue_cny`、未从收入扣除的补偿 `compensation_cny`，以及全部尝试 `attempts[].net_cost_cny`（含重试、救援）。千次贡献毛利等于净收入合计减补偿和全部尝试净成本后乘 1000，再除原始请求数。重复请求或成本缺失显示待核。

| 角色 | 履约 | 毛利 | 峰值及恢复 | 独立性 | 资金运营 |
|---|---:|---:|---:|---:|---:|
| 主力 primary |40|20|15|15|10|
| 走量 overflow |20|40|20|5|15|
| 备灾 hot_backup |20|10|25|35|10|

`scores` 填写经复核的 0–100 分 `quality`、`capacity_recovery`、`independence`、`capital_operations`。毛利分按实算值相对于 `target_margin_per_1k` 的百分比截在 0–100。资料不足时保留原排序，缺值不假装实测。

`portfolio.operator_wallets` 以主体代号为键，先跨站汇总去重。敞口天数等于 `unspent_paid_cny` 加 `non_overlapping_pending_refund_cny` 后除以 `daily_net_burn_cny`。超过 `portfolio.max_prepaid_exposure_days`、零消耗或口径未知时阻断大额续充建议，资金分归零。未配置上限时不猜阈值。

三角色两两检查。归属或 IP 缺失时基础异构校验失败，三层依赖有缺项时标 `unknown_independence`，不计入保证容量。移除每个型号合计可持续 RPM 最大的供货池，按其余可证独立容量计算剩余 RPM，按失去的满载容量乘千次毛利再除 1000 估算每分钟毛利缺口。该情景不推断真实流量，容量或账单缺失时相应列待核。

## 1. 总体架构与阶段流转

```
[RFQ 模板] ─▶ Stage 0 (立项 & 冻结输入)
                  │  inputs/frozen-bundle.json (SHA-256 锁定)
                  ▼
              Stage 1 (确定性初筛: 报价级标签 + 体量门槛 + 开放商用门禁 + 同源去重)
                  │  会计恒等式: sum(eliminations) + shortlist == input_pool_size
                  ▼
              Stage 2 (纯离线 7 关尽调留证)
                  │  生成 gates/gate-2-pending.yaml
                  ▼
              Stage 2.5 (标准化交付核心: 注册账号登录态实景交付包)
                  │  每站必留: 登录后总览 / 钱包展示汇率 / 登录后模型广场 / 测试Key 4张截图(SHA-256)
                  │  + 结构化 post-login-pack.json & supplier-view.md (未登录态仅标 PRE_LOGIN_ONLY)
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
                  │  核实主体、发卡与供货池，另查归属簇、IP 和 ASN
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

### 观测可信度与评分权限

看板同时保留心跳、趋势、众测、点测与旁证。每个信号分别注明来源、型号、组、样本数、窗口或观察时间。未知字段保持未知。下表的 L 与验收 SOP 的步骤编号、探针用例级别和汇率等级 L-A 分开。

| 观测层 | 证据及边界 | 比价评分权限 |
|---|---|---|
| L0 控制面 | 公开接口的近 30 天可达率，不能证明对话可用 | 无报价为 Stage 0，仅建档 |
| L1 站方自报 | 登录后广场、频道监控与并发声明，监控对象由站方选择 | 有报价可进入 Stage 1，最高 B 74，禁止授验真票 |
| L2 外部拨测 | 独立来源、窗口、分母和所测型号，不能推定本站实付 | 最多 Stage 1 |
| L3 直接观察 | 社区众测与我方点测分列。1–19 次或账单证据不足时显示观测值，标注非长期 SLA | 不能解锁 A/S，负面否决继续生效 |
| L4 本站计费实测 | 单组单型号窗口至少 20 次，有有效账单漂移样本，单列核账数。订单与人民币成本另核 | 通过 Stage 2 才能解锁 A/S。Stage 2 失败否决封顶 C 64 |

5 次起先判非补偿否决。成功率低于 90%、漂移绝对值超过 15%、接受篡改签名、真伪通过率低于 85%、IQ 通过率低于 65% 或降级警报均触发。多个组或型号合并的总数不能给单条路线解锁。价格、组、映射或账户权限发生变化时冻结旧结论，保留历史快照。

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

### Step 2.5：完成注册账号登录态标准化交付（Stage 2.5）
每个入围供应商必须完成真实账号注册并登录控制台，在 `stage-2.5/<domain>/shots/` 留存 4 张必选登录态实景截图（`01_dashboard.png`、`02_wallet_topup.png`、`03_pricing_logged_in.png`、`04_tokens.png`，实测后补 `05_billing_logs.png`），再通过 CLI 录入并校验 SHA-256 与零密钥泄漏：
```powershell
py -3.12 -m procurement.cli.run --run-id <RUN_ID> --stage 2.5 --top-k 10
py -3.12 -m procurement.cli.run --run-id <RUN_ID> --record-post-login <evidence.json> --domain <domain>
py -3.12 -m procurement.cli.run --run-id <RUN_ID> --verify-post-login --strict-post-login
```
> 未满足登录态实景核验的站点仅标记为 `PRE_LOGIN_ONLY`，不得作为最终采购交付。

#### 2.5A 同源只读采集

仅对已授权、已登记的域名运行。`--targets` 接收逗号分隔域名或每行一个域名的文件。以下示例在 relay-compare 根目录执行，替换为批准清单。默认只读 `../procurement-runs/relay-vault/relay-vault-live.db`，也可用 `--vault-db` 或私有 `--accounts-json`。默认 3 个并发，`--workers` 范围 1–16，可指定现有 `--proxy`。

```powershell
& 'E:\Python312\python.exe' -B tools/collect_postlogin_telemetry.py --targets ..\procurement-runs\approved-domains.txt --workers 2 --out ..\procurement-runs\postlogin\batch.json
```

- Sub2API 先查 `/api/v1/auth/me` 的 balance、concurrency、status 和 allowed_groups，再查 `/api/v1/channel-monitors` 与 `/api/v1/channel-monitor-v2`，保留 7 天、24h 自报可用率、primary_model、延迟、ping、错误率、缓存率和近期 timeline。
- 分别读取 `/api/v1/model-plaza`、`/api/v1/channels/available` 与 `/api/v1/usage/stats`。保留分组、普通及高峰倍率、独占标记、currency 和 usd_to_cny_rate。公开报价、登录价、支付后净到账汇率与请求扣费漂移分列，不用页面美元替代充值凭证。
- New API 先无凭据读取 `/api/uptime/status` 的分类和监控项。有同源会话再用 `/api/user/self` 校验。频道或站级状态不能外推目标模型 24h。401 记 `auth_expired`，挑战记 `challenge_stop`，拒绝、限流、重定向立即停止该站。禁止跨域携带凭据、自动重登或过盾。负责人通过批准的入口恢复会话后，新批次重采。部分失败保留端点记录，不推断站点下线。
- 内部汇总默认保存在仓库外 `../procurement-runs/postlogin/`，输出文件只新建。将选定站点对象放到 `--record-post-login` 输入的 `postlogin_telemetry` 下，按白名单收录 channel_monitors、concurrency、balance、usd_to_cny_rate、session_state。不得用它替代四图、支付凭证或请求流水。
- 公开前复核脱敏。可选 `--l1-out` 导出无余额、无账号的站方观测，审阅后用作 `data/postlogin-l1.json`。构建时可用 `RELAY_SPOT_FILES` 指定已审核的 l2_iq、Pelican、live-benchmarked JSON 路径，Windows 用分号分隔。两种输入都只进看板，不进入真伪账本或评分。
- 批次内按账号代号、域名、准确分组、原始及规范型号、协议、上下文档位、时段、样本号隔离。`group_routes[group][canonical]` 与 `group_models[group][canonical]` 用于逐组核验。空组保留为未知，不能套用默认组。旧 routes 和 models 仅供兼容展示。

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
3. **执行 Bill X-Ray 三单匹配防造假对账**（充值前截图、支付凭证和探活后余额的 SHA-256 缺一即 `FAIL`，余额接口标记只作旁证）：
   ```powershell
   py -3.12 -m procurement.cli.run --run-id <RUN_ID> --bill-xray ..\procurement-runs\bill-evidence-example.json --domain example.com
   ```
   - 漂移率 `<= 15%` 且三单齐备 → `PASS`
   - `15% < drift <= 30%` → `CONDITIONAL`
   - `> 30%` 或三单不全 → `FAIL`（单次样本 < ¥1 时自动附带小样本外推警示）

三单字段 `pre_topup_shot_sha256`、`payment_receipt_sha256`、`post_probe_shot_sha256` 均须为互异的 64 位十六进制摘要。`balance_api_verified` 单独提供时为 `API_ONLY_INCOMPLETE`，判 FAIL。格式通过后由独立复核人从原件重算，结合订单、手续费、赠额及退款确认实际净支付与净到账。账单与价格漂移分开处理。

先隔离单笔窗口，再按同账号同请求 ID 将原始 usage、逐笔扣费减退款、前后余额差精确核平。并发压测不得作隔离对账样本。无正净扣、无正报价、无有效汇率不得作为付费通过。15%/30% 只用于报价漂移分档，任何账本不平转人工。按模型、组、档、时段跨 3 天每天至少 3 个有效样本是采购观察基线，不能代替评分的 20 次门槛。Stage 3 使用预估费用保护，执行前仍需预留最坏费用，超限停止。实充须经人确认，财务独立复核，禁止自动改价、自动切换生产。

### Step 5：人工签署 Gate 3 与生成正式主备决策包
1. 先执行 `--stage 4`。根据 `stage-3/acceptance-summary.json` 与预填的 `gates/gate-3-pending.yaml`，签署生成 `gates/gate-3.yaml`（`approved: true` + `approved_portfolio_domains` + `approved_route_ids`）。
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

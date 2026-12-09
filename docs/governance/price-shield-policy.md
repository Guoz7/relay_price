# 价格保护与黑名单屏蔽策略（Price Shield Policy）

> 对应实现：`v2/apps/worker/src/lib/price-shield.ts`、`v2/apps/worker/src/routes/admin.ts`、`v2/apps/worker/src/routes/go.ts`。

## 1. 核心原则

**竞争性低价本身不构成硬屏蔽理由。**

过去基于自营基准价或市场中位价地板自动屏蔽低价站点的做法会误伤具备真实成本优势的第三方正规服务，损害比价平台公信力。自新治理宪章生效起，价格保护模块默认退回为**纯安全黑名单闸门**。

## 2. 默认策略配置（`DEFAULT_PRICE_SHIELD_POLICY`）

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `benchmarkEnabled` | `false` | 默认关闭自营基准价屏蔽，禁止屏蔽低于自营价的竞争对手 |
| `marketFloorEnabled` | `false` | 默认关闭市场中位价地板硬屏蔽，低价风险改由 `priceZone` 透明标注 |
| `blacklistDomains` | 仅含核实违规站 | 仅对经核实的跑路、模型造假、严重暗扣、钓鱼/恶意站执行硬屏蔽 |
| `whitelistDomains` | 明确豁免域 | 防止误封（与排序算法完全无关） |

> 注：策略配置持久化在 Cloudflare KV，后台 `PUT /api/v1/admin/price-shield` 每次变更都会自动写入 `policy_change` 类型的治理审计日志，并在 `/governance` 实时公示策略开关摘要（`benchmarkEnabled`、`marketFloorEnabled`、`blacklistCount`）。

## 3. 允许列入 `blacklistDomains` 的硬屏蔽准入条件

仅在满足以下至少一项**可复核事实证据**时，管理员才可将域名加入黑名单，并必须在 `governance:log:v1` 写明具体证据：

1. **确认跑路 / 诈骗**：网站长期失联且收款通道无法履约，或存在大量可核实充值欺诈证据。
2. **恶意模型造假（Spoofing）**：经 L2/L3 探针或人工复测证实存在系统性低端模型冒充高端模型、伪造签名且拒不整改。
3. **恶意暗扣 / 钓鱼风险**：计费倍率与公开报价存在恶意隐蔽偏差、窃取用户密钥或存在恶意跳转风险。
4. **违法违规内容**：涉及明确法律法规禁止或安全威胁的域名。

**严格禁止的入黑理由：**
- 报价低于 `agentied.top` 或 `api.odys.work`；
- 拒绝购买广告位、拒绝返佣合作或未申请商务认证；
- 站方在外部社区对平台发表正常批评意见。

## 4. 极低价风险的替代透明处理机制

对于价格低于市场中位价 15%（`< 0.15x`）或按次低于 ¥0.05 的报价，平台不再静默隐藏，而是通过四层透明机制保护用户：

1. **价格区间带标注**：`classifyPriceZone()` 自动标记为 `extreme-low-risk`（前台显示「极低价·需核实」）。
2. **排序防刷屏**：综合性价比算法对 `< 0.15x` 封顶 `S_price = 0.50` 并施加 `×0.90` 风险乘数。
3. **默认场景过滤**：首页默认 `scene=personal` 与 `scene=production` 自动过滤 `extreme-low-risk`；用户切至 `scene=geek` 或 `scene=all` 时全量可见。
4. **外跳风险确认页**：经 `/go/:ticket` 跳转至 `isFlagged` 或极低价高风险域名时，未携带 `?confirm=1` 前先展示 HTTP 200 HTML 风险确认页，提供返回 `/?scene=production` 或用户显式确认继续前往两个选项。

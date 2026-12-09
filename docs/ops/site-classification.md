# 站点五级分类运营标准（Site Classification）

> 对应实现：`v2/packages/shared/src/governance.ts`、`v2/apps/worker/src/lib/snapshot.ts`、`v2/apps/web/src/lib/scenePresets.ts`。

## 1. 五类站点全景定义

平台不对第三方站做暗箱升降权，而是依据公开可复核的稳定性、价格带、商业关系与免费属性，将已收录站点划分为五类，用于场景筛选、页面透明标识与运营巡检：

| 类别 | 识别特征 | 页面可见标识 | 默认场景归属 |
| --- | --- | --- | --- |
| **1. 头部第三方** | 非自营、非预警（`!isFlagged`），近 30 天在线率 `>= 99%` 或通过 `L2+` / `L4+` 实测，报价处于 `mainstream` / `low-watch` / `premium` | 实测徽章；若通过商务核验另标「可开票」/「合作」 | `personal`、`production`、`all`；支持开票者进入 `enterprise` |
| **2. 普通第三方** | 非自营、非预警、公开价格可读取的常规中转站，报价处于正常区间 | 常规站点行，无额外身份加分 | `personal`（满足在线率/分数基线）、`all` |
| **3. 极低价高风险** | `priceZone === "extreme-low-risk"`（月估算 `< 0.15x` 市场中位价，或付费按次 `< ¥0.05/次`） | 醒目警示「极低价·需核实」，取消绿色省钱炫耀角标 | `geek`、`all`；默认不在 `personal` / `production` 展示 |
| **4. 平台自营** | 命中 `SELF_OPERATED_PROFILES`（`agentied.top`、`api.odys.work` 及其登记别名） | 强制「平台自营」+「可开票」徽章 | 与同等指标第三方进入相同场景，**0% 排序加权** |
| **5. 免费体验** | `priceZone === "free"`（`isFree` 或报价明确为 `¥0`） | 绿色「免费试水 / 免费体验通道」标签 | `geek`、`all`；与生产付费场景隔离 |

## 2. 场景预设与过滤条件（Worker 与前端统一口径）

| 场景 ID | 中文名 | 默认排序 | 服务端筛选条件（`market.ts` / `snapshot.ts`） |
| --- | --- | --- | --- |
| `personal` | 个人性价比（默认） | `value` | `(uptime30d == null ? score >= 60 : uptime30d >= 95)` 且 `priceZone ∉ {extreme-low-risk, free}` 且 `!isFlagged` |
| `production` | 生产主力 | `uptime` | `uptime30d != null && uptime30d >= 99` 且 `priceZone ∈ {mainstream, premium, low-watch}` 且 `!isFlagged` |
| `enterprise` | 企业合规 | `score` | `supportsInvoice === true`（平台自营或 `partner:registry:v1` 中登记 `supportsInvoice=true` 的认证合作站）且 `!isFlagged` |
| `geek` | 极客测试 | `value` | `priceZone ∈ {free, extreme-low-risk, low-watch}` 或 `hasFree === true` |
| `all` | 全量原始榜 | `value` | 不做场景过滤，全量展示所有非黑名单站点 |

## 3. 稳健对照参考卡配对规范

在 `GET /api/v1/sites/:domain` 返回的 `steadyAlternatives` 字段中，对极低价风险、低在线率（`< 95%`）或预警站点提供非阻塞对照参考时，必须严格遵守平衡配对规则：

- 最多返回 **1 家平台自营站** + **1 家自然排名靠前的非自营第三方站**；
- 候选站必须满足近 30 天在线率 `>= 99%`、未预警（`!isFlagged`）且排除当前站点自身；
- 展示数据全部实时读取快照（真实在线率、中位延迟、综合分与月估算价），禁止手填静态文案。

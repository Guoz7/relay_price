# 四档价格区间带与免费通道定义（Price Zone Definition）

> 对应实现：`v2/packages/shared/src/governance.ts`（`PriceZone`、`PRICE_ZONE_META`、`classifyPriceZone`）与 `v2/apps/web/src/components/PriceDisplay.tsx`。

## 1. 为什么引入价格区间带

单一用绿色「省 99%」强化最低价会诱发「唯低价论」误导：开发者容易忽略超低价背后的高重试成本、频繁掉线、限速或分组限制。RelayPrice 以同模型市场中位月估算价（`medianMonthlyCny`）为锚点，将全部报价划分为**四档付费价格带 + 独立免费体验通道**，实现前后端一致的风险提示与场景分层。

## 2. 判定规则（`classifyPriceZone`）

判定严格按以下优先级顺序执行：

| 优先级 | `PriceZone` 枚举值 | 判定条件 | 中文标准名 / 简称 | 视觉色系 |
| --- | --- | --- | --- | --- |
| 1 | `free` | `isFree === true` 或 `monthlyCny === 0` 或（按次且 `callCny === 0`） | 免费体验通道 / 免费体验 | `emerald` |
| 2 | `extreme-low-risk` | 按次计费且 `0 < callCny < 0.05`；或按量计费且 `monthlyCny / medianMonthlyCny < 0.15` | 极低价 · 建议核实 / 极低价风险 | `rose` |
| 3 | `low-watch` | 按量计费且 `0.15 <= ratio < 0.60` | 低价 · 关注稳定性 / 低价观察 | `amber` |
| 4 | `mainstream` | 按量计费且 `0.60 <= ratio <= 1.80`；或付费按次 `callCny >= 0.05`；或缺少有效中位价兜底 | 主流稳健带 / 主流稳健 | `slate` |
| 5 | `premium` | 按量计费且 `ratio > 1.80` | 溢价服务带 / 溢价 | `indigo` |

## 3. 各区间带的展示与产品联动规范

1. **`extreme-low-risk`（< 0.15x 或按次 < ¥0.05）**
   - **视觉克制**：禁止渲染炫耀式绿色「省 XX%」标签；主价格弱化为警示琥珀/中性色，并展示 `极低价·需核实` 徽章及风险悬浮说明。
   - **算法处理**：综合性价比价格分封顶 `0.50`，未预警时叠加 `×0.90` 乘数。
   - **场景与外跳**：默认不在 `personal` / `production` 展示，在 `geek` / `all` 完整可见；通过 `/go/:ticket` 外跳前必须经过风险确认页。
2. **`low-watch`（0.15x – 0.60x）**
   - 展示 `低价·看稳健` 温和提示，保留真实价格优势的同时引导用户核查近 30 天在线率与首字延迟。
3. **`mainstream`（0.60x – 1.80x）**
   - 采用克制清晰的主流数字排版；在 `personal` 与 `production` 场景中按真实稳定性、延迟与价格综合竞争。
4. **`premium`（> 1.80x）**
   - 标注 `溢价·看服务`，提醒采购方核查是否存在对公合同、增值税发票、专属并发或书面 SLA 附加价值。
5. **`free`（¥0）**
   - 归入免费体验通道，默认在 `geek` 与 `all` 场景展示，明确提示仅适合 PoC 体验而不建议直接承载生产流量。

## 4. 与隐藏成本指标的配合

在 `MarketPage`（生产/企业场景自动展开）与 `SiteDetailPage` 中，`priceZone` 会与 `computeHiddenCosts()` 联合呈现四维隐性成本（月估算不可用时长、首字延迟分档、账单透明星级、开票/合同/SLA 登记状态），帮助用户基于总拥有成本（TCO）而非单一标价做决策。

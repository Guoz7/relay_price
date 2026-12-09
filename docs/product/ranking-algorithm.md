# 综合性价比排序算法规范（Ranking Algorithm）

> 对应实现：`v2/apps/worker/src/lib/value.ts`、`v2/apps/worker/src/lib/snapshot.ts`、`v2/apps/worker/src/routes/market.ts`。  
> 单元测试：`v2/apps/worker/src/value.test.ts`。

## 1. 设计目标

解决旧版比价排序过度偏向低价、导致极低价不稳定通道或逆向分组占据首页前排的问题，确立**「稳定性优先、延迟次之、价格封顶、风险折损、身份零加权」**的客观排序体系。

> **治理红线 #1**：`computeValueScore(input)` 的输入参数中**不包含域名与自营标识**，函数体内禁止导入或调用 `isSelfOperatedDomain` / `getSelfOperatedProfile`。相同指标下，自营站与任何第三方站输出完全一致。

## 2. 五因子加权公式

$$\text{ValueScore} = \text{round}_4\Big((0.35 \cdot S_{\text{stability}} + 0.20 \cdot S_{\text{latency}} + 0.20 \cdot S_{\text{price}} + 0.15 \cdot S_{\text{trust}} + 0.10 \cdot S_{\text{feature}}) \times M_{\text{risk}}\Big)$$

结果落在 `[0, 1]` 区间，保留 4 位小数。各因子定义如下：

### 2.1 稳定性因子 $S_{\text{stability}}$（权重 35%）

- 若存在近 30 天公开探活在线率 `uptime30d`：`clamp(uptime30d / 100, 0, 1)`。
- 若 `uptime30d` 缺失（尚未积累探活样本）：采用保守值 **`0.50`**，避免无监控新站轻易排在 99% 长期稳定站之前。

### 2.2 延迟因子 $S_{\text{latency}}$（权重 20%）

- 优先取实测首字耗时 `verifTtftMs`，缺失时回退公开接口中位耗时 `medianMs`，均缺失按 `3000ms` 计。
- 线性映射：`clamp(1 - (ttft - 300) / 2700, 0, 1)`（`≤ 300ms` 为 `1.00`，`≥ 3000ms` 为 `0.00`）。

### 2.3 价格合理度因子 $S_{\text{price}}$（权重 ≤ 20%，极低价封顶）

设当前模型市场中位月估算价为 $P_{\text{median}}$，站点月估算价为 $P$，比值 $r = P / P_{\text{median}}$：

| 报价情形 | 计算公式 | 数值区间 | 设计意图 |
| --- | --- | --- | --- |
| 免费体验（`isFree` 或 `monthlyCny === 0` 或按次 `callCny === 0`） | `0.50` | `0.50` | 防止 0 元福利分组霸占生产付费榜首 |
| 付费按次（`kind === "call"` 且 `callCny > 0`） | `callCny < 0.05 ? 0.50 : 0.65` | `0.50` / `0.65` | 抑制超低按次引流通道虚高得分 |
| 按量极低价（$r < 0.15$） | **`0.50`（封顶）** | `0.50` | 低于中位价 15% 不再因更低价获得额外加分 |
| 按量优惠至中位带（$0.15 \le r \le 1.00$） | $0.50 + (1 - r) \times \frac{0.50}{0.85}$ | `1.00 → 0.50` | 合理低价区间平滑递增，`0.15x` 达 `1.00`，`1.00x` 为 `0.50` |
| 按量高于中位带（$r > 1.00$） | $\max\big(0,\; 0.50 \times (2 - r)\big)$ | `0.50 → 0.00` | 连续单调递减：`1.0x` 为 `0.50`，`2.0x` 及以上归 `0` |
| 缺少有效报价或中位价 | `0.50` | `0.50` | 中性兜底 |

### 2.4 信任与资历因子 $S_{\text{trust}}$（权重 15%）

$$S_{\text{trust}} = 0.60 \times V_{\text{verif}} + 0.40 \times \text{clamp}\left(\frac{\text{domainAgeDays} ?? 0}{1095},\; 0,\; 1\right)$$

- `verifLevel` 映射：`L4+ -> 1.00`、`L2+ -> 0.85`、`L1 -> 0.35`、`L0 -> 0.15`、`L2! -> 0.00`（未知默认 `0.15`）。
- 域名注册时长按 3 年（1095 天）归一化封顶。

### 2.5 功能特性因子 $S_{\text{feature}}$（权重 10%）

- 由站点七维基础信誉分（价稳、口碑、纯净、资历、透明、稳定、响应）归一化：`clamp((score ?? 0) / 100, 0, 1)`。

## 3. 风险折损乘数 $M_{\text{risk}}$

风险乘数按以下级联规则叠乘：

1. 若 `isFlagged === true`（存在实测或治理风险预警）：`M_risk *= 0.50`；
2. 否则若 `hasCaveatGroups === true`（存在逆向/限时等特殊限制分组）：`M_risk *= 0.80`；
3. 若 `priceZone === "extreme-low-risk"` 且 `!isFlagged`：`M_risk *= 0.90`。

> 示例：极低价（`0.10x`）且无监控或低稳站点，价格子分被封顶为 `0.50` 并再乘 `0.90`，其综合得分将稳定低于 `0.70x`、在线率 `99.5%`、延迟健康的稳健主流站。

# 第三方返佣（Affiliate）与商务认证入驻操作手册

> 对应实现：`v2/apps/worker/src/lib/partners.ts`、`v2/apps/worker/src/routes/go.ts`、`v2/apps/worker/src/routes/admin.ts`、`/admin`「返佣与认证合作管理」面板。

## 1. 商业定位与红线

- **返佣合作（`tier: "affiliate"`）**：站点与平台建立外跳推介返佣关系，在 `/go/:ticket` 安全外跳时拼接站方同域返佣参数。前台强制标注「合作」，**绝不影响自然排序分或探活结果**。
- **商务认证入驻（`tier: "certified"`）**：面向正规第三方服务商，仅用于核验站点稳定性、增值税开票、书面合同及 SLA 文档资质，以便纳入 `scene=enterprise`（企业合规场景池）并展示「可开票」等客观标识。**绝不出售自然排名**。

## 2. 数据结构与安全约束（`partner:registry:v1`）

伙伴名录存储于 Cloudflare KV（`AUTH_KV` 键 `partner:registry:v1`，Worker 内存缓存 20 秒，0 D1 读），单条 `PartnerEntry` 包含：

| 字段 | 类型 | 规则与约束 |
| --- | --- | --- |
| `domain` | `string` | 归一化主域（小写、无协议/路径），作为唯一主键 |
| `tier` | `"certified" \| "affiliate" \| "standard"` | 合作层级（`self` 由代码常量决定，不经此表配置） |
| `affiliateEnabled` | `boolean` | 为 `true` 时在 `/go/:ticket` 外跳阶段尝试追加返佣参数 |
| `affiliateParamName` | `string` | 默认 `"aff"`，严格匹配 `/^[a-zA-Z0-9_-]{1,24}$/` |
| `affiliateCode` | `string` | 返佣码（最长 80 字符），仅在目标 URL 未包含同名参数时追加 |
| `affiliateUrl` | `string` | 可选定制落地页；经 `sanitizeAffiliateUrl()` 强制锁定在目标 `domain` 同域或子域，**拒绝任何跨站跳转（防 SSRF / Open Redirect）** |
| `supportsInvoice` | `boolean` | 核验通过增值税发票能力后置 `true`（进入企业合规场景核心条件） |
| `supportsContract` | `boolean` | 核验通过企业对公书面合同能力后置 `true` |
| `supportsSla` | `boolean` | 核验存在书面 SLA 服务协议文件后置 `true` |
| `note` | `string` | 审核记录或合作备注（保存时同步写入公开治理日志 `reason`） |

## 3. 商务认证核验 SOP

将第三方站点设为 `tier: "certified"` 或勾选 `supportsInvoice` 前，运营必须完成以下核验并留存内部工单号：

1. **稳定性核验**：近 30 天公开探活在线率健康，当前无未解除的 `isFlagged` 风险预警，不在 `blacklistDomains` 中。
2. **开票与合同核验**：确认站方具备可签署对公采购合同的正规主体，明确支持增值税专票或普票（仅勾选实际核实项，未核实项保持 `false`）。
3. **后台录入与日志公示**：在 `/admin` →「返佣与认证合作管理」提交保存；后端自动向 `governance:log:v1` 写入 `partner_certified` 或 `affiliate_updated` 记录。

## 4. 外跳安全与退出机制

- `/go/:ticket` 对外跳事件仅输出脱敏结构化日志（`domain`、`path`、`affiliateApplied`、`riskConfirmed`、`ipHash`），**不记录明文 IP、不写 KV**。
- 若合作站点在合作期内出现连续故障、降智造假或违反合规承诺：
  1. 系统探活与 `isFlagged` 预警照常生效，不因合作身份豁免；
  2. 运营须及时撤销 `certified` / `supportsInvoice` 或删除登记，并在治理日志中说明原因。

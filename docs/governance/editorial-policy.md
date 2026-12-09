# RelayPrice 编辑独立性与平台治理宪章（Editorial Policy）

> 适用范围：RelayPrice（`agentied.work`）全体研发、运维、商务与数据治理人员。本文件对应前台公开页面 `/governance` 与 `/about`。

## 1. 「平台 + 自营」商业定位与利益披露

RelayPrice 由 Agentied 团队开发与维护，团队同时运营以下自营 API 服务（定义于 `v2/packages/shared/src/governance.ts` 的 `SELF_OPERATED_PROFILES`）：

| 自营品牌 | 主域名 | 关联子域/别名 | 计费与定位摘要 |
| --- | --- | --- | --- |
| Agentied API | `agentied.top` | `free.agentied.top` | 主推 DeepSeek 按量与多模型矩阵；全站 1:1 人民币口径（`Price=1`、`USDExchangeRate=1`，1 元 = 500,000 额度） |
| Odys API | `api.odys.work` | `odys.work` | 多模型高稳低延迟聚合通道 |

**强制披露规则：**
1. 自营服务在比价主表、详情页、对照参考卡等所有展示位强制渲染「平台自营」标识。
2. 严禁隐藏运营归属，亦不得在公开网页虚构未签署书面合同的 SLA 赔付比例或 7×24 响应时限（企业合规与开票说明以 `/sla` 为准，具体 SLA 以双方书面协议为准）。

## 2. 五条不可逾越的治理红线

1. **自然排序零自营加权（0% 身份加分）**
   - `getSelfOperatedProfile()` 与 `isSelfOperatedDomain()` 仅限展示层使用。
   - 严禁在 `v2/apps/worker/src/lib/value.ts`、排序比较器、基础评分脚本或反爬拦截逻辑中读取域名或自营标记进行加权。
   - 单元测试（`v2/apps/worker/src/value.test.ts`）强制验证：指标完全相同时，自营域名与任意第三方域名输出完全相同的 `valueScore`。
2. **竞争性低价本身不构成屏蔽理由**
   - 禁止仅因第三方报价低于自营站或低于市场中位价而将其从公开索引中静默删除。
   - 极低价风险通过四档价格区间带（`priceZone`）、默认场景筛选（`personal` / `production`）与 `/go` 外跳风险确认页透明呈现（详见 `price-shield-policy.md`）。
3. **同源公开探活与统一超时标准**
   - 自营服务与全部第三方站共用同一套公开抓取与探活管线、采样周期及超时判定，不得为自营站设置豁免接口或手工篡改在线率。
4. **商业广告与返佣合作物理隔离**
   - 付费推广位（`hero_spotlight` / `inline_feed` / `marquee_featured`）永久标注「推广 / 赞助」并置于自然排序榜单之外。
   - 返佣合作站透明标注「合作」，商务认证仅核验稳定性、增值税开票与对公合同资质以进入企业合规场景池，绝不出售自然排名或删差评。
5. **治理动作留痕与 5 工作日申诉**
   - 所有标黑、风险预警、政策变更、合作伙伴认证与申诉结案均记录在 `governance:log:v1` 并通过 `GET /api/v1/governance/public` 对外公开脱敏摘要。

## 3. 代码评审与发布自检清单

涉及比价排序、展示徽章或治理接口的 PR 合并前必须核对：

- [ ] 排序算法与评分脚本未引入 `isSelfOperatedDomain` 或硬编码域名分支。
- [ ] `DEFAULT_PRICE_SHIELD_POLICY` 中 `benchmarkEnabled` 与 `marketFloorEnabled` 保持 `false`。
- [ ] 商业卡片与外跳返佣站均保留透明标注，未伪装成自然排名结果。
- [ ] 所有面向用户的合规/开票文案未虚构未验证的赔付条款或响应时间承诺。

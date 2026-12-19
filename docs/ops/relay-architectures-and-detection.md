# AI 中转站常见架构、分层检测与二八长效运营规范

> 对应实现：  
> - L0 探测与重分类：`tools/l0_probe_policy.py`、`tools/relay_vault/reclassify_non_newapi.py`、`tools/alt_probe.py`、`tools/refresh.py`  
> - 报价结构化适配：`tools/adapters.py`  
> - 浏览器运行态与凭据收割：`tools/relay_vault/cdp_bridge.mjs`、`tools/relay_vault/auto_worker.py`  
> - 二八分级与长效保活：`tools/pareto_convergence.py`、`tools/session_pricing_heartbeat.py`、`tools/collect_postlogin_telemetry.py`  
> - 前台站点运营分层：`docs/ops/site-classification.md`

---

## 1. 常见 AI 中转站架构全景

根据本地 [relay-vault-live.db](../../../procurement-runs/relay-vault/relay-vault-live.db) 对 **44,763** 个站点的实测分类，以及 `tools/adapters.py`、`tools/relay_vault/reclassify_non_newapi.py` 的协议指纹，野生中转站主要分为以下 5 类：

| 架构 (`system_type`) | 库内总量（存活） | 代表引擎 / 衍生分支 | 公开配置与报价入口 | 登录后认证态与鉴权特征 |
| --- | --- | --- | --- | --- |
| **New-API / One-API 家族** (`new-api` / `rix-api`) | 14,227（10,662）；`rix-api` 1 | One-API、New-API（v1 / v2）、Veloera、VoAPI、Rix-API、One-Hub / Done-Hub | `GET /api/status`；`GET /api/pricing`（New-API 列表、One-API 旧版 `ModelRatio/GroupRatio`、VoAPI `group_info + model_info`）；One-Hub/Done-Hub 常用 `/api/available_model` | **v1 / 衍生分支**：`localStorage.user` + `session` Cookie + User-ID 头（`New-Api-User` / `Rix-Api-User` / `Veloera-User` / `One-Api-User`）。<br>**New-API v2**：`HttpOnly` Cookie `new_api_refresh`（路径 `/api/user/auth`）+ 标记 Cookie `new_api_has_session=1`，短期 Bearer JWT 过期后通过 `POST /api/user/auth/refresh` 静默换新，再调 `/api/user/self` 与 `/api/token/?p=0&size=10`（掩码 Key 调 `/api/token/{id}/key`）。 |
| **Sub2API 架构** (`sub2api`) | 7,720（4,842） | Sub2API 多版本面板 | `GET /api/v1/settings/public`；模型/价格在 `/api/v1/model-plaza` 与 `/api/v1/channels/available`（已适配 Schema A~F）；$0 余额时 `/v1/models` 常返回空，需靠已认证广场接口兜底 | JWT Bearer 鉴权（`localStorage.auth_user` / `auth_token` / `sub2api_token` / `token`，部分实例含 `refresh_token` 可走 `POST /api/v1/auth/refresh`）；用户态 `/api/v1/auth/me`、Key 管理 `/api/v1/keys`、L1 自报监控 `/api/v1/channel-monitor-v2` 与 `/api/v1/usage/stats`。 |
| **Pure API Gateway** (`api-gateway`) | 6,252（4,534） | OpenRouter 兼容格式、CodeFlow / ApiVai / TokModel / MassiveTokens / Flint / CreditSwap / iTokens / Apiarium / TokenWay、无面板网关 | 无 `/api/status` 与 `/api/v1/settings/public`；依靠 `/v1/models`（或返回带 `api_key/unauthorized` 的 401/403 JSON）、`public-schema` 或自定义 `/api/pricing` JSON | 多为纯文档站或静态引导页 + 独立网关域名，无统一面板登录态。 |
| **自研 / 专属面板** (`custom-relay` / `anthropic-relay` / `custom-spa`) | `custom-relay` 3,253；`anthropic-relay` 77；`custom-spa` 45 | 自研 React / Next.js / Vue SPA、Claude Code 专属套餐站 | 无固定开源路由，需从首页 JS/导航链接识别注册入口与定价页 | 门禁高度集中在 `oauth_only`（GitHub / Linux.do / Google）、`custom_panel`、`custom_turnstile` 与 `custom_email`。 |
| **非中转 / WAF / 停放 / 未知** (`non-relay` / `waf-or-closed` / `parked` / `unknown`) | `non-relay` 7,380、`unknown` 5,496、`waf-or-closed` 305、`parked` 7 | 域名停放页、非 AI 网站、Cloudflare / 雷池（SafeLine）/ DDoS-Guard 拦截 | `cf-mitigated: challenge`、403/429/503 挑战 HTML、停放正则 `_PARKED_RE` | **`waf_blocked` 站点严禁直接误杀为死站**，单独隔离为 `waf_blocked`。 |

---

## 2. 四层自动化检测与协议归一链路

### 第 1 层：L0 只读探活与多栈初筛

1. **GET-first 严格级联与防封控规则**（`tools/l0_probe_policy.py`）
   - 严格按 `GET /api/status` → `GET /v1/models` → `GET /api/pricing` 顺序探测；任一步拿到协议级有效证据即短路。
   - 未配置轮换住宅代理池时不发 `POST /v1/chat/completions` 假 Key 试探；配置代理池后仍强制单域名 **6 小时持久化冷却台账** 与合规 51 位 `sk-` 随机格式。
   - 响应语义严格区分为 `alive_protocol`、`waf_blocked`、`login_redirect`、`down_or_gateway_error`。
2. **非标准站点重分类流水线**（`tools/relay_vault/reclassify_non_newapi.py` & `tools/alt_probe.py`）
   - 先试 `GET /api/v1/settings/public`（识别 Sub2API 与注册/验证码开关）→ 抓首页 `GET /` 区分 WAF、停放域名、AI 关键词（命中后补打 `/api/status` 兜底捞回 New-API）→ 对 `<div id="root|app|__next">` SPA 或非 AI 页面试探 `/v1/models` 定性 `api-gateway`；
   - 补充扫描 `/api/available_model`（One-Hub / Done-Hub）、`/api/prices`、`/api/model/pricing`、`/api/v1/pricing`、`/api/public/pricing` 等备选报价路由。

### 第 2 层：异构报价归一适配（`tools/adapters.py`）

按固定优先级尝试 `ADAPTERS = (newapi, voapi, sub2api, legacy_ratio_maps, public_schema, gateway_models, openrouter)`，将各类字段（模型倍率、按次固定价、分组倍率、`per_1m_tokens` USD/CNY 单价、Sub2API Schema A~F 折扣系数等）统一转换为标准 New-API `/api/pricing` 结构供 `tools/ingest_d1.py` 与前端快照流水线消费。

### 第 3 层：浏览器运行态 DOM 嗅探与会话收割（`tools/relay_vault/cdp_bridge.mjs`）

1. 先识别浏览器网络错页（`chrome-error://`、`#main-frame-error`、`ERR_CONNECTION_*`）与常见 404/502 死链；
2. 识别各类人机挑战特征（CF Turnstile / hCaptcha / reCAPTCHA / GeeTest / 腾讯防水墙 / Cap / ALTCHA / 滑块）；**仅上报 `captcha_detected=true`，严禁自动点击或绕过**；
3. 读取 `localStorage` / `sessionStorage` / `document.cookie`：检测到 `new_api_has_session=1` 时通过页面同源 `POST /api/user/auth/refresh` 刷新短期 Token，再按系统分支调 `/api/user/self` 或 `/api/v1/auth/me` 及 `/api/token/`、`/api/v1/keys` 收割非掩码 Key。

### 第 4 层：登录后 L1 遥测与 L2/L4 质量探针

- `tools/collect_postlogin_telemetry.py`：凭持久化会话只读拉取 Sub2API `channel-monitor-v2` / `model-plaza` / `usage/stats` 与 New-API `uptime/status`；
- `tools/probes.py`：在预算与双窗口熔断约束下执行小 Token 探针（`check<=16`、`tool<=64`、`cache<=8`）及真假模型校验（`auth` / `iq` / `context`）。

---

## 3. 封闭站「二八分级」与长效 Session 保活闭环

针对公开匿名探测失败的封闭站点，采用「先收割已有会话 → 再走 OAuth 免盾分流 → 仅攻坚头部 Top 500 封闭站 → 长尾标『价格未公开』止损」策略：

1. **二八分级收敛**（`tools/pareto_convergence.py`，输出至 `data/ops/pareto-*`）
   - 综合库内优先级（`priority`）、生命周期状态（`data/ops/station-states.json`）、域名年限、支付/开票/文档/社群联系覆盖率对候选站评分；
   - 基于当前 **44,763** 站全库分出四条队列：
     - **已有 Session 补拉定价队列**（`pareto-session-backfill.csv`）：**5,173** 家 `LOGGED_IN` 且存在缺失/过期报价的站点（首轮已自动补回 **194** 家新站至 `data/raw/`，剩余 **1,954** 家待后续复跑/续签），零验证码直接凭会话反哺报价；
     - **OAuth 免盾快车道**（`pareto-oauth-fastlane.csv`）：**2,644** 家可走 OAuth 登录的站点（其中 **854** 家是从原 `PENDING_SEMI_AUTO` Turnstile/邮箱队列中通过 `/api/status` 的 `github_oauth` / `linuxdo_oauth` / `oidc_enabled` / `wechat_login` 开关直接分流出来的免盾目标）；
     - **头部封闭半自动攻克池**（`pareto-top500-closed.csv`）：按价值得分收敛出 **Top 500** 值得人工过盾协同建号的头部/腰部封闭站；
     - **长尾止损池**：其余 **11,750** 家封闭长尾站点退出人工过盾排队，建议前台统一标注「**价格未公开**」。

2. **长效 Session 低频心跳与后台定价反哺**（`tools/session_pricing_heartbeat.py`）
   - **固定代理绑定**：默认按站点入库时绑定的 `proxy_port`（如住宅固定出口 `127.0.0.1:17039`）路由请求；
   - **静默续期能力**：保留 `new_api_refresh` Cookie（`/api/user/auth` 路径）与 `localStorage.refresh_token`，在短期 JWT 过期时先尝试一次只读 `POST /api/user/auth/refresh` 或 `/api/v1/auth/refresh`；对无刷新凭据的过期 JWT 直接在本地零请求识别为 `jwt_expired_no_refresh`；
   - **反哺公开比价库**：对心跳验证为 `ok` / `ok_refreshed` 且缺失公开报价的站点，只读拉取授权 `/api/pricing`、`/api/available_model`、`/api/v1/model-plaza` 或 `/api/v1/channels/available`，经 `adapters.adapt()` 归一化与密钥正则清洗后原子写入 `data/raw/<domain>.json.gz`（标注 `source="session_heartbeat_backfill"`）；
   - **低频与停盾约束**：受 `--min-age-hours`（默认 12 小时）冷却门控，遇 `cf-mitigated` / Turnstile / 403 / 302 立即停止请求并记录 `challenge_stop` / `redirect_stop` / `forbidden`。

---

## 4. 安全与合规红线

1. **零绕过原则**：任何脚本与流程严禁求解、点击、等待绕过或篡改 Cloudflare Turnstile、hCaptcha、reCAPTCHA、ALTCHA 等人机验证。
2. **凭据隔离原则**：Cookies、Refresh Token、Access Token、API Key、账号密码与邮箱只允许保存在仓储外部的 `procurement-runs/relay-vault/`；向 `data/`、`data/ops/`、`v2/apps/web/public/_internal_snap/` 与 `docs/` 输出前必须经过密钥脱敏校验。
3. **只读低频原则**：后台定价拉取与保活仅限低频 `GET`（及已持会话的认证 Refresh `POST`），严禁高频并发压测第三方站登录或验证码接口。

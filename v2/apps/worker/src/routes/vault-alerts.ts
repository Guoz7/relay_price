import { Hono } from "hono";
import { isPrivateHost, timingSafeEqual, type Env } from "../env.js";
import {
  normalizeDomainToken,
  type BusinessInquiryRecord,
} from "../lib/price-shield.js";
import { authRequiredJson, decodeSiteToken, getAuthenticatedUsername, isAuthenticatedUser, maskDomain } from "../lib/shield.js";
import {
  loadCoreSnapshot,
  loadStationsSnapshot,
  type CoreSnapshot,
  type StationsSnapshot,
} from "../lib/snapshot.js";

export const vaultAlertRoutes = new Hono<{ Bindings: Env }>();

const ALERT_PREFS_PREFIX = "alert:pref:v1:";
const ALERT_SENT_PREFIX = "alert:sent:v1:";
const ALERT_TEST_RL_PREFIX = "alert:test_rl:v1:";
const ALERT_DISPATCH_LAST_KEY = "alert:dispatch:last";
const ALERT_SAVE_RL_PREFIX = "alert:save_rl:v1:";
const ALERT_TEST_HOURLY_LIMIT = 3;
const ALERT_SAVE_HOURLY_LIMIT = 20;
const ALERT_TEST_RL_TTL_SEC = 3600;
/** Every logged-in user may watch up to this many stations for free. */
export const MAX_WATCHED_DOMAINS = 50;
const ALERT_SENT_DEDUP_TTL_SEC = 86400;
const WEBHOOK_TIMEOUT_MS = 5000;
const MAX_DISPATCH_WEBHOOKS = 40;
const MAX_WEBHOOK_RESP_CHARS = 8192;

export type WebhookProvider = "feishu" | "wecom" | "dingtalk" | "generic";

const PROVIDER_LABELS: Record<WebhookProvider, string> = {
  feishu: "飞书机器人",
  wecom: "企业微信机器人",
  dingtalk: "钉钉机器人",
  generic: "自定义 Webhook",
};

export interface VaultAlertPrefs {
  enabled: boolean;
  email: string;
  hikeThresholdPct: number;
  notifyOutage: boolean;
  notifyPriceDrop: boolean;
  webhookUrl: string;
  watchedDomains: string[];
  updatedAt: string;
}

export interface VaultAlertItem {
  id: string;
  kind: "price_hike" | "outage_risk" | "price_drop";
  severity: "high" | "medium" | "info";
  domain: string;
  stationName: string;
  title: string;
  detail: string;
  modelSlug?: string;
  modelName?: string;
  oldInCny?: number | null;
  newInCny?: number | null;
  pctDelta?: number | null;
  uptime30d?: number | null;
  occurredAt: string;
}

export interface StationHealthSummary {
  domain: string;
  name: string;
  status: string;
  isFlagged: boolean;
  flagReason: string | null;
  uptime30d: number | null;
  medianMs: number | null;
  hbStrip: string | null;
  score: number;
  grade: string;
}

export interface WebhookCardInput {
  title: string;
  lines: string[];
  actionUrl: string;
  actionLabel?: string;
  event?: string;
  severity?: "high" | "medium" | "info";
  timestamp?: string;
}

export interface WebhookSendResult {
  ok: boolean;
  delivered: boolean;
  provider: WebhookProvider | "unconfigured";
  httpStatus: number;
  error?: string;
}

function defaultAlertPrefs(username: string): VaultAlertPrefs {
  return {
    enabled: false,
    email: username.includes("@") ? username : "",
    hikeThresholdPct: 10,
    notifyOutage: true,
    notifyPriceDrop: true,
    webhookUrl: "",
    watchedDomains: [],
    updatedAt: "",
  };
}

function hasRecentOutageStreak(hbStrip: string | null | undefined): boolean {
  if (!hbStrip) return false;
  const tail = hbStrip.slice(-4);
  let errs = 0;
  for (const ch of tail) {
    if (ch === "e" || ch === "x" || ch === "0") errs++;
  }
  return errs >= 2;
}

function isPrivateHostExtended(hostname: string): boolean {
  if (isPrivateHost(hostname)) return true;
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "::") return true;
  // Block IPv6 v4-mapped, ULA (fc00::/7), and link-local (fe80::/10) forms
  return h.startsWith("::ffff:") || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

/**
 * Detects target bot platform from a Webhook URL hostname.
 */
export function detectWebhookProvider(url: string): WebhookProvider {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "generic";
  }
  if (
    host === "open.feishu.cn" ||
    host.endsWith(".feishu.cn") ||
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com")
  ) {
    return "feishu";
  }
  if (host === "qyapi.weixin.qq.com") {
    return "wecom";
  }
  if (host === "oapi.dingtalk.com") {
    return "dingtalk";
  }
  return "generic";
}

function parseSafeWebhookUrl(
  rawUrl: string,
): { ok: true; url: URL; provider: WebhookProvider } | { ok: false; error: string; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "invalid_webhook_url", message: "Webhook 地址格式无效" };
  }
  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    isPrivateHostExtended(parsed.hostname)
  ) {
    return {
      ok: false,
      error: "ssrf_blocked",
      message: "Webhook 仅支持公网 HTTPS 地址（如飞书/企微/钉钉机器人）",
    };
  }
  return { ok: true, url: parsed, provider: detectWebhookProvider(parsed.toString()) };
}

/**
 * Formats an alert card payload conforming to Feishu, WeCom, DingTalk, or generic JSON webhook specs.
 */
export function buildWebhookPayload(provider: WebhookProvider, input: WebhookCardInput): Record<string, unknown> {
  const title = input.title.trim();
  const lines = input.lines.map((l) => l.trim()).filter(Boolean);
  const actionUrl = input.actionUrl.trim();
  const actionLabel = (input.actionLabel || "前往 RelayPrice 核查与切换").trim();
  const timestamp = input.timestamp || new Date().toISOString();

  if (provider === "feishu") {
    const template = input.severity === "info" ? "blue" : input.severity === "medium" ? "orange" : "red";
    return {
      msg_type: "interactive",
      card: {
        config: { wide_screen_mode: true },
        header: {
          template,
          title: { tag: "plain_text", content: title },
        },
        elements: [
          {
            tag: "markdown",
            content: lines.join("\n"),
          },
          {
            tag: "action",
            actions: [
              {
                tag: "button",
                text: { tag: "plain_text", content: actionLabel },
                type: "primary",
                url: actionUrl,
              },
            ],
          },
        ],
      },
    };
  }

  if (provider === "wecom") {
    const content = [`### ${title}`, ...lines, "", `[${actionLabel} →](${actionUrl})`].join("\n");
    return {
      msgtype: "markdown",
      markdown: {
        content: content.slice(0, 3800),
      },
    };
  }

  if (provider === "dingtalk") {
    const text = [`### ${title}`, ...lines, `[${actionLabel} →](${actionUrl})`].join("\n\n");
    return {
      msgtype: "markdown",
      markdown: {
        title,
        text: text.slice(0, 3800),
      },
    };
  }

  return {
    event: input.event || "vault_alert",
    title,
    lines,
    actionUrl,
    timestamp,
  };
}

/**
 * Sends a Webhook JSON payload after strict HTTPS + non-private-host SSRF validation
 * and a hard per-request AbortSignal timeout (no redirect following).
 */
export async function sendWebhookWithTimeout(
  url: string,
  payload: Record<string, unknown>,
  timeoutMs = WEBHOOK_TIMEOUT_MS,
): Promise<WebhookSendResult> {
  const check = parseSafeWebhookUrl(url);
  if (!check.ok) {
    return {
      ok: false,
      delivered: false,
      provider: detectWebhookProvider(url),
      httpStatus: 0,
      error: check.message,
    };
  }

  const { url: safeUrl, provider } = check;
  try {
    const res = await fetch(safeUrl.toString(), {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      try {
        await res.body?.cancel();
      } catch {
        // Ignore stream cancellation failures on rejected redirect responses.
      }
      return {
        ok: false,
        delivered: false,
        provider,
        httpStatus: res.status,
        error: "目标地址返回重定向，出于安全策略已拒绝跟随",
      };
    }

    const rawText = (await res.text().catch(() => "")).slice(0, MAX_WEBHOOK_RESP_CHARS);
    let parsed: Record<string, unknown> | null = null;
    if (rawText) {
      try {
        const json: unknown = JSON.parse(rawText);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          parsed = json as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const apiErr =
        (typeof parsed?.errmsg === "string" && parsed.errmsg) ||
        (typeof parsed?.msg === "string" && parsed.msg) ||
        (typeof parsed?.error === "string" && parsed.error) ||
        (typeof parsed?.message === "string" && parsed.message) ||
        rawText.slice(0, 140) ||
        `HTTP ${res.status}`;
      return {
        ok: false,
        delivered: false,
        provider,
        httpStatus: res.status,
        error: apiErr,
      };
    }

    // Feishu / WeCom / DingTalk return HTTP 200 with non-zero code / errcode on bot rejection.
    if (parsed) {
      if (typeof parsed.errcode === "number" && parsed.errcode !== 0) {
        return {
          ok: false,
          delivered: false,
          provider,
          httpStatus: res.status,
          error: typeof parsed.errmsg === "string" && parsed.errmsg ? parsed.errmsg : `errcode=${parsed.errcode}`,
        };
      }
      if (typeof parsed.code === "number" && parsed.code !== 0) {
        return {
          ok: false,
          delivered: false,
          provider,
          httpStatus: res.status,
          error: typeof parsed.msg === "string" && parsed.msg ? parsed.msg : `code=${parsed.code}`,
        };
      }
      if (typeof parsed.StatusCode === "number" && parsed.StatusCode !== 0) {
        return {
          ok: false,
          delivered: false,
          provider,
          httpStatus: res.status,
          error:
            typeof parsed.StatusMessage === "string" && parsed.StatusMessage
              ? parsed.StatusMessage
              : `StatusCode=${parsed.StatusCode}`,
        };
      }
      if (parsed.ok === false) {
        return {
          ok: false,
          delivered: false,
          provider,
          httpStatus: res.status,
          error: typeof parsed.error === "string" && parsed.error ? parsed.error : "target_rejected",
        };
      }
    }

    return {
      ok: true,
      delivered: true,
      provider,
      httpStatus: res.status,
    };
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      delivered: false,
      provider,
      httpStatus: 0,
      error: isTimeout ? `请求超时（>${timeoutMs}ms）` : err instanceof Error ? err.message : "网络请求失败",
    };
  }
}

function getVerifyActionUrl(env: Env): string {
  const origin = (env.SITE_ORIGIN || "https://agentied.work").trim().replace(/\/+$/, "");
  return `${origin || "https://agentied.work"}/verify`;
}

function evaluateVaultAlerts(opts: {
  targets: Map<string, { domain: string; label: string }>;
  thresholdPct: number;
  includeOutage: boolean;
  includePriceDrop: boolean;
  core: CoreSnapshot | null;
  stations: StationsSnapshot | null;
  nowIso: string;
}): { alerts: VaultAlertItem[]; stationHealth: Record<string, StationHealthSummary> } {
  const { targets, thresholdPct, includeOutage, includePriceDrop, core, stations, nowIso } = opts;
  const alerts: VaultAlertItem[] = [];
  const stationHealth: Record<string, StationHealthSummary> = {};

  // 1) Station health, risk flag, and outage streak checks
  if (stations) {
    for (const [dom, meta] of targets.entries()) {
      const st = stations.byDomain.get(dom);
      if (!st) continue;
      stationHealth[dom] = {
        domain: dom,
        name: st.name || meta.label,
        status: st.status,
        isFlagged: st.isFlagged,
        flagReason: st.flagReason,
        uptime30d: st.uptime30d,
        medianMs: st.medianMs,
        hbStrip: st.hbStrip,
        score: st.score,
        grade: st.grade,
      };

      if (!includeOutage) continue;

      if (st.isFlagged) {
        alerts.push({
          id: `flag:${dom}`,
          kind: "outage_risk",
          severity: "high",
          domain: dom,
          stationName: st.name || meta.label,
          title: `${st.name || dom} 已被风险隔离`,
          detail: st.flagReason
            ? `平台监测触发风险标记：${st.flagReason}，建议立即暂停充值并转移业务 Key。`
            : "平台监测触发异常风险标记，建议立即检查余额并切换至备用通道。",
          uptime30d: st.uptime30d,
          occurredAt: st.updatedAt || nowIso,
        });
      } else if (st.status !== "active") {
        alerts.push({
          id: `status:${dom}`,
          kind: "outage_risk",
          severity: "high",
          domain: dom,
          stationName: st.name || meta.label,
          title: `${st.name || dom} 当前状态异常（${st.status}）`,
          detail: "站点巡检显示当前不可达或已下线，请尽快核对剩余额度并启用备用站。",
          uptime30d: st.uptime30d,
          occurredAt: st.updatedAt || nowIso,
        });
      } else if ((st.uptime30d != null && st.uptime30d < 90) || hasRecentOutageStreak(st.hbStrip)) {
        alerts.push({
          id: `uptime:${dom}`,
          kind: "outage_risk",
          severity: "medium",
          domain: dom,
          stationName: st.name || meta.label,
          title: `${st.name || dom} 稳定性波动警告`,
          detail:
            st.uptime30d != null
              ? `近 30 天在线率降至 ${Math.round(st.uptime30d)}%${hasRecentOutageStreak(st.hbStrip) ? "，且最近连续心跳异常" : ""}，建议提前配置备用路由。`
              : "最近连续心跳探测出现异常，建议关注响应延迟并准备备用 Key。",
          uptime30d: st.uptime30d,
          occurredAt: st.updatedAt || nowIso,
        });
      }
    }
  }

  // 2) Intersect watched domains with snapshot `price_changes`
  if (core && Array.isArray(core.changes)) {
    const dedup = new Set<string>();
    for (const ch of core.changes) {
      const dom = String(ch[1] || "").trim().toLowerCase();
      const target = targets.get(dom);
      if (!target) continue;
      const changeType = String(ch[5] || "");
      const pct = typeof ch[8] === "number" ? ch[8] : null;
      const modelSlug = String(ch[3] || "");
      const modelName = String(ch[4] || modelSlug);
      const stationName = String(ch[2] || target.label);
      const oldIn = typeof ch[6] === "number" ? ch[6] : null;
      const newIn = typeof ch[7] === "number" ? ch[7] : null;
      const occurredAt = String(ch[9] || nowIso);

      const dedupKey = `${dom}:${modelSlug}:${changeType}`;
      if (dedup.has(dedupKey)) continue;

      if (changeType === "up" && (pct == null || Math.abs(pct) >= thresholdPct)) {
        dedup.add(dedupKey);
        const pctLabel = pct != null ? `+${Math.round(Math.abs(pct))}%` : "明显上调";
        alerts.push({
          id: `up:${ch[0]}`,
          kind: "price_hike",
          severity: pct != null && Math.abs(pct) >= 25 ? "high" : "medium",
          domain: dom,
          stationName,
          title: `${stationName} · ${modelName} 暗中涨价 ${pctLabel}`,
          detail:
            oldIn != null && newIn != null
              ? `输入单价由 ¥${oldIn.toFixed(2)}/M 涨至 ¥${newIn.toFixed(2)}/M，建议复核消耗或切回更优站点。`
              : `监测到该站 ${modelName} 价格上调 ${pctLabel}，建议核对实际扣费。`,
          modelSlug,
          modelName,
          oldInCny: oldIn,
          newInCny: newIn,
          pctDelta: pct,
          occurredAt,
        });
      } else if (includePriceDrop && changeType === "down" && (pct == null || Math.abs(pct) >= thresholdPct)) {
        dedup.add(dedupKey);
        const pctLabel = pct != null ? `-${Math.round(Math.abs(pct))}%` : "下调";
        alerts.push({
          id: `down:${ch[0]}`,
          kind: "price_drop",
          severity: "info",
          domain: dom,
          stationName,
          title: `${stationName} · ${modelName} 降价 ${pctLabel}`,
          detail:
            oldIn != null && newIn != null
              ? `输入单价由 ¥${oldIn.toFixed(2)}/M 降至 ¥${newIn.toFixed(2)}/M，性价比提升。`
              : `监测到该站 ${modelName} 价格下调 ${pctLabel}。`,
          modelSlug,
          modelName,
          oldInCny: oldIn,
          newInCny: newIn,
          pctDelta: pct,
          occurredAt,
        });
      }
    }
  }

  // Sort: high outage/hike first, then medium, then info, newest first
  const sevRank = { high: 0, medium: 1, info: 2 };
  const kindRank = { price_hike: 0, outage_risk: 1, price_drop: 2 };
  alerts.sort(
    (a, b) =>
      sevRank[a.severity] - sevRank[b.severity] ||
      kindRank[a.kind] - kindRank[b.kind] ||
      b.occurredAt.localeCompare(a.occurredAt),
  );

  return { alerts, stationHealth };
}

function buildDispatchCard(alerts: VaultAlertItem[], watchedCount: number, actionUrl: string): WebhookCardInput {
  const topSeverity = alerts.some((a) => a.severity === "high")
    ? "high"
    : alerts.some((a) => a.severity === "medium")
      ? "medium"
      : "info";

  const title =
    alerts.length === 1
      ? `RelayPrice 预警：${alerts[0]!.title}`
      : `RelayPrice 预警：${alerts.length} 条新异常（共盯盘 ${watchedCount} 站）`;

  const kindTag: Record<VaultAlertItem["kind"], string> = {
    price_hike: "🔺 [暗中涨价]",
    outage_risk: "⚠️ [掉线/风险]",
    price_drop: "📉 [降价捡漏]",
  };

  const lines = alerts
    .slice(0, 8)
    .map((a) => `${kindTag[a.kind]} ${a.title}（${a.domain}）— ${a.detail}`);
  if (alerts.length > 8) {
    lines.push(`……其余 ${alerts.length - 8} 条预警请前往工作台查看完整明细`);
  }
  lines.push(`核查与切回备用通道：${actionUrl}`);

  return {
    event: "vault_alert",
    title,
    lines,
    actionUrl,
    severity: topSeverity,
  };
}

/**
 * POST /api/v1/vault/alerts/check
 * Zero-knowledge & zero-D1-read alert check for a user's Vault stations:
 * accepts only station domains / siteTokens (NEVER API keys), intersects with
 * snapshot `price_changes` + live 30d stability / heartbeat / flagged status.
 */
vaultAlertRoutes.post("/vault/alerts/check", async (c) => {
  c.header("Cache-Control", "no-store");
  if (!(await isAuthenticatedUser(c))) {
    return authRequiredJson(c, "查看 Vault 涨价与掉线预警需先登录账号");
  }

  const body = (await c.req.json().catch(() => null)) as {
    items?: Array<{ domain?: unknown; siteToken?: unknown; name?: unknown }>;
    thresholdPct?: unknown;
  } | null;

  const rawItems = Array.isArray(body?.items) ? body!.items.slice(0, 100) : [];
  const thresholdPct = Math.min(200, Math.max(1, Number(body?.thresholdPct) || 10));

  const resolvedMap = new Map<string, { domain: string; label: string }>();
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    let dom = "";
    if (typeof item.siteToken === "string" && item.siteToken.trim()) {
      const dec = await decodeSiteToken(item.siteToken.trim(), c.env);
      if (dec) dom = normalizeDomainToken(dec);
    }
    if (!dom && typeof item.domain === "string" && item.domain.trim()) {
      dom = normalizeDomainToken(item.domain);
    }
    if (!dom) continue;
    const label = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 80) : dom;
    if (!resolvedMap.has(dom)) {
      resolvedMap.set(dom, { domain: dom, label });
    }
  }

  const [core, stations] = await Promise.all([loadCoreSnapshot(c.env), loadStationsSnapshot(c.env)]);
  const nowIso = new Date().toISOString();
  const { alerts, stationHealth } = evaluateVaultAlerts({
    targets: resolvedMap,
    thresholdPct,
    includeOutage: true,
    includePriceDrop: true,
    core,
    stations,
    nowIso,
  });

  const counts = {
    total: alerts.length,
    priceHikes: alerts.filter((a) => a.kind === "price_hike").length,
    outageRisks: alerts.filter((a) => a.kind === "outage_risk").length,
    priceDrops: alerts.filter((a) => a.kind === "price_drop").length,
  };

  // Every logged-in user gets the full alert list for free (no preview truncation).
  const visibleAlerts = alerts;

  return c.json({
    ok: true as const,
    checkedCount: resolvedMap.size,
    thresholdPct,
    isMember: true,
    // Deprecated alias kept for older clients: always true for a logged-in caller.
    isSubscriber: true,
    truncatedCount: 0,
    counts,
    alerts: visibleAlerts,
    stationHealth,
    snapshotUpdatedAt: core?.updatedAt ?? null,
    // Also expose 3 recent market-wide price hikes (masked) when user's vault has 0 alerts,
    // so users immediately see how the radar catches silent hikes.
    marketSampleHikes:
      core && alerts.length === 0
        ? core.changes
            .filter((ch) => ch[5] === "up" && (typeof ch[8] !== "number" || Math.abs(ch[8]) >= 10))
            .slice(0, 3)
            .map((ch) => ({
              stationName: String(ch[2] || ""),
              maskedDomain: maskDomain(String(ch[1] || "")),
              modelName: String(ch[4] || ch[3] || ""),
              pctDelta: typeof ch[8] === "number" ? ch[8] : null,
              occurredAt: String(ch[9] || ""),
            }))
        : [],
  });
});

/**
 * GET /api/v1/vault/alerts/prefs
 * Returns user's saved Vault alert notification settings from AUTH_KV.
 */
vaultAlertRoutes.get("/vault/alerts/prefs", async (c) => {
  c.header("Cache-Control", "no-store");
  const username = await getAuthenticatedUsername(c);
  if (!username) {
    return authRequiredJson(c, "查看预警订阅设置需先登录账号");
  }
  let prefs = defaultAlertPrefs(username);
  if (c.env.AUTH_KV) {
    const saved = await c.env.AUTH_KV.get<VaultAlertPrefs>(`${ALERT_PREFS_PREFIX}${username}`, "json").catch(() => null);
    if (saved && typeof saved === "object") {
      prefs = { ...prefs, ...saved };
    }
  }
  return c.json({
    ok: true as const,
    isMember: true,
    // Deprecated alias kept for older clients: always true for a logged-in caller.
    isSubscriber: true,
    subscriptionExpiresAt: null,
    maxWatchedDomains: MAX_WATCHED_DOMAINS,
    prefs,
  });
});

/**
 * PUT /api/v1/vault/alerts/prefs
 * Persists user's Vault alert rules in AUTH_KV (0 D1 writes).
 */
vaultAlertRoutes.put("/vault/alerts/prefs", async (c) => {
  c.header("Cache-Control", "no-store");
  const username = await getAuthenticatedUsername(c);
  if (!username) {
    return authRequiredJson(c, "保存预警订阅设置需先登录账号");
  }
  if (!c.env.AUTH_KV) {
    return c.json({ ok: false, error: "storage_unavailable" }, 503);
  }

  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "invalid_payload" }, 400);
  }

  // Per-user save throttle (webhook/prefs writes are free for everyone, so abuse is bounded here).
  {
    const hourBucket = new Date().toISOString().slice(0, 13);
    const rlKey = `${ALERT_SAVE_RL_PREFIX}${username}:${hourBucket}`;
    const used = Number((await c.env.AUTH_KV.get(rlKey)) || "0") || 0;
    if (used >= ALERT_SAVE_HOURLY_LIMIT) {
      return c.json(
        {
          ok: false,
          error: "rate_limited",
          message: `保存预警设置每小时最多 ${ALERT_SAVE_HOURLY_LIMIT} 次，请稍后再试`,
        },
        429,
      );
    }
    await c.env.AUTH_KV.put(rlKey, String(used + 1), { expirationTtl: ALERT_TEST_RL_TTL_SEC });
  }

  const email = typeof body.email === "string" ? body.email.trim().slice(0, 120) : "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ ok: false, error: "请输入有效的预警接收邮箱" }, 400);
  }

  const webhookUrl = typeof body.webhookUrl === "string" ? body.webhookUrl.trim().slice(0, 300) : "";
  if (webhookUrl) {
    const urlCheck = parseSafeWebhookUrl(webhookUrl);
    if (!urlCheck.ok) {
      return c.json({ ok: false, error: urlCheck.message }, 400);
    }
  }

  const rawWatched = Array.isArray(body.watchedDomains) ? body.watchedDomains : [];
  const watchedDomains: string[] = [];
  const seen = new Set<string>();
  for (const item of rawWatched) {
    if (typeof item !== "string") continue;
    const dom = normalizeDomainToken(item);
    if (dom && !seen.has(dom)) {
      seen.add(dom);
      watchedDomains.push(dom);
      if (watchedDomains.length >= MAX_WATCHED_DOMAINS) break;
    }
  }

  const next: VaultAlertPrefs = {
    enabled: Boolean(body.enabled),
    email,
    hikeThresholdPct: Math.min(200, Math.max(1, Math.round(Number(body.hikeThresholdPct) || 10))),
    notifyOutage: body.notifyOutage !== false,
    notifyPriceDrop: body.notifyPriceDrop !== false,
    webhookUrl,
    watchedDomains,
    updatedAt: new Date().toISOString(),
  };

  await c.env.AUTH_KV.put(`${ALERT_PREFS_PREFIX}${username}`, JSON.stringify(next));
  return c.json({ ok: true as const, prefs: next });
});

/**
 * POST /api/v1/vault/alerts/test
 * Sends a single readable test alert card to the user's supplied or saved Webhook URL.
 * Rate limited to 3 test sends per user per hour in AUTH_KV.
 */
vaultAlertRoutes.post("/vault/alerts/test", async (c) => {
  c.header("Cache-Control", "no-store");
  const username = await getAuthenticatedUsername(c);
  if (!username) {
    return authRequiredJson(c, "发送测试告警需先登录账号");
  }

  const body = (await c.req.json().catch(() => null)) as { webhookUrl?: unknown } | null;
  let rawUrl = typeof body?.webhookUrl === "string" ? body.webhookUrl.trim().slice(0, 300) : "";
  if (!rawUrl && c.env.AUTH_KV) {
    const saved = await c.env.AUTH_KV.get<VaultAlertPrefs>(`${ALERT_PREFS_PREFIX}${username}`, "json").catch(() => null);
    if (saved && typeof saved.webhookUrl === "string") {
      rawUrl = saved.webhookUrl.trim().slice(0, 300);
    }
  }

  if (!rawUrl) {
    return c.json(
      {
        ok: false,
        delivered: false,
        provider: "generic" as const,
        httpStatus: 0,
        message: "请先填写飞书 / 企微 / 钉钉 Webhook 地址",
        error: "webhook_url_required",
      },
      400,
    );
  }

  const urlCheck = parseSafeWebhookUrl(rawUrl);
  if (!urlCheck.ok) {
    return c.json(
      {
        ok: false,
        delivered: false,
        provider: detectWebhookProvider(rawUrl),
        httpStatus: 0,
        message: urlCheck.message,
        error: urlCheck.error,
      },
      400,
    );
  }

  const { url: safeUrl, provider } = urlCheck;
  const providerLabel = PROVIDER_LABELS[provider];

  if (c.env.AUTH_KV) {
    const hourBucket = new Date().toISOString().slice(0, 13);
    const rlKey = `${ALERT_TEST_RL_PREFIX}${username}:${hourBucket}`;
    const used = Number((await c.env.AUTH_KV.get(rlKey)) || "0") || 0;
    if (used >= ALERT_TEST_HOURLY_LIMIT) {
      return c.json(
        {
          ok: false,
          delivered: false,
          provider,
          httpStatus: 429,
          message: `测试告警每小时最多发送 ${ALERT_TEST_HOURLY_LIMIT} 次，请稍后再试`,
          error: "rate_limited",
        },
        429,
      );
    }
    await c.env.AUTH_KV.put(rlKey, String(used + 1), { expirationTtl: ALERT_TEST_RL_TTL_SEC });
  }

  const actionUrl = getVerifyActionUrl(c.env);
  const payload = buildWebhookPayload(provider, {
    event: "vault_alert_test",
    title: "[测试告警] RelayPrice Vault 暗涨价 & 掉线雷达通知测试",
    lines: [
      `绑定账号：${username}`,
      "示例暗涨价提醒：[示例站点] Claude Sonnet 5.5 暗中涨价 +25%（输入单价 ¥10.00/M → ¥12.50/M）",
      "通知验证：Webhook 通道连接正常，后续检测到暗中涨价或掉线风险时将自动推送至此群组。",
      `查看与切站验真：${actionUrl}`,
    ],
    actionUrl,
    severity: "medium",
  });

  const result = await sendWebhookWithTimeout(safeUrl.toString(), payload, WEBHOOK_TIMEOUT_MS);
  if (result.delivered) {
    return c.json(
      {
        ok: true,
        delivered: true,
        provider,
        httpStatus: result.httpStatus,
        message: `已通过 ${providerLabel} 送达测试卡片 (HTTP ${result.httpStatus})`,
      },
      200,
    );
  }

  return c.json(
    {
      ok: false,
      delivered: false,
      provider,
      httpStatus: result.httpStatus,
      message: `通过 ${providerLabel} 发送失败${result.httpStatus ? ` (HTTP ${result.httpStatus})` : ""}${result.error ? `：${result.error}` : ""}`,
      error: result.error || "webhook_delivery_failed",
    },
    502,
  );
});

/**
 * POST /api/v1/internal/alerts/dispatch
 * Internal cron trigger protected by CRON_SECRET.
 * Paginates all `alert:pref:v1:` keys, filters Pro users with active webhooks,
 * deduplicates alerts over 24h (`alert:sent:v1:<user>:<alertId>`), and dispatches
 * up to 40 webhooks concurrently per invocation to stay safely under Workers subrequest caps.
 */
vaultAlertRoutes.post("/internal/alerts/dispatch", async (c) => {
  c.header("Cache-Control", "no-store");
  const secret = (c.env.CRON_SECRET || "").trim();
  if (!secret) {
    return c.json({ ok: false, error: "cron_secret_not_configured" }, 503);
  }

  const authHeader = (c.req.header("authorization") || "").trim();
  const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
  const provided = bearerMatch?.[1]?.trim() ?? "";
  if (!provided || !(await timingSafeEqual(provided, secret))) {
    return c.json({ ok: false, error: "unauthorized" }, 401);
  }

  if (!c.env.AUTH_KV || typeof c.env.AUTH_KV.list !== "function") {
    return c.json({ ok: false, error: "storage_unavailable" }, 503);
  }

  const kv = c.env.AUTH_KV;

  // 1) Exhaustively scan all `alert:pref:v1:` keys using KV cursor pagination
  const prefKeys: string[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined = undefined;
  do {
    const listed: KVNamespaceListResult<unknown, string> = await kv.list({
      prefix: ALERT_PREFS_PREFIX,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    for (const k of listed.keys) {
      if (k?.name) prefKeys.push(k.name);
    }
    if (listed.list_complete) {
      cursor = undefined;
    } else {
      const nextCursor: string = listed.cursor;
      if (!nextCursor || seenCursors.has(nextCursor)) {
        cursor = undefined;
      } else {
        seenCursors.add(nextCursor);
        cursor = nextCursor;
      }
    }
  } while (cursor);

  const [core, stations] = await Promise.all([loadCoreSnapshot(c.env), loadStationsSnapshot(c.env)]);

  const nowIso = new Date().toISOString();
  const actionUrl = getVerifyActionUrl(c.env);

  let scannedUsers = 0;
  let eligibleProUsers = 0;
  let skippedDedup = 0;

  interface DispatchJob {
    username: string;
    webhookUrl: string;
    provider: WebhookProvider;
    alerts: VaultAlertItem[];
    payload: Record<string, unknown>;
  }
  const dispatchQueue: DispatchJob[] = [];

  for (const prefKey of prefKeys) {
    scannedUsers++;
    const username = prefKey.slice(ALERT_PREFS_PREFIX.length).trim().toLowerCase();
    if (!username) continue;

    const prefs = await kv.get<VaultAlertPrefs>(prefKey, "json").catch(() => null);
    if (
      !prefs ||
      !prefs.enabled ||
      typeof prefs.webhookUrl !== "string" ||
      !prefs.webhookUrl.trim() ||
      !Array.isArray(prefs.watchedDomains) ||
      prefs.watchedDomains.length === 0
    ) {
      continue;
    }

    const urlCheck = parseSafeWebhookUrl(prefs.webhookUrl.trim());
    if (!urlCheck.ok) continue;

    // Webhook push is free for every logged-in user who saved prefs (no subscription gating).
    eligibleProUsers++;

    const targets = new Map<string, { domain: string; label: string }>();
    for (const rawDom of prefs.watchedDomains) {
      if (typeof rawDom !== "string") continue;
      const dom = normalizeDomainToken(rawDom);
      if (dom && !targets.has(dom)) {
        targets.set(dom, { domain: dom, label: dom });
      }
    }
    if (targets.size === 0) continue;

    const thresholdPct = Math.min(200, Math.max(1, Number(prefs.hikeThresholdPct) || 10));
    const { alerts } = evaluateVaultAlerts({
      targets,
      thresholdPct,
      includeOutage: prefs.notifyOutage !== false,
      includePriceDrop: prefs.notifyPriceDrop !== false,
      core,
      stations,
      nowIso,
    });
    if (alerts.length === 0) continue;

    // 24h idempotency filter (`alert:sent:v1:<username>:<alertId>`)
    const dedupChecks = await Promise.all(
      alerts.map(async (alert) => ({
        alert,
        sent: Boolean(await kv.get(`${ALERT_SENT_PREFIX}${username}:${alert.id}`).catch(() => null)),
      })),
    );
    const unsentAlerts: VaultAlertItem[] = [];
    for (const entry of dedupChecks) {
      if (entry.sent) {
        skippedDedup++;
      } else {
        unsentAlerts.push(entry.alert);
      }
    }
    if (unsentAlerts.length === 0) continue;

    const card = buildDispatchCard(unsentAlerts, targets.size, actionUrl);
    const payload = buildWebhookPayload(urlCheck.provider, card);
    dispatchQueue.push({
      username,
      webhookUrl: urlCheck.url.toString(),
      provider: urlCheck.provider,
      alerts: unsentAlerts,
      payload,
    });
  }

  // Enforce max 40 concurrent outbound webhooks per invocation to stay safely under Workers 50 subrequest cap
  const batch = dispatchQueue.slice(0, MAX_DISPATCH_WEBHOOKS);
  const deferredUsers = Math.max(0, dispatchQueue.length - batch.length);

  let sentUsers = 0;
  let failedUsers = 0;
  let alertsDispatched = 0;

  const sendResults = await Promise.allSettled(
    batch.map(async (job) => {
      const sendRes = await sendWebhookWithTimeout(job.webhookUrl, job.payload, WEBHOOK_TIMEOUT_MS);
      return { job, sendRes };
    }),
  );

  const dedupWrites: Promise<void>[] = [];
  for (const res of sendResults) {
    if (res.status === "fulfilled" && res.value.sendRes.delivered) {
      const { job } = res.value;
      sentUsers++;
      alertsDispatched += job.alerts.length;
      const sentAt = new Date().toISOString();
      for (const alert of job.alerts) {
        dedupWrites.push(
          kv.put(`${ALERT_SENT_PREFIX}${job.username}:${alert.id}`, sentAt, {
            expirationTtl: ALERT_SENT_DEDUP_TTL_SEC,
          }),
        );
      }
    } else {
      failedUsers++;
    }
  }
  if (dedupWrites.length > 0) {
    await Promise.allSettled(dedupWrites);
  }

  const summary = {
    ok: true as const,
    ranAt: new Date().toISOString(),
    scannedUsers,
    eligibleProUsers,
    sentUsers,
    failedUsers,
    skippedDedup,
    deferredUsers,
    alertsDispatched,
    snapshotUpdatedAt: core?.updatedAt ?? null,
  };
  await kv.put(ALERT_DISPATCH_LAST_KEY, JSON.stringify(summary)).catch(() => undefined);

  return c.json({
    ok: true as const,
    scannedUsers,
    eligibleProUsers,
    sentUsers,
    failedUsers,
    skippedDedup,
    deferredUsers,
    alertsDispatched,
  });
});

const INQUIRY_KIND_LABELS: Record<string, string> = {
  enterprise: "企业采购（按量 / 开票）",
  business: "认证入驻 / 申诉复核",
  whitelist: "白名单 / 申诉复核",
  subscription: "（历史）订阅咨询",
};

/**
 * Pushes a new B2B inquiry summary to the OPERATOR's own bot webhook right after it is stored.
 * Reuses the exact HTTPS + SSRF validation of `sendWebhookWithTimeout`. Never throws: returns `null`
 * when no webhook is configured, otherwise the (possibly failed) send result. Callers run it through
 * `waitUntil` so the public submit request is never blocked by the webhook.
 */
export async function dispatchInquiryWebhook(
  env: Env,
  record: BusinessInquiryRecord,
): Promise<WebhookSendResult | null> {
  const url = (env.INQUIRY_WEBHOOK_URL || env.ALERT_WEBHOOK_URL || "").trim();
  if (!url) return null;
  try {
    const provider = detectWebhookProvider(url);
    const origin = (env.SITE_ORIGIN || "https://agentied.work").trim().replace(/\/+$/, "");
    const lines = [
      `档位：${INQUIRY_KIND_LABELS[record.kind] ?? record.kind}`,
      `联系方式：${record.contact}`,
      record.organization ? `组织：${record.organization}` : "",
      record.budget ? `预算：${record.budget}` : "预算：未填写",
      record.invoiceType ? `发票需求：${record.invoiceType}` : "发票需求：未填写",
      record.domain ? `涉及站点：${record.domain}` : "",
      record.sourcePage ? `来源页：${record.sourcePage}` : "",
      `需求摘要：${record.message.slice(0, 120)}${record.message.length > 120 ? "…" : ""}`,
    ].filter(Boolean);
    const payload = buildWebhookPayload(provider, {
      event: "b2b_inquiry_new",
      title: `[新商务线索] ${INQUIRY_KIND_LABELS[record.kind] ?? record.kind}`,
      lines,
      actionUrl: `${origin}/admin`,
      severity: record.kind === "enterprise" ? "high" : "medium",
      timestamp: record.createdAt,
    });
    return await sendWebhookWithTimeout(url, payload, WEBHOOK_TIMEOUT_MS);
  } catch (err) {
    return {
      ok: false,
      delivered: false,
      provider: "generic",
      httpStatus: 0,
      error: err instanceof Error ? err.message : "inquiry_webhook_failed",
    };
  }
}

export interface IntakeSummaryWebhookInput {
  eventId: string;
  itemId: string;
  externalId: string;
  source: "submit" | "inquiry";
  kind: string;
  domain?: string;
  createdAt: string;
}

function sanitizeSafeWebhookToken(raw: string | undefined, maxLen: number): string {
  return String(raw || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Sends a strictly redacted metadata-only intake notification to the operator's dedicated intake webhook.
 * Uses ONLY `INTAKE_WEBHOOK_URL` or `INQUIRY_WEBHOOK_URL` — never falls back to generic `ALERT_WEBHOOK_URL`.
 * Never includes contact info, note/message body, pricing URLs, or any API keys.
 */
export async function dispatchIntakeSummaryWebhook(
  env: Env,
  summary: IntakeSummaryWebhookInput,
): Promise<WebhookSendResult> {
  const url = (env.INTAKE_WEBHOOK_URL || env.INQUIRY_WEBHOOK_URL || "").trim();
  if (!url) {
    return {
      ok: false,
      delivered: false,
      provider: "unconfigured",
      httpStatus: 0,
      error: "webhook_unconfigured",
    };
  }

  try {
    const provider = detectWebhookProvider(url);
    const origin = (env.SITE_ORIGIN || "https://agentied.work").trim().replace(/\/+$/, "") || "https://agentied.work";
    const eventId = sanitizeSafeWebhookToken(summary.eventId, 64);
    const itemId = sanitizeSafeWebhookToken(summary.itemId, 96);
    const externalId = sanitizeSafeWebhookToken(summary.externalId, 64);
    const source: "submit" | "inquiry" = summary.source === "inquiry" ? "inquiry" : "submit";
    const kind = sanitizeSafeWebhookToken(summary.kind, 48);
    const domain = sanitizeSafeWebhookToken(summary.domain, 120);
    const createdAt = sanitizeSafeWebhookToken(summary.createdAt, 40) || new Date().toISOString();

    const sourceLabel = source === "inquiry" ? "企业咨询" : "站长工单";
    const kindLabel = source === "inquiry" ? (INQUIRY_KIND_LABELS[kind] ?? kind) : kind;
    const actionUrl = `${origin}/admin?tab=inbox&item=${encodeURIComponent(itemId)}`;

    const lines = [
      `事件编号：${eventId}`,
      `工单编号：${externalId}`,
      `来源：${sourceLabel} (${source})`,
      `类型：${kindLabel}`,
      ...(domain ? [`涉及站点：${domain}`] : []),
      `收到时间：${createdAt}`,
    ];

    const payload = buildWebhookPayload(provider, {
      event: "intake_summary",
      title: `[新来件] ${sourceLabel} · ${kindLabel}`,
      lines,
      actionUrl,
      actionLabel: "前往后台收件箱处理",
      severity: source === "inquiry" && kind === "enterprise" ? "high" : "medium",
      timestamp: createdAt,
    });

    return await sendWebhookWithTimeout(url, payload, WEBHOOK_TIMEOUT_MS);
  } catch (err) {
    return {
      ok: false,
      delivered: false,
      provider: detectWebhookProvider(url),
      httpStatus: 0,
      error: err instanceof Error ? err.message : "intake_webhook_failed",
    };
  }
}

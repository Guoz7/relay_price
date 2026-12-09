import { Hono } from "hono";
import { isPrivateHost, type Env } from "../env.js";
import { normalizeDomainToken, resolveShieldContext } from "../lib/price-shield.js";
import { authRequiredJson, decodeSiteToken, getAuthenticatedUsername, isAuthenticatedUser, maskDomain } from "../lib/shield.js";
import { loadCoreSnapshot, loadStationsSnapshot } from "../lib/snapshot.js";

export const vaultAlertRoutes = new Hono<{ Bindings: Env }>();

const ALERT_PREFS_PREFIX = "alert:pref:v1:";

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
  const shieldCtx = await resolveShieldContext(c);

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
  const alerts: VaultAlertItem[] = [];
  const stationHealth: Record<
    string,
    {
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
  > = {};

  const nowIso = new Date().toISOString();

  // 1) Station health, risk flag, and outage streak checks
  if (stations) {
    for (const [dom, meta] of resolvedMap.entries()) {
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

  // 2) Intersect user's watched domains with snapshot `price_changes`
  if (core && Array.isArray(core.changes)) {
    const dedup = new Set<string>();
    for (const ch of core.changes) {
      const dom = String(ch[1] || "").trim().toLowerCase();
      if (!resolvedMap.has(dom)) continue;
      const changeType = String(ch[5] || "");
      const pct = typeof ch[8] === "number" ? ch[8] : null;
      const modelSlug = String(ch[3] || "");
      const modelName = String(ch[4] || modelSlug);
      const stationName = String(ch[2] || resolvedMap.get(dom)!.label);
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
      } else if (changeType === "down" && (pct == null || Math.abs(pct) >= thresholdPct)) {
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

  const counts = {
    total: alerts.length,
    priceHikes: alerts.filter((a) => a.kind === "price_hike").length,
    outageRisks: alerts.filter((a) => a.kind === "outage_risk").length,
    priceDrops: alerts.filter((a) => a.kind === "price_drop").length,
  };

  // Free users preview top 3 alerts cleanly; Pro subscribers unlock all alerts + push prefs
  const freePreviewLimit = 3;
  const visibleAlerts = shieldCtx.isSubscriber ? alerts : alerts.slice(0, freePreviewLimit);

  return c.json({
    ok: true as const,
    checkedCount: resolvedMap.size,
    thresholdPct,
    isSubscriber: shieldCtx.isSubscriber,
    truncatedCount: Math.max(0, alerts.length - visibleAlerts.length),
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
  const shieldCtx = await resolveShieldContext(c);
  let prefs = defaultAlertPrefs(username);
  if (c.env.AUTH_KV) {
    const saved = await c.env.AUTH_KV.get<VaultAlertPrefs>(`${ALERT_PREFS_PREFIX}${username}`, "json").catch(() => null);
    if (saved && typeof saved === "object") {
      prefs = { ...prefs, ...saved };
    }
  }
  return c.json({
    ok: true as const,
    isSubscriber: shieldCtx.isSubscriber,
    subscriptionExpiresAt: shieldCtx.subscriptionExpiresAt,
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

  const email = typeof body.email === "string" ? body.email.trim().slice(0, 120) : "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ ok: false, error: "请输入有效的预警接收邮箱" }, 400);
  }

  const webhookUrl = typeof body.webhookUrl === "string" ? body.webhookUrl.trim().slice(0, 300) : "";
  if (webhookUrl) {
    try {
      const u = new URL(webhookUrl);
      if (u.protocol !== "https:" || isPrivateHost(u.hostname)) {
        return c.json({ ok: false, error: "Webhook 仅支持公网 HTTPS 地址（如飞书/企微/钉钉机器人）" }, 400);
      }
    } catch {
      return c.json({ ok: false, error: "Webhook 地址格式无效" }, 400);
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
      if (watchedDomains.length >= 100) break;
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

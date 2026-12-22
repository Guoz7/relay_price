import { Hono, type Context } from "hono";
import { isPrivateHost, type Env } from "../env.js";
import { deliverOutboxItem, submitStationTicket } from "../lib/intake.js";
import { getAuthenticatedUsername, hashClientIp } from "../lib/shield.js";

export const merchantRoutes = new Hono<{ Bindings: Env }>();

const PROOF_METHODS = ["well_known_txt", "dns_txt", "status_notice"] as const;
type ProofMethod = (typeof PROOF_METHODS)[number];

const USAGE_TIERS = new Set(["lt_1m", "1m_50m", "50m_500m", "gt_500m"]);
const NOTICE_KINDS = new Set(["promo", "free", "charity", "maintenance"]);

const MAX_ACTIVE_NOTICES = 2;
const MAX_NOTICE_DAYS = 30;
const MAX_BODY_BYTES = 16_384;
const MAX_UPSTREAM_BYTES = 32_768;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SECRET_LEAK_RE = /sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/;
const MISLEADING_RE =
  /(?:唯一官方|唯一正版|官方授权|全网第一|全网最低|100%\s*保真|绝对不降智|稳赚|代刷|破解)/i;
const PROMO_NEG_RE =
  /暂停.{0,6}注册|关闭.{0,6}注册|停止注册|停服|下线|维护|故障|涨价|价格上调|风控收紧|封号|违规|跑路|恢复原价|倍率翻倍|价格翻倍|停止.{0,6}优惠|优惠.{0,6}结束|discount.{0,18}end|resume.{0,18}original\s+price/i;

// Preserved from V1 public risk-suspended registry
const STATIC_SUSPENDED_DOMAINS = new Set([
  "302.ai",
  "88api.ai",
  "9527.codes",
  "ai.soisp.xyz",
  "ai.xingqingyi.cn",
  "aimoniker.top",
  "aipipe.pro",
  "api.cheapdirectapi.asia",
  "api.nekocloud.vip",
  "api.nyxos.shop",
  "apibox.cc",
  "arcaiapi.com",
  "cloud.yiyongai.cn",
  "darkin.ai",
  "directapi.cn",
  "dunduntoken.com",
  "jiji.cc",
  "lbwcxknb.ccwu.cc",
  "memeapi.top",
  "openqiao.com",
  "origin.modelflare.dev",
  "qfgapi.com",
  "starlinkaisite.com",
  "tokendos.com",
  "weipangai.com",
  "zen-ai.top",
  "zerouter.ai",
]);

interface OwnershipProof {
  method: ProofMethod;
  evidence_url: string;
  token_sha256: string;
  http_status: number;
  verified_at: string;
  reason: string;
}

interface MerchantRecord {
  domain: string;
  brand_name: string;
  status: "verified" | "pending_review" | "suspended" | "revoked";
  tier: "claimed" | "probe_partner" | "verified_sponsor";
  official_url: string;
  daily_usage_tier: string;
  public_status_url: string;
  public_contact: { qq_group?: string; telegram?: string };
  ownership_proof: OwnershipProof;
  sla: {
    no_tamper_pledge: boolean;
    open_readonly_pricing: boolean;
    probe_key_submitted: boolean;
    pledge_accepted_at: string;
  };
  suspend_reason?: string;
  manage_token_sha256?: string;
}

interface MerchantNoticeRecord {
  id: string;
  domain: string;
  kind: string;
  title: string;
  summary: string;
  cta_url: string;
  starts_at: string;
  expires_at: string;
  days: number;
  status: "pending_review" | "approved" | "rejected";
}

function cleanText(raw: unknown, maxLen: number): string {
  return String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function normalizeClaimDomain(raw: unknown): string | null {
  let s = String(raw || "")
    .trim()
    .toLowerCase();
  if (!s || s.length > 253 || /\s/.test(s)) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol !== "https:" || u.username || u.password) return null;
      if (u.port && u.port !== "443") return null;
      s = u.hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    s = s.split(/[/?#]/)[0] || "";
    if (s.includes(":") || s.includes("@")) return null;
  }
  s = s.replace(/\.$/, "");
  if (!s || !s.includes(".") || isPrivateHost(s)) return null;
  const labels = s.split(".");
  if (labels.some((l) => !LABEL_RE.test(l))) return null;
  return s;
}

function isSameDomainOrSubdomain(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

function isSafeNoticeCta(rawUrl: unknown, claimedDomain: string): string | null {
  const s = String(rawUrl || "").trim();
  if (!s) return `/site/${encodeURIComponent(claimedDomain)}`;
  if (s.startsWith("/")) return s.startsWith("//") ? null : s.slice(0, 200);
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (u.port && u.port !== "443") return null;
    const h = u.hostname.toLowerCase().replace(/\.$/, "");
    if (!h || isPrivateHost(h) || !isSameDomainOrSubdomain(h, claimedDomain)) return null;
    return u.toString().slice(0, 300);
  } catch {
    return null;
  }
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomCode(byteLen = 12): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function expectedMarker(domain: string, code: string): string {
  return `agentied-verify=${domain}:${code}`;
}

async function safeHttpsFetchText(
  url: string,
  accept: string,
): Promise<{ status: number; text: string; error?: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { status: 0, text: "", error: "invalid_url" };
  }
  if (u.protocol !== "https:" || isPrivateHost(u.hostname)) {
    return { status: 0, text: "", error: "blocked_host" };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const resp = await fetch(u.toString(), {
      method: "GET",
      redirect: "manual",
      signal: ac.signal,
      headers: {
        Accept: accept,
        "User-Agent": "Mozilla/5.0 (compatible; RelayPriceBot/1.0; +https://agentied.work/about/)",
      },
    });
    if (resp.status >= 300 && resp.status < 400) {
      return { status: resp.status, text: "", error: "redirect_not_allowed" };
    }
    const text = (await resp.text()).slice(0, MAX_UPSTREAM_BYTES);
    return { status: resp.status, text };
  } catch (err) {
    return {
      status: 0,
      text: "",
      error: err instanceof Error && err.name === "AbortError" ? "timeout" : "fetch_error",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyOwnershipProof(
  domain: string,
  method: ProofMethod,
  code: string,
): Promise<{ ok: boolean; proof: OwnershipProof }> {
  const nowIso = new Date().toISOString();
  const cleanCode = String(code || "").trim();
  const tokenSha = await sha256Hex(cleanCode);
  if (!cleanCode || cleanCode.length < 8 || cleanCode.length > 96 || /\s/.test(cleanCode)) {
    return {
      ok: false,
      proof: {
        method,
        evidence_url: "",
        token_sha256: tokenSha,
        http_status: 0,
        verified_at: "",
        reason: "invalid_challenge_code",
      },
    };
  }
  const marker = expectedMarker(domain, cleanCode);

  if (method === "well_known_txt") {
    const evUrl = `https://${domain}/.well-known/agentied-verify.txt`;
    const r = await safeHttpsFetchText(evUrl, "text/plain,*/*");
    const matched = r.status === 200 && r.text.includes(marker);
    return {
      ok: matched,
      proof: {
        method,
        evidence_url: evUrl,
        token_sha256: tokenSha,
        http_status: r.status,
        verified_at: matched ? nowIso : "",
        reason: matched ? "matched" : r.error || `marker_not_found_http_${r.status}`,
      },
    };
  }

  if (method === "dns_txt") {
    const qUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(`_agentied-verify.${domain}`)}&type=TXT`;
    const r = await safeHttpsFetchText(qUrl, "application/dns-json");
    let matched = false;
    if (r.status === 200 && r.text) {
      try {
        const j = JSON.parse(r.text) as { Answer?: Array<{ type?: number; data?: string }> };
        for (const ans of Array.isArray(j.Answer) ? j.Answer : []) {
          if (ans?.type === 16 && String(ans.data || "").replace(/"/g, "").includes(marker)) {
            matched = true;
            break;
          }
        }
      } catch {
        // invalid json
      }
    }
    return {
      ok: matched,
      proof: {
        method,
        evidence_url: `dns://_agentied-verify.${domain}`,
        token_sha256: tokenSha,
        http_status: r.status,
        verified_at: matched ? nowIso : "",
        reason: matched ? "matched" : r.error || "dns_txt_marker_not_found",
      },
    };
  }

  for (const path of ["/api/status", "/api/v1/settings/public"]) {
    const evUrl = `https://${domain}${path}`;
    const r = await safeHttpsFetchText(evUrl, "application/json");
    if (r.status === 200 && r.text) {
      try {
        const j = JSON.parse(r.text) as Record<string, unknown>;
        const d = (j && typeof j.data === "object" && j.data ? j.data : j) as Record<string, unknown>;
        if (d && typeof d === "object") {
          const hay = [
            "notice",
            "announcement",
            "footer_html",
            "site_subtitle",
            "system_name",
            "site_name",
            "custom_footer",
          ]
            .map((k) => String(d[k] || ""))
            .join("\n");
          if (hay.includes(marker)) {
            return {
              ok: true,
              proof: {
                method,
                evidence_url: evUrl,
                token_sha256: tokenSha,
                http_status: r.status,
                verified_at: nowIso,
                reason: "matched",
              },
            };
          }
        }
      } catch {
        // continue
      }
    }
  }

  return {
    ok: false,
    proof: {
      method,
      evidence_url: `https://${domain}/api/status`,
      token_sha256: tokenSha,
      http_status: 0,
      verified_at: "",
      reason: "status_notice_marker_not_found",
    },
  };
}

async function isDomainSuspended(env: Env, domain: string): Promise<boolean> {
  if (STATIC_SUSPENDED_DOMAINS.has(domain)) return true;
  try {
    const row = await env.DB.prepare("SELECT is_flagged FROM stations WHERE domain = ? LIMIT 1")
      .bind(domain)
      .first<{ is_flagged: number }>();
    if (row?.is_flagged === 1) return true;
  } catch {
    // ignore read error
  }
  return false;
}

async function listKvMerchants(kv: KVNamespace | undefined): Promise<MerchantRecord[]> {
  if (!kv) return [];
  try {
    const list = await kv.list({ prefix: "merchant:", limit: 100 });
    const items = await Promise.all(
      list.keys.map((k) => kv.get<MerchantRecord>(k.name, "json").catch(() => null)),
    );
    return items.filter((m): m is MerchantRecord => Boolean(m && m.domain));
  } catch {
    return [];
  }
}

async function listKvNotices(kv: KVNamespace | undefined, domain?: string): Promise<MerchantNoticeRecord[]> {
  if (!kv) return [];
  try {
    const prefix = domain ? `notice_queue:${domain}:` : "notice_queue:";
    const list = await kv.list({ prefix, limit: 100 });
    const items = await Promise.all(
      list.keys.map((k) => kv.get<MerchantNoticeRecord>(k.name, "json").catch(() => null)),
    );
    return items.filter((n): n is MerchantNoticeRecord => Boolean(n && n.domain));
  } catch {
    return [];
  }
}

function sanitizeMerchantPublic(m: MerchantRecord) {
  return {
    domain: m.domain,
    brand_name: m.brand_name,
    status: m.status,
    tier: m.tier,
    method: m.ownership_proof?.method || "",
    verified_at: m.ownership_proof?.verified_at || "",
    sla: m.sla,
    suspend_reason: m.suspend_reason || "",
  };
}

/**
 * POST /api/v1/submit (and /api/submit alias)
 * Unified D1 intake for station inclusion, correction, sponsor inquiry, probe-key onboarding, or takedown.
 * Fail-closed on D1 write error (HTTP 503, accepted=false, receiptState="failed", no fake ticketId).
 */
merchantRoutes.post("/submit", async (c) => {
  c.header("Cache-Control", "no-store");
  const rawText = await c.req.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return c.json({ ok: false, accepted: false, receiptState: "rejected", storedInKv: false, error: "请求体过大" }, 413);
  }
  let body: {
    kind?: string;
    domain?: string;
    pricing?: string;
    ratio?: string;
    contact?: string;
    note?: string;
    idempotencyKey?: string;
  };
  try {
    body = JSON.parse(rawText || "{}");
  } catch {
    return c.json({ ok: false, accepted: false, receiptState: "rejected", storedInKv: false, error: "JSON 格式无效" }, 400);
  }

  const idempotencyKey =
    (c.req.header("Idempotency-Key") || c.req.header("X-Idempotency-Key") || body.idempotencyKey || "").trim() ||
    undefined;

  const [submitterUsername, ipHash] = await Promise.all([
    getAuthenticatedUsername(c).catch(() => null),
    hashClientIp(c, c.env).catch(() => ""),
  ]);

  const res = await submitStationTicket(c.env, {
    kind: body.kind,
    domain: body.domain,
    pricing: body.pricing,
    ratio: body.ratio,
    contact: body.contact,
    note: body.note,
    idempotencyKey,
    submitterUsername,
    ipHash,
  });

  if (!res.ok) {
    return c.json(
      {
        ok: false as const,
        accepted: false as const,
        receiptState: res.receiptState ?? ("failed" as const),
        storedInKv: false as const,
        code: res.code,
        error: res.error,
      },
      res.status,
    );
  }

  if (!res.deduped && res.outboxId) {
    const deliver = deliverOutboxItem(c.env, res.outboxId).catch(() => null);
    try {
      c.executionCtx.waitUntil(deliver);
    } catch {
      // No ExecutionContext in unit tests
    }
  }

  return c.json(
    {
      ok: true as const,
      accepted: true as const,
      receiptState: "queued_d1" as const,
      storedInKv: false as const,
      deduped: Boolean(res.deduped),
      ticketId: res.item.externalId,
      itemId: res.item.id,
      kind: res.item.kind,
      domain: res.item.domain,
      receivedAt: res.item.createdAt,
      message: res.deduped
        ? `检测到重复提交，已复用原工单 ${res.item.externalId}（已入队等待人工复核）。`
        : `已入队工单 ${res.item.externalId}，将在后台收件箱按序人工复核；如需补充材料可通过邮箱关联此编号。`,
    },
    200,
  );
});

async function handleMerchantGet(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  const kv = c.env.AUTH_KV;
  const rawDom = c.req.query("domain") || c.req.query("host");

  if (rawDom) {
    const dom = normalizeClaimDomain(rawDom);
    if (!dom) return c.json({ ok: false, error: "无效或受限域名" }, 400);
    const m = kv ? await kv.get<MerchantRecord>(`merchant:${dom}`, "json").catch(() => null) : null;
    const domNotices = await listKvNotices(kv, dom);
    return c.json({
      ok: true as const,
      enabled: Boolean(kv),
      kv_enabled: Boolean(kv),
      domain: dom,
      merchant: m ? sanitizeMerchantPublic(m) : null,
      notices: domNotices,
    });
  }

  const [merchants, notices] = await Promise.all([listKvMerchants(kv), listKvNotices(kv)]);
  const verified = merchants.filter((m) => m.status === "verified").map(sanitizeMerchantPublic);
  const suspended = Array.from(STATIC_SUSPENDED_DOMAINS).sort();

  return c.json({
    ok: true as const,
    enabled: Boolean(kv),
    kv_enabled: Boolean(kv),
    verified_count: verified.length,
    notice_count: notices.filter((n) => n.status === "approved").length,
    pending_notice_count: notices.filter((n) => n.status === "pending_review").length,
    suspended_count: suspended.length,
    merchants: verified,
    suspended,
  });
}

async function handleMerchantPost(c: Context<{ Bindings: Env }>) {
  c.header("Cache-Control", "no-store");
  const rawText = await c.req.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return c.json({ ok: false, error: "请求体过大" }, 413);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawText || "{}") as Record<string, unknown>;
  } catch {
    return c.json({ ok: false, error: "JSON 格式无效" }, 400);
  }

  const action = String(body.action || "").trim();
  const dom = normalizeClaimDomain(body.domain);
  if (!dom) {
    return c.json({ ok: false, error: "请填写真实公网域名（拒绝内网/IP）" }, 400);
  }

  if (await isDomainSuspended(c.env, dom)) {
    return c.json(
      { ok: false, error: `${dom} 曾触发防造假/风控熔断，当前禁止自助认领或发布活动` },
      403,
    );
  }

  const kv = c.env.AUTH_KV;

  if (action === "init_claim") {
    const rawMethod = String(body.method || "well_known_txt");
    const method: ProofMethod = (PROOF_METHODS as readonly string[]).includes(rawMethod)
      ? (rawMethod as ProofMethod)
      : "well_known_txt";
    const code = randomCode(12);
    const marker = expectedMarker(dom, code);
    if (kv) {
      await kv.put(`challenge:${dom}:${code}`, JSON.stringify({ domain: dom, method, created_at: Date.now() }), {
        expirationTtl: 1800,
      });
    }
    const instructionsMap: Record<ProofMethod, string> = {
      well_known_txt: `在 https://${dom}/.well-known/agentied-verify.txt 放置纯文本：${marker}`,
      dns_txt: `添加 DNS TXT 记录 _agentied-verify.${dom} 值为：${marker}`,
      status_notice: `将标记 ${marker} 临时写入站点公开公告（/api/status notice 或 settings/public）`,
    };
    const cli = `python tools/merchants.py verify-claim --domain ${dom} --method ${method} --code ${code} --no-tamper-pledge --approve`;
    return c.json({
      ok: true as const,
      action,
      domain: dom,
      method,
      code,
      marker,
      kv_enabled: Boolean(kv),
      instructions: instructionsMap[method],
      cli_preview: cli,
    });
  }

  if (action === "verify_claim") {
    const rawMethod = String(body.method || "well_known_txt");
    const method: ProofMethod = (PROOF_METHODS as readonly string[]).includes(rawMethod)
      ? (rawMethod as ProofMethod)
      : "well_known_txt";
    const code = String(body.code || "").trim();
    if (!body.no_tamper_pledge) {
      return c.json({ ok: false, error: "必须勾选承诺不造假、不混池且接受客观独立打分" }, 400);
    }
    const res = await verifyOwnershipProof(dom, method, code);
    if (!res.ok) {
      return c.json(
        {
          ok: false,
          action,
          domain: dom,
          verified: false,
          proof: res.proof,
          error: `所有权核验未通过：${res.proof.reason}`,
        },
        422,
      );
    }

    const brand = cleanText(body.brand_name || dom, 40) || dom;
    const qq = cleanText(body.qq_group || "", 32);
    const tg = cleanText(body.telegram || "", 60);
    const usageTier = USAGE_TIERS.has(String(body.daily_usage_tier || "")) ? String(body.daily_usage_tier) : "";
    const rawStatusUrl = String(body.public_status_url || "").trim();
    const safeStatusUrl = rawStatusUrl ? isSafeNoticeCta(rawStatusUrl, dom) : "";
    const pubStatusUrl = safeStatusUrl && safeStatusUrl.startsWith("https://") ? safeStatusUrl : "";

    const claimRec: MerchantRecord = {
      domain: dom,
      brand_name: brand,
      status: kv ? "verified" : "pending_review",
      tier: "claimed",
      official_url: `https://${dom}/`,
      daily_usage_tier: usageTier,
      public_status_url: pubStatusUrl,
      public_contact: { ...(qq ? { qq_group: qq } : {}), ...(tg ? { telegram: tg } : {}) },
      ownership_proof: res.proof,
      sla: {
        no_tamper_pledge: true,
        open_readonly_pricing: Boolean(body.open_pricing),
        probe_key_submitted: Boolean(body.probe_key),
        pledge_accepted_at: res.proof.verified_at,
      },
    };

    let issuedToken = "";
    if (kv) {
      issuedToken = `agm_${randomCode(16)}`;
      claimRec.manage_token_sha256 = await sha256Hex(issuedToken);
      await kv.put(`merchant:${dom}`, JSON.stringify(claimRec));
    }

    const cli = `python tools/merchants.py verify-claim --domain ${dom} --method ${method} --code ${code} --brand "${brand}" --no-tamper-pledge --approve`;
    return c.json({
      ok: true as const,
      action,
      domain: dom,
      verified: true,
      kv_saved: Boolean(kv),
      manage_token: issuedToken || null,
      claim: sanitizeMerchantPublic(claimRec),
      cli_archive_cmd: cli,
    });
  }

  if (action === "publish_notice") {
    const kvM = kv ? await kv.get<MerchantRecord>(`merchant:${dom}`, "json").catch(() => null) : null;
    if (!kvM || kvM.status !== "verified") {
      return c.json({ ok: false, error: "请先完成域名所有权核验认领后再提交活动" }, 403);
    }
    const authHdr = String(c.req.header("Authorization") || "");
    const tok = authHdr.replace(/^Bearer\s+/i, "").trim();
    if (!tok || (await sha256Hex(tok)) !== kvM.manage_token_sha256) {
      return c.json({ ok: false, error: "缺少有效商家认领令牌（Authorization: Bearer agm_...）" }, 401);
    }

    const kind = String(body.kind || "").trim().toLowerCase();
    if (!NOTICE_KINDS.has(kind)) {
      return c.json({ ok: false, error: `无效的通知类型：${kind}` }, 400);
    }
    const rawTitle = String(body.title || "");
    const rawSummary = String(body.summary || "");
    if (SECRET_LEAK_RE.test(rawTitle) || SECRET_LEAK_RE.test(rawSummary)) {
      return c.json({ ok: false, error: "禁止在活动文案中包含密钥或敏感令牌" }, 400);
    }
    if (MISLEADING_RE.test(`${rawTitle} ${rawSummary}`)) {
      return c.json({ ok: false, error: "活动文案包含禁止的绝对化/夸大营销词（如唯一官方、100%保真等）" }, 400);
    }
    if (kind !== "maintenance" && PROMO_NEG_RE.test(`${rawTitle} ${rawSummary}`)) {
      return c.json({ ok: false, error: "停服/维护/涨价类文案请选用 maintenance 维护公告类型" }, 400);
    }

    const title = cleanText(rawTitle, 60);
    const summary = cleanText(rawSummary, 160);
    if (title.length < 4) return c.json({ ok: false, error: "活动标题至少 4 个字" }, 400);
    if (summary.length < 8) return c.json({ ok: false, error: "活动详情说明至少 8 个字" }, 400);

    const ctaUrl = isSafeNoticeCta(body.cta_url, dom);
    if (!ctaUrl) {
      return c.json({ ok: false, error: "跳转外链必须为已认领域名同域 HTTPS 地址（或留空默认站内档案页）" }, 400);
    }

    const days = Math.min(MAX_NOTICE_DAYS, Math.max(1, Math.floor(Number(body.days || 14) || 14)));
    const nowMs = Date.now();
    const existing = await listKvNotices(kv, dom);
    const activeCnt = existing.filter(
      (n) => (n.status === "approved" || n.status === "pending_review") && Date.parse(n.expires_at || "") > nowMs,
    ).length;
    if (activeCnt >= MAX_ACTIVE_NOTICES) {
      return c.json({ ok: false, error: `每站最多同时存在 ${MAX_ACTIVE_NOTICES} 条生效/待审活动` }, 400);
    }

    const noticeId = `mn_${(await sha256Hex(`${dom}:${title}:${nowMs}`)).slice(0, 10)}`;
    const savedNotice: MerchantNoticeRecord = {
      id: noticeId,
      domain: dom,
      kind,
      title,
      summary,
      cta_url: ctaUrl,
      starts_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + days * 86_400_000).toISOString(),
      days,
      status: "pending_review",
    };

    if (kv) {
      await kv.put(`notice_queue:${dom}:${noticeId}`, JSON.stringify(savedNotice), {
        expirationTtl: MAX_NOTICE_DAYS * 86_400,
      });
    }

    const cli = `python tools/merchants.py publish-notice --domain ${dom} --kind ${savedNotice.kind} --title "${savedNotice.title}" --summary "${savedNotice.summary}" --cta-url "${savedNotice.cta_url}" --days ${savedNotice.days} --approve`;
    return c.json({
      ok: true as const,
      action,
      domain: dom,
      kv_queued: Boolean(kv),
      notice: savedNotice,
      cli_archive_cmd: cli,
    });
  }

  return c.json({ ok: false, error: `未知 action: ${action}` }, 400);
}

merchantRoutes.get("/merchant", handleMerchantGet);
merchantRoutes.post("/merchant", handleMerchantPost);

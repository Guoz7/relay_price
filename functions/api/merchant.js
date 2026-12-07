/**
 * Strict Merchant Claim, Ownership Verification & Verified Notice API
 * (Cloudflare Pages Function: GET / POST /api/merchant).
 *
 * Security & anti-spoof guarantees:
 * - Reuses strict SSRF hostname validation (`isBlockedHost`) from `./verify.js`.
 * - Fetches only HTTPS public endpoints with `redirect: "manual"` and bounded response size.
 * - Claiming or publishing NEVER alters station scores or ranking order.
 * - Rejects claims/notices on stations flagged `fake` or `suspect`, and enforces URL lock + 30d TTL.
 * - Gracefully supports read/challenge preview & validated payload export even when `MERCHANT_KV` is unbound.
 */

import { isBlockedHost } from "./verify.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store",
};

export const PROOF_METHODS = ["well_known_txt", "dns_txt", "status_notice"];
export const USAGE_TIERS = ["lt_1m", "1m_50m", "50m_500m", "gt_500m"];
export const NOTICE_KINDS = ["promo", "free", "charity", "maintenance"];
export const MAX_ACTIVE_NOTICES = 2;
export const MAX_NOTICE_DAYS = 30;
const MAX_BODY_BYTES = 16384;
const MAX_UPSTREAM_BYTES = 32768;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SECRET_LEAK_RE = /sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/;
const MISLEADING_RE = /(?:唯一官方|唯一正版|官方授权|全网第一|全网最低|100%\s*保真|绝对不降智|稳赚|代刷|破解)/i;
const PROMO_NEG_RE = /暂停.{0,6}注册|关闭.{0,6}注册|停止注册|停服|下线|维护|故障|涨价|价格上调|风控收紧|封号|违规|跑路|恢复原价|倍率翻倍|价格翻倍|停止.{0,6}优惠|优惠.{0,6}结束|discount.{0,18}end|resume.{0,18}original\s+price/i;

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

function cleanText(raw, maxLen) {
  return String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function normalizeClaimDomain(raw) {
  let s = String(raw || "").trim().toLowerCase();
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
    s = s.split(/[/?#]/)[0];
    if (s.includes(":") || s.includes("@")) return null;
  }
  s = s.replace(/\.$/, "");
  if (!s || !s.includes(".") || isBlockedHost(s)) return null;
  const labels = s.split(".");
  if (labels.some((l) => !LABEL_RE.test(l))) return null;
  return s;
}

export function expectedMarker(domain, code) {
  const dom = normalizeClaimDomain(domain) || String(domain || "").trim().toLowerCase();
  const cleanCode = String(code || "").trim().replace(/[^A-Za-z0-9._-]/g, "");
  return `agentied-claim=${dom}:${cleanCode}`;
}

export function isSafeNoticeCta(ctaUrl, claimedDomain) {
  const dom = normalizeClaimDomain(claimedDomain);
  if (!dom) return null;
  const s = String(ctaUrl || "").trim();
  if (!s) return `/site/${dom}/`;
  if (/\s/.test(s)) return null;
  const low = s.toLowerCase();
  if (low.includes("javascript:") || low.includes("data:") || s.startsWith("//")) return null;
  if (s.startsWith(`/site/${dom}/`) && s.length <= 200) return s;
  if (s.startsWith("https://")) {
    try {
      const u = new URL(s);
      if (u.username || u.password || (u.port && u.port !== "443")) return null;
      const h = normalizeClaimDomain(u.hostname);
      if (!h) return null;
      if (h === dom || h.endsWith(`.${dom}`)) return s.slice(0, 260);
    } catch {
      return null;
    }
  }
  return null;
}

async function sha256Hex(text) {
  const buf = new TextEncoder().encode(String(text || ""));
  const dig = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(dig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomCode() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function safeHttpsFetchText(url, accept = "text/plain,application/json,*/*", fetchFn = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetchFn(url, {
      method: "GET",
      redirect: "manual",
      headers: { Accept: accept, "User-Agent": "RelayPriceBot/1.0 (+https://agentied.work/merchant/)" },
      signal: ctrl.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return { status: res.status, text: "", error: "redirect_blocked" };
    }
    const raw = await res.text();
    return { status: res.status, text: raw.slice(0, MAX_UPSTREAM_BYTES), error: "" };
  } catch (e) {
    return { status: 0, text: "", error: e && e.name ? String(e.name) : "fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyOwnershipProof(domain, method, code, fetchFn = fetch) {
  const dom = normalizeClaimDomain(domain);
  if (!dom) return { ok: false, proof: { method, reason: "invalid_or_blocked_domain" } };
  if (!PROOF_METHODS.includes(method)) return { ok: false, proof: { method, reason: "unsupported_method" } };
  const cleanCode = String(code || "").trim().replace(/[^A-Za-z0-9._-]/g, "");
  if (cleanCode.length < 8) return { ok: false, proof: { method, reason: "challenge_code_too_short" } };

  const marker = expectedMarker(dom, cleanCode);
  const tokenSha = await sha256Hex(marker);
  const nowIso = new Date().toISOString().replace(/\.\d+Z$/, "+00:00");

  if (method === "well_known_txt") {
    const evUrl = `https://${dom}/.well-known/agentied-verify.txt`;
    const r = await safeHttpsFetchText(evUrl, "text/plain,*/*", fetchFn);
    const matched = r.status === 200 && r.text.includes(marker);
    return {
      ok: matched,
      proof: {
        method,
        evidence_url: evUrl,
        token_sha256: tokenSha,
        http_status: r.status,
        verified_at: matched ? nowIso : "",
        reason: matched ? "matched" : (r.error || `marker_not_found_http_${r.status}`),
      },
    };
  }

  if (method === "dns_txt") {
    const qUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(`_agentied-verify.${dom}`)}&type=TXT`;
    const r = await safeHttpsFetchText(qUrl, "application/dns-json", fetchFn);
    let matched = false;
    if (r.status === 200 && r.text) {
      try {
        const j = JSON.parse(r.text);
        for (const ans of (j && Array.isArray(j.Answer) ? j.Answer : [])) {
          if (ans && ans.type === 16 && String(ans.data || "").replace(/"/g, "").includes(marker)) {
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
        evidence_url: `dns://_agentied-verify.${dom}`,
        token_sha256: tokenSha,
        http_status: r.status,
        verified_at: matched ? nowIso : "",
        reason: matched ? "matched" : (r.error || "dns_txt_marker_not_found"),
      },
    };
  }

  for (const path of ["/api/status", "/api/v1/settings/public"]) {
    const evUrl = `https://${dom}${path}`;
    const r = await safeHttpsFetchText(evUrl, "application/json", fetchFn);
    if (r.status === 200 && r.text) {
      try {
        const j = JSON.parse(r.text);
        const d = j && typeof j.data === "object" && j.data ? j.data : j;
        if (d && typeof d === "object") {
          const hay = ["notice", "announcement", "footer_html", "site_subtitle", "system_name", "site_name", "custom_footer"]
            .map((k) => String(d[k] || ""))
            .join("\n");
          if (hay.includes(marker)) {
            return {
              ok: true,
              proof: { method, evidence_url: evUrl, token_sha256: tokenSha, http_status: r.status, verified_at: nowIso, reason: "matched" },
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
      evidence_url: `https://${dom}/api/status`,
      token_sha256: tokenSha,
      http_status: 0,
      verified_at: "",
      reason: "status_notice_marker_not_found",
    },
  };
}

export function validateNoticeSubmission(merchant, rawNotice, existingNotices, opts = {}) {
  if (!merchant || typeof merchant !== "object") return { ok: false, reason: "merchant_not_claimed" };
  const dom = normalizeClaimDomain(merchant.domain);
  if (!dom) return { ok: false, reason: "invalid_merchant_domain" };
  if (merchant.status !== "verified") return { ok: false, reason: `merchant_status_${merchant.status || "unverified"}` };
  const verdict = String(opts.verdict || "").toLowerCase();
  if (verdict === "fake" || verdict === "suspect" || verdict === "downgraded") {
    return { ok: false, reason: `blocked_by_verification_verdict:${verdict}` };
  }

  const kind = String((rawNotice && rawNotice.kind) || "").trim().toLowerCase();
  if (!NOTICE_KINDS.includes(kind)) return { ok: false, reason: `invalid_kind:${kind}` };

  const rawTitle = String((rawNotice && rawNotice.title) || "");
  const rawSummary = String((rawNotice && rawNotice.summary) || "");
  if (SECRET_LEAK_RE.test(rawTitle) || SECRET_LEAK_RE.test(rawSummary)) return { ok: false, reason: "secret_like_token_forbidden" };
  if (MISLEADING_RE.test(`${rawTitle} ${rawSummary}`)) return { ok: false, reason: "misleading_marketing_claim_forbidden" };
  if (kind !== "maintenance" && PROMO_NEG_RE.test(`${rawTitle} ${rawSummary}`)) {
    return { ok: false, reason: "negative_shutdown_or_hike_text_mismatch" };
  }

  const title = cleanText(rawTitle, 60);
  const summary = cleanText(rawSummary, 160);
  if (title.length < 4) return { ok: false, reason: "title_too_short_min_4" };
  if (summary.length < 8) return { ok: false, reason: "summary_too_short_min_8" };

  const ctaUrl = isSafeNoticeCta(rawNotice && rawNotice.cta_url, dom);
  if (!ctaUrl) return { ok: false, reason: "cta_url_must_match_claimed_domain" };

  const nowMs = typeof opts.nowMs === "number" ? opts.nowMs : Date.now();
  const days = Math.min(MAX_NOTICE_DAYS, Math.max(1, Number((rawNotice && rawNotice.days) || 14) || 14));
  const startsMs = (rawNotice && rawNotice.starts_at && Date.parse(rawNotice.starts_at)) || nowMs;
  const expiresMs = (rawNotice && rawNotice.expires_at && Date.parse(rawNotice.expires_at)) || (startsMs + days * 86400000);
  if (expiresMs <= startsMs) return { ok: false, reason: "expires_at_must_be_after_starts_at" };
  if (expiresMs - startsMs > MAX_NOTICE_DAYS * 86400000 + 60000) return { ok: false, reason: `ttl_exceeds_${MAX_NOTICE_DAYS}_days` };
  if (expiresMs <= nowMs) return { ok: false, reason: "notice_already_expired" };

  const activeCnt = (Array.isArray(existingNotices) ? existingNotices : []).filter((n) => (
    n && n.domain === dom && n.status === "approved" && Date.parse(n.expires_at || "") > nowMs
  )).length;
  if (activeCnt >= MAX_ACTIVE_NOTICES) return { ok: false, reason: `active_notice_limit_${MAX_ACTIVE_NOTICES}_reached` };

  return {
    ok: true,
    notice: {
      domain: dom,
      kind,
      title,
      summary,
      cta_url: ctaUrl,
      starts_at: new Date(startsMs).toISOString().replace(/\.\d+Z$/, "+00:00"),
      expires_at: new Date(expiresMs).toISOString().replace(/\.\d+Z$/, "+00:00"),
      days,
      status: "pending_review",
    },
  };
}

async function loadStaticIndex(context) {
  try {
    if (context.env && context.env.ASSETS) {
      const r = await context.env.ASSETS.fetch(new Request(new URL("/merchants-index.json", context.request.url).toString()));
      if (r && r.ok) return await r.json();
    }
  } catch {
    // ignore
  }
  return { merchants: {}, notices: [], suspended: [] };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const rawDom = url.searchParams.get("domain") || url.searchParams.get("host");
  const idx = await loadStaticIndex(context);
  const merchants = (idx && idx.merchants) || {};
  const notices = (idx && idx.notices) || [];
  if (rawDom) {
    const dom = normalizeClaimDomain(rawDom);
    if (!dom) return jsonRes({ ok: false, error: "无效或受限域名" }, 400);
    let m = merchants[dom] || null;
    if (!m && context.env && context.env.MERCHANT_KV) {
      try {
        m = await context.env.MERCHANT_KV.get(`merchant:${dom}`, "json");
      } catch {
        // ignore
      }
    }
    const safeMerchant = m ? {
      domain: m.domain,
      brand_name: m.brand_name,
      status: m.status,
      tier: m.tier,
      method: m.ownership_proof ? m.ownership_proof.method : "",
      verified_at: m.ownership_proof ? m.ownership_proof.verified_at : "",
      suspend_reason: m.suspend_reason || "",
    } : null;
    const domNotices = notices.filter((n) => n && n.domain === dom);
    const kvOn = Boolean(context.env && context.env.MERCHANT_KV);
    return jsonRes({ ok: true, enabled: kvOn, kv_enabled: kvOn, domain: dom, merchant: safeMerchant, notices: domNotices });
  }
  const kvOn = Boolean(context.env && context.env.MERCHANT_KV);
  return jsonRes({
    ok: true,
    enabled: kvOn,
    kv_enabled: kvOn,
    verified_count: Object.values(merchants).filter((x) => x && x.status === "verified").length,
    notice_count: notices.length,
  });
}

export async function onRequestPost(context) {
  const rawText = await context.request.text();
  if (rawText.length > MAX_BODY_BYTES) return jsonRes({ ok: false, error: "请求体过大" }, 413);
  let body;
  try {
    body = JSON.parse(rawText || "{}");
  } catch {
    return jsonRes({ ok: false, error: "JSON 格式无效" }, 400);
  }
  const action = String(body.action || "").trim();
  const dom = normalizeClaimDomain(body.domain);
  if (!dom) return jsonRes({ ok: false, error: "请填写真实公网域名（拒绝内网/IP）" }, 400);

  const idx = await loadStaticIndex(context);
  const merchants = (idx && idx.merchants) || {};
  const staticNotices = (idx && idx.notices) || [];
  const kv = context.env && context.env.MERCHANT_KV;
  const suspendedSet = new Set(Array.isArray(idx && idx.suspended) ? idx.suspended : []);
  if (suspendedSet.has(dom)) {
    return jsonRes({ ok: false, error: `${dom} 曾触发防造假/风控熔断，当前禁止自助认领或发布活动` }, 403);
  }

  if (action === "init_claim") {
    const method = PROOF_METHODS.includes(body.method) ? body.method : "well_known_txt";
    const code = randomCode();
    const marker = expectedMarker(dom, code);
    if (kv) {
      await kv.put(`challenge:${dom}:${code}`, JSON.stringify({ domain: dom, method, created_at: Date.now() }), { expirationTtl: 1800 });
    }
    const cli = `python tools/merchants.py verify-claim --domain ${dom} --method ${method} --code ${code} --no-tamper-pledge --approve`;
    return jsonRes({
      ok: true,
      action,
      domain: dom,
      method,
      code,
      marker,
      kv_enabled: Boolean(kv),
      instructions: {
        well_known_txt: `在 https://${dom}/.well-known/agentied-verify.txt 放置纯文本：${marker}`,
        dns_txt: `添加 DNS TXT 记录 _agentied-verify.${dom} 值为：${marker}`,
        status_notice: `将标记 ${marker} 临时写入站点公开公告（/api/status notice 或 Sub2API system settings）`,
      }[method],
      cli_preview: cli,
    });
  }

  if (action === "verify_claim") {
    const method = PROOF_METHODS.includes(body.method) ? body.method : "well_known_txt";
    const code = String(body.code || "").trim();
    if (!body.no_tamper_pledge) {
      return jsonRes({ ok: false, error: "必须勾选承诺不造假、不混池且接受客观独立打分" }, 400);
    }
    const res = await verifyOwnershipProof(dom, method, code);
    if (!res.ok) {
      return jsonRes({ ok: false, action, domain: dom, verified: false, proof: res.proof, error: `所有权核验未通过：${res.proof.reason}` }, 422);
    }
    const brand = cleanText(body.brand_name || dom, 40) || dom;
    const qq = cleanText(body.qq_group || "", 32);
    const tg = cleanText(body.telegram || "", 60);
    const usageTier = USAGE_TIERS.includes(String(body.daily_usage_tier || "")) ? String(body.daily_usage_tier) : "";
    const rawStatusUrl = String(body.public_status_url || "").trim();
    const safeStatusUrl = rawStatusUrl ? isSafeNoticeCta(rawStatusUrl, dom) : "";
    const pubStatusUrl = safeStatusUrl && safeStatusUrl.startsWith("https://") ? safeStatusUrl : "";
    const claimRec = {
      domain: dom,
      brand_name: brand,
      status: kv ? "verified" : "pending_review",
      tier: "claimed",
      official_url: `https://${dom}/`,
      daily_usage_tier: usageTier,
      public_status_url: pubStatusUrl,
      public_contact: { ...(qq ? { qq_group: qq } : {}), ...(tg ? { telegram: tg } : {}) },
      ownership_proof: res.proof,
      sla: { no_tamper_pledge: true, open_readonly_pricing: Boolean(body.open_pricing), probe_key_submitted: Boolean(body.probe_key), pledge_accepted_at: res.proof.verified_at },
    };
    let issuedToken = "";
    if (kv) {
      issuedToken = "agm_" + randomCode();
      claimRec.manage_token_sha256 = await sha256Hex(issuedToken);
      await kv.put(`merchant:${dom}`, JSON.stringify(claimRec));
    }
    const cli = `python tools/merchants.py verify-claim --domain ${dom} --method ${method} --code ${code} --brand "${brand}" --no-tamper-pledge --approve`;
    return jsonRes({
      ok: true,
      action,
      domain: dom,
      verified: true,
      kv_saved: Boolean(kv),
      manage_token: issuedToken || null,
      claim: { ...claimRec, manage_token_sha256: undefined },
      cli_archive_cmd: cli,
    });
  }

  if (action === "publish_notice") {
    let m = merchants[dom] || null;
    if (kv) {
      const kvM = await kv.get(`merchant:${dom}`, "json");
      if (kvM) {
        const authHdr = String(context.request.headers.get("Authorization") || "");
        const tok = authHdr.replace(/^Bearer\s+/i, "").trim();
        if (!tok || (await sha256Hex(tok)) !== kvM.manage_token_sha256) {
          return jsonRes({ ok: false, error: "缺少有效商家认领令牌（Authorization: Bearer）" }, 401);
        }
        m = kvM;
      }
    }
    if (!m && body.claim_verified_preview) {
      return jsonRes({ ok: false, error: "请先完成域名所有权核验并等待入驻归档后再提交活动" }, 403);
    }
    const vRes = validateNoticeSubmission(m, body, staticNotices, {});
    if (!vRes.ok) {
      return jsonRes({ ok: false, action, domain: dom, error: `活动审核拒绝：${vRes.reason}` }, 400);
    }
    const noticeId = "mn_" + (await sha256Hex(`${dom}:${vRes.notice.title}:${Date.now()}`)).slice(0, 10);
    const savedNotice = { id: noticeId, ...vRes.notice };
    if (kv) {
      await kv.put(`notice_queue:${dom}:${noticeId}`, JSON.stringify(savedNotice), { expirationTtl: MAX_NOTICE_DAYS * 86400 });
    }
    const cli = `python tools/merchants.py publish-notice --domain ${dom} --kind ${savedNotice.kind} --title "${savedNotice.title}" --summary "${savedNotice.summary}" --cta-url "${savedNotice.cta_url}" --days ${savedNotice.days} --approve`;
    return jsonRes({
      ok: true,
      action,
      domain: dom,
      kv_queued: Boolean(kv),
      notice: savedNotice,
      cli_archive_cmd: cli,
    });
  }

  return jsonRes({ ok: false, error: `未知 action: ${action}` }, 400);
}

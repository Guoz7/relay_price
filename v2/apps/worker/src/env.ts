export interface Env {
  DB: D1Database;
  AUTH_KV?: KVNamespace;
  SHOTS_BUCKET?: R2Bucket;
  ASSETS: Fetcher;
  SITE_NAME: string;
  SITE_ORIGIN: string;
  USD_CNY_RATE: string;
  OFFICIAL_PLAN_CNY: string;
  INGEST_SECRET?: string;
  ADMIN_SECRET?: string;
  ADMIN_USERNAMES?: string;
  GATEWAY_ENCRYPTION_SECRET?: string;
  SHIELD_SECRET?: string;
  REVIEW_SALT?: string;
  RADAR_WEBHOOK_SECRET?: string;
  RADAR_RECEIPT_SECRET?: string;
  FREE_RADAR_WEBHOOK_URL?: string;
  CRON_SECRET?: string;
  TURNSTILE_SITEKEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
  PLAYGROUND_CHANNELS_JSON?: string;
  PLAYGROUND_DAILY_BUDGET_CNY?: string;
  AGENTIED_SANDBOX_KEY?: string;
  ODYS_SANDBOX_KEY?: string;
  /** Dedicated operator HTTPS bot webhook for unified intake summaries (station tickets & business inquiries). */
  INTAKE_WEBHOOK_URL?: string;
  /** Operator's own HTTPS bot webhook (Feishu / WeCom / DingTalk / generic) that receives new B2B leads instantly. */
  INQUIRY_WEBHOOK_URL?: string;
  /** Fallback operator webhook when `INQUIRY_WEBHOOK_URL` is not set. */
  ALERT_WEBHOOK_URL?: string;
  /** Optional Baidu Search Resource Platform site verification token (`<meta name="baidu-site-verification">`). */
  BAIDU_SITE_VERIFICATION?: string;
  /** Online payment gateway bindings (plug-and-play Epay / custom signed webhook). */
  PAY_PROVIDER?: string;
  PAY_EPAY_URL?: string;
  PAY_EPAY_PID?: string;
  PAY_EPAY_KEY?: string;
  PAY_EPAY_MODE?: string;
  PAY_CHANNELS?: string;
  PAY_MIN_CNY?: string;
  PAY_MAX_CNY?: string;
  PAY_PRESETS_CNY?: string;
  PAY_WEBHOOK_SECRET?: string;
  PAY_CARD_SHOP_URL?: string;
}

export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigA = new Uint8Array(await crypto.subtle.sign("HMAC", key, ab));
  const sigB = new Uint8Array(await crypto.subtle.sign("HMAC", key, bb));
  let diff = 0;
  for (let i = 0; i < sigA.length; i++) {
    diff |= (sigA[i] ?? 0) ^ (sigB[i] ?? 0);
  }
  return diff === 0;
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "");
  if (
    !h ||
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "0.0.0.0" ||
    h === "::" ||
    h === "::1"
  ) {
    return true;
  }

  // Block private, loopback, link-local, ULA, multicast, and IPv4-mapped/compatible IPv6 ranges
  if (h.includes(":")) {
    if (
      h.startsWith("::") ||
      /^0{0,4}:0{0,4}:0{0,4}:0{0,4}:0{0,4}:(?:0{0,4}|ffff):/i.test(h) ||
      /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]|ff[0-9a-f]{2}):/i.test(h) ||
      /^64:ff9b:/i.test(h)
    ) {
      return true;
    }
  }

  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  return false;
}

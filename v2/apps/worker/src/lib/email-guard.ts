import type { Env } from "../env.js";

export const DEFAULT_TURNSTILE_SITEKEY = "0x4AAAAAAGmBEai18GqJ6S7N";

const DEFAULT_PROD_TURNSTILE_HOSTNAMES = [
  "agentied.work",
  "www.agentied.work",
  "relay-price.pages.dev",
  "relay-price-v2.pages.dev",
];

// Comprehensive blocklist of disposable / temporary email domains (international + CN temp mail)
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  // Major global temp mail providers
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "10minutemail.co.uk",
  "10minmail.com",
  "1secmail.com",
  "1secmail.org",
  "1secmail.net",
  "20minutemail.com",
  "20minutemail.it",
  "33mail.com",
  "anonaddy.me",
  "binkmail.com",
  "burnermail.io",
  "crazymailing.com",
  "discard.email",
  "discardmail.com",
  "discardmail.de",
  "dispostable.com",
  "dropmail.me",
  "dumpmail.de",
  "emailfake.com",
  "emailondeck.com",
  "emkei.cz",
  "fakeinbox.com",
  "fakemail.net",
  "fakemailgenerator.com",
  "fastacura.com",
  "filzmail.com",
  "fmail.co",
  "generator.email",
  "getairmail.com",
  "getnada.com",
  "getonemail.com",
  "grr.la",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "harakirimail.com",
  "hatespam.org",
  "inboxes.com",
  "inboxalias.com",
  "inboxkitten.com",
  "incognitomail.org",
  "instant-mail.de",
  "internxt.com",
  "jetable.org",
  "kasmail.com",
  "klzlk.com",
  "koszmail.pl",
  "kurzepost.de",
  "luxusmail.org",
  "mail-temporaire.fr",
  "mail.gw",
  "mail.tm",
  "mailcatch.com",
  "maildrop.cc",
  "maildu.de",
  "mailexpire.com",
  "mailforspam.com",
  "mailfreeonline.com",
  "mailin8r.com",
  "mailinator.com",
  "mailinator.net",
  "mailinator.org",
  "mailinator2.com",
  "mailismagic.com",
  "mailmetrash.com",
  "mailmoat.com",
  "mailnesia.com",
  "mailnull.com",
  "mailpoof.com",
  "mailsac.com",
  "mailscrap.com",
  "mailshell.com",
  "mailsiphon.com",
  "mailslite.com",
  "mailtemp.info",
  "mailtemp.org",
  "mailtothis.com",
  "mailzilla.com",
  "meltmail.com",
  "mintemail.com",
  "minuteinbox.com",
  "moakt.cc",
  "moakt.co",
  "moakt.com",
  "moakt.ws",
  "mohmal.com",
  "mohmal.im",
  "mohmal.in",
  "mohmal.tech",
  "mt2015.com",
  "my10minutemail.com",
  "mytemp.email",
  "mytrashmail.com",
  "nada.email",
  "nada.ltd",
  "no-spam.ws",
  "nospamfor.us",
  "nowmymail.com",
  "objectmail.com",
  "obobbo.com",
  "oneoffemail.com",
  "oopi.org",
  "owlpic.com",
  "pokemail.net",
  "proxymail.eu",
  "putthisinyourspamdatabase.com",
  "quickinbox.com",
  "rcpt.at",
  "rejectmail.com",
  "rppkn.com",
  "rtrtr.com",
  "s0ny.net",
  "safe-mail.net",
  "safetymail.info",
  "sandelf.de",
  "sharklasers.com",
  "shieldedmail.com",
  "shiftmail.com",
  "shortmail.net",
  "sibmail.com",
  "skeefmail.com",
  "slaskpost.se",
  "slopsbox.com",
  "smashmail.de",
  "smellfear.com",
  "snakemail.com",
  "sneakemail.com",
  "sofimail.com",
  "sofort-mail.de",
  "sogetthis.com",
  "spam.la",
  "spam4.me",
  "spamavert.com",
  "spambob.com",
  "spambog.com",
  "spambog.de",
  "spambog.ru",
  "spambox.us",
  "spamcannon.com",
  "spamcero.com",
  "spamcorptastic.com",
  "spamcowboy.com",
  "spamday.com",
  "spamex.com",
  "spamfree24.org",
  "spamgourmet.com",
  "spamherelots.com",
  "spamhereplease.com",
  "spamhole.com",
  "spaml.com",
  "spammotel.com",
  "spamobox.com",
  "spamspot.com",
  "spamthis.co.uk",
  "superrito.com",
  "suremail.info",
  "teewars.org",
  "teleworm.us",
  "temp-mail.io",
  "temp-mail.org",
  "temp-mail.ru",
  "tempail.com",
  "tempalias.com",
  "tempe-mail.com",
  "tempemail.co.za",
  "tempemail.com",
  "tempemail.net",
  "tempinbox.co.uk",
  "tempinbox.com",
  "tempmail.co",
  "tempmail.com",
  "tempmail.de",
  "tempmail.dev",
  "tempmail.eu",
  "tempmail.io",
  "tempmail.net",
  "tempmail.org",
  "tempmail.plus",
  "tempmailaddress.com",
  "tempmailo.com",
  "tempr.email",
  "tempsky.com",
  "thankyou2010.com",
  "thisisnotmyrealemail.com",
  "throwam.com",
  "throwawayemailaddress.com",
  "throwawaymail.com",
  "tmail.ws",
  "tmailor.com",
  "tmpmail.net",
  "tmpmail.org",
  "trash-mail.at",
  "trash-mail.com",
  "trash-mail.de",
  "trash2009.com",
  "trashdevil.com",
  "trashemail.de",
  "trashmail.at",
  "trashmail.com",
  "trashmail.de",
  "trashmail.io",
  "trashmail.me",
  "trashmail.net",
  "trashmail.org",
  "trashmailer.com",
  "trashymail.com",
  "trbvm.com",
  "turual.com",
  "twinmail.de",
  "tyldd.com",
  "uggsrock.com",
  "upliftnow.com",
  "venompen.com",
  "veryrealemail.com",
  "viditag.com",
  "viewcastmedia.com",
  "webm4il.info",
  "wegwerfadresse.de",
  "wegwerfemail.com",
  "wegwerfemail.de",
  "wegwerfmail.de",
  "wegwerfmail.net",
  "wegwerfmail.org",
  "wh4f.org",
  "whyspam.me",
  "willselfdestruct.com",
  "winemaven.info",
  "wronghead.com",
  "wuzup.net",
  "xagloo.com",
  "xemaps.com",
  "xents.com",
  "xmaily.com",
  "xoxy.net",
  "yapped.net",
  "yep.it",
  "yogamaven.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "yourdomain.com",
  "ypmail.webarnak.fr.eu.org",
  "yuurok.com",
  "zehnminuten.de",
  "zehnminutenmail.de",
  "zippymail.info",
  "zoemail.org",
  // Popular Chinese & rotating temporary email domains
  "bccto.cc",
  "bccto.me",
  "chacuo.net",
  "24mail.chacuo.net",
  "linshiyouxiang.net",
  "linshi-email.com",
  "snapmail.cc",
  "mvrht.net",
  "mvrht.com",
  "wwjmp.com",
  "esiix.com",
  "xojxe.com",
  "yoggm.com",
  "vddaz.com",
  "qiott.com",
  "dcctb.com",
  "laafd.com",
  "txcct.com",
  "vjuum.com",
  "ezztt.com",
  "icznn.com",
  "emlpro.com",
  "emltmp.com",
  "emlhub.com",
  "mailto.plus",
  "fexpost.com",
  "fexbox.org",
  "fexbox.ru",
  "mailbox.in.ua",
  "rover.info",
  "inpwa.com",
  "intopwa.com",
  "tofeat.com",
  "chitthi.in",
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "invalid",
  "localhost",
]);

const DISPOSABLE_KEYWORD_RE =
  /(?:^|\.)(?:temp-?mail|10min(?:ute)?mail|guerrillamail|trash-?mail|throwaway|disposable|fake-?mail|burner-?mail|linshi-?email|linshiyouxiang|mohmal|yopmail|mailinator|maildrop|dropmail|1secmail|tmpmail)\./i;

const EMAIL_RE = /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;

export function isDisposableEmailDomain(domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/\.$/, "");
  if (!clean || !clean.includes(".")) return true;
  if (DISPOSABLE_EMAIL_DOMAINS.has(clean)) return true;
  if (DISPOSABLE_KEYWORD_RE.test(clean)) return true;

  // Subdomain suffix check (e.g. foo.yopmail.com, a.chacuo.net)
  const parts = clean.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const parent = parts.slice(i).join(".");
    if (DISPOSABLE_EMAIL_DOMAINS.has(parent)) return true;
  }
  return false;
}

/**
 * Validates that a registration account is a real, non-disposable email address and
 * returns a canonicalized key (folding +aliases & Gmail dots) to stop alias farming.
 */
export function validateRegistrationEmail(raw: string):
  | { ok: true; email: string; canonicalEmail: string; domain: string }
  | { ok: false; error: string; code: "invalid_email" | "disposable_email" } {
  const email = raw.trim().toLowerCase();
  if (email.length < 6 || email.length > 128 || email.includes("..")) {
    return {
      ok: false,
      code: "invalid_email",
      error: "请填写有效的常用邮箱地址（例如 name@gmail.com / qq.com / 163.com）",
    };
  }
  const m = EMAIL_RE.exec(email);
  if (!m?.[1]) {
    return {
      ok: false,
      code: "invalid_email",
      error: "注册需填写有效邮箱地址（不支持纯字母昵称注册）",
    };
  }
  const domain = m[1];
  const tld = domain.split(".").pop() || "";
  if (tld.length < 2 || /^\d+$/.test(tld)) {
    return {
      ok: false,
      code: "invalid_email",
      error: "邮箱域名格式无效，请使用常见邮箱",
    };
  }
  if (isDisposableEmailDomain(domain)) {
    return {
      ok: false,
      code: "disposable_email",
      error: "暂不支持一次性/临时邮箱注册，请使用 Gmail、Outlook、QQ、163 或企业邮箱",
    };
  }

  const atIdx = email.indexOf("@");
  let local = email.slice(0, atIdx);
  const plusIdx = local.indexOf("+");
  if (plusIdx > 0) {
    local = local.slice(0, plusIdx);
  }
  const normDomain = domain === "googlemail.com" ? "gmail.com" : domain;
  if (normDomain === "gmail.com") {
    local = local.replace(/\./g, "");
  }
  return {
    ok: true,
    email,
    canonicalEmail: `${local}@${normDomain}`,
    domain,
  };
}

export function getTurnstileSitekey(env: Env): string | null {
  const explicit = (env.TURNSTILE_SITEKEY || "").trim();
  if (explicit) return explicit;
  // When TURNSTILE_SECRET is configured in Pages secrets, expose the production public sitekey
  if ((env.TURNSTILE_SECRET || "").trim()) {
    return DEFAULT_TURNSTILE_SITEKEY;
  }
  return null;
}

export function getExpectedTurnstileHostnames(env: Env): Set<string> {
  const raw = (env.TURNSTILE_HOSTNAMES || "").trim();
  const list = raw
    ? raw
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
    : DEFAULT_PROD_TURNSTILE_HOSTNAMES;
  return new Set(list);
}

/**
 * Canonical Cloudflare Turnstile server-side siteverify check.
 * Enforced whenever `env.TURNSTILE_SECRET` is configured; fails closed on any network/mismatch error.
 */
export async function verifyTurnstileToken(
  env: Env,
  token: string | null | undefined,
  expectedAction: string,
  clientIp: string,
): Promise<{ ok: true; skipped?: boolean } | { ok: false; error: string; codes?: string[] }> {
  const secret = (env.TURNSTILE_SECRET || "").trim();
  if (!secret) {
    return { ok: true, skipped: true };
  }

  const expectedHostnames = getExpectedTurnstileHostnames(env);
  if (
    typeof token !== "string" ||
    token.trim().length === 0 ||
    token.length > 2048 ||
    expectedHostnames.size === 0
  ) {
    return { ok: false, error: "请先完成 Cloudflare 人机安全验证后再提交" };
  }

  let result: {
    success?: boolean;
    action?: string;
    hostname?: string;
    "error-codes"?: string[];
  };
  try {
    const form = new URLSearchParams({
      secret,
      response: token.trim(),
    });
    if (clientIp && clientIp !== "local") {
      form.set("remoteip", clientIp);
    }

    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: form,
    });
    if (!r.ok) {
      return { ok: false, error: "人机安全验证服务暂时不可用，请刷新重试" };
    }
    result = (await r.json()) as typeof result;
  } catch {
    return { ok: false, error: "人机安全验证超时，请重新勾选验证后再试" };
  }

  const returnedHost = String(result.hostname || "").trim().toLowerCase();
  const codes = Array.isArray(result["error-codes"]) ? result["error-codes"] : [];
  const hostAllowed =
    expectedHostnames.has(returnedHost) ||
    returnedHost.endsWith(".relay-price.pages.dev") ||
    returnedHost.endsWith(".relay-price-v2.pages.dev");

  if (!result.success || result.action !== expectedAction || !hostAllowed) {
    return {
      ok: false,
      error: codes.includes("timeout-or-duplicate")
        ? "人机验证已过期，请刷新验证组件后重试"
        : "人机安全验证未通过，请重新完成验证",
      codes,
    };
  }

  return { ok: true };
}

// Isolate fallback map for environments without AUTH_KV (e.g. unit tests)
const isolateRegCounts = new Map<string, number>();

export function resetRegisterRateLimitForTests(): void {
  isolateRegCounts.clear();
}

export async function checkIpRegisterQuota(
  env: Env,
  ipHash: string,
  maxPerDay = 2,
): Promise<{ allowed: boolean; used: number; limit: number; key: string }> {
  const dayUtc = new Date().toISOString().slice(0, 10);
  const key = `reg_ip:${ipHash}:${dayUtc}`;

  let used = 0;
  if (env.AUTH_KV) {
    try {
      const raw = await env.AUTH_KV.get(key);
      used = raw ? Math.max(0, Number.parseInt(raw, 10) || 0) : 0;
    } catch {
      used = isolateRegCounts.get(key) ?? 0;
    }
  } else {
    used = isolateRegCounts.get(key) ?? 0;
  }

  return {
    allowed: used < maxPerDay,
    used,
    limit: maxPerDay,
    key,
  };
}

export async function recordIpRegistration(env: Env, key: string, prevUsed: number): Promise<void> {
  const next = prevUsed + 1;
  isolateRegCounts.set(key, next);
  if (isolateRegCounts.size > 4000) {
    isolateRegCounts.clear();
    isolateRegCounts.set(key, next);
  }
  if (env.AUTH_KV) {
    try {
      await env.AUTH_KV.put(key, String(next), { expirationTtl: 90_000 });
    } catch {
      // ignore transient KV write errors
    }
  }
}

/**
 * RelayPrice 4窗站内伴侣 - Background Service Worker (MV3, v1.4.0)
 *
 * Security & Privacy Guarantees:
 * - Purely local in-memory message router & window coordinator for RelayPrice tabs.
 * - Tab-scoped dynamic session DNR rule (id 1001) strictly limited to verified RelayPrice tabIds:
 *   survives 301/302 cross-domain iframe redirects (e.g. vsllm.com -> vsllm.cc) with zero impact on other tabs.
 * - Managed native popup windows ("伴侣真窗") tracked solely in volatile session memory (cleared on browser close).
 * - ZERO outbound network requests (no fetch / XHR / WebSocket).
 * - ZERO persistent storage of emails, passwords, or API keys.
 * - Strict origin & domain verification on every autofill and key capture route.
 */

const ALLOWED_EXACT_HOSTS = new Set([
  "relay-price-v2.pages.dev",
  "agentied.work",
  "www.agentied.work",
  "localhost",
  "127.0.0.1",
]);

const SESSION_UNBLOCK_RULE_ID = 1001;
const MANAGED_POPUPS_STORAGE_KEY = "rp_managed_popup_tabs_v1";

// Active relay-station hostnames currently embedded in RelayPrice tab iframes:
// Map<relayTabId, Set<hostname>>. Strictly scoped so cookie SameSite repair ONLY
// touches hosts the user explicitly opened inside a RelayPrice workspace tab.
const activeIframeHostsByTab = new Map();
const recentlyUpgradedCookies = new Map();
// Volatile in-memory auth headers observed from same-origin /api/ requests sent by
// logged-in SPAs inside active RelayPrice iframes/popups (e.g. next-gen New-API JWT Bearer
// tokens stored only in React memory). Cleared on tab close, NEVER persisted to disk.
// Map<`${tabId}|${origin}`, { authorization: string, newApiUser: string, updatedAt: number }>
const volatileFrameAuth = new Map();

function isTrackedIframeHost(rawDomain) {
  const clean = String(rawDomain || "").trim().toLowerCase().replace(/^\./, "");
  if (!clean) return false;
  for (const hostSet of activeIframeHostsByTab.values()) {
    for (const h of hostSet) {
      if (clean === h || h.endsWith(`.${clean}`) || clean.endsWith(`.${h}`)) {
        return true;
      }
    }
  }
  return false;
}

function isProtectedThirdPartyHost(cleanDom) {
  return (
    cleanDom.endsWith("github.com") ||
    cleanDom.endsWith("google.com") ||
    cleanDom.endsWith("accounts.google.com") ||
    cleanDom.endsWith("cloudflare.com") ||
    cleanDom.endsWith("alipay.com") ||
    cleanDom.endsWith("qq.com") ||
    cleanDom.endsWith("wechat.com") ||
    cleanDom.endsWith("stripe.com")
  );
}

function parseSetCookieHeader(rawHeader) {
  if (typeof rawHeader !== "string" || !rawHeader.trim()) return null;
  const parts = rawHeader.split(";");
  const first = (parts.shift() || "").trim();
  const eqIdx = first.indexOf("=");
  if (eqIdx <= 0) return null;
  const name = first.slice(0, eqIdx).trim();
  const value = first.slice(eqIdx + 1).trim();
  if (!name) return null;

  const parsed = {
    name,
    value,
    path: "/",
    domain: "",
    httpOnly: false,
    secure: false,
    sameSite: "",
    maxAge: null,
    expires: null,
  };

  for (const attrRaw of parts) {
    const attr = attrRaw.trim();
    if (!attr) continue;
    const idx = attr.indexOf("=");
    const k = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
    const v = idx === -1 ? "" : attr.slice(idx + 1).trim();
    if (k === "path" && v) parsed.path = v;
    else if (k === "domain" && v) parsed.domain = v;
    else if (k === "httponly") parsed.httpOnly = true;
    else if (k === "secure") parsed.secure = true;
    else if (k === "samesite") parsed.sameSite = v.toLowerCase();
    else if (k === "max-age") {
      const n = Number(v);
      if (Number.isFinite(n)) parsed.maxAge = n;
    } else if (k === "expires" && v) {
      const ts = Date.parse(v);
      if (Number.isFinite(ts)) parsed.expires = Math.floor(ts / 1000);
    }
  }
  return parsed;
}

function toTopLevelSite(rawOrigin) {
  if (typeof rawOrigin !== "string" || !rawOrigin) return "";
  try {
    const u = new URL(rawOrigin);
    if (u.protocol !== "https:") return "";
    const root = getHostRootAndBrand(u.hostname).root || u.hostname.toLowerCase();
    return root ? `https://${root}` : "";
  } catch {
    return "";
  }
}

function setCookieWithPartitionBackup(details, topLevelSite) {
  try {
    chrome.cookies.set(details, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // ignore
  }
  if (topLevelSite && topLevelSite.startsWith("https://")) {
    try {
      chrome.cookies.set(
        {
          ...details,
          partitionKey: { topLevelSite },
        },
        () => {
          void chrome.runtime.lastError;
        },
      );
    } catch {
      // Older Chrome without CHIPS partitionKey support
    }
  }
}

function persistIframeSetCookie(reqUrl, rawHeader, topLevelSite) {
  if (!chrome.cookies || typeof chrome.cookies.set !== "function") return;
  const parsed = parseSetCookieHeader(rawHeader);
  if (!parsed) return;
  const alreadyIframeSafe = parsed.sameSite === "none" && parsed.secure;
  // Already SameSite=None; Secure and no CHIPS partition backup needed -> browser handles natively
  if (alreadyIframeSafe && !topLevelSite) return;

  let u;
  try {
    u = new URL(reqUrl);
  } catch {
    return;
  }
  if (u.protocol !== "https:") return;
  const host = u.hostname.toLowerCase();
  if (!host || isPrivateOrLocalHostname(host) || isProtectedThirdPartyHost(host)) return;

  // Handle cookie deletion (Max-Age <= 0 or expired)
  const nowSec = Math.floor(Date.now() / 1000);
  if ((parsed.maxAge !== null && parsed.maxAge <= 0) || (parsed.expires !== null && parsed.expires <= nowSec)) {
    const rmBase = { url: `https://${host}${parsed.path || "/"}`, name: parsed.name };
    try {
      chrome.cookies.remove(rmBase, () => {
        void chrome.runtime.lastError;
      });
      if (topLevelSite && topLevelSite.startsWith("https://")) {
        chrome.cookies.remove({ ...rmBase, partitionKey: { topLevelSite } }, () => {
          void chrome.runtime.lastError;
        });
      }
    } catch {
      // ignore
    }
    return;
  }

  const isHostPrefixed = parsed.name.startsWith("__Host-");
  const targetDom = !isHostPrefixed && parsed.domain ? parsed.domain.replace(/^\./, "").toLowerCase() : host;
  if (!targetDom || isProtectedThirdPartyHost(targetDom)) return;

  const details = {
    url: `https://${targetDom}${isHostPrefixed ? "/" : parsed.path || "/"}`,
    name: parsed.name,
    value: parsed.value,
    path: isHostPrefixed ? "/" : parsed.path || "/",
    secure: true,
    httpOnly: parsed.httpOnly,
    sameSite: "no_restriction",
  };
  if (!isHostPrefixed && parsed.domain) {
    details.domain = parsed.domain;
  }
  if (parsed.maxAge !== null && parsed.maxAge > 0) {
    details.expirationDate = nowSec + parsed.maxAge;
  } else if (parsed.expires !== null && parsed.expires > nowSec) {
    details.expirationDate = parsed.expires;
  }

  if (alreadyIframeSafe) {
    // Browser already accepted the unpartitioned cookie; only add the CHIPS partitioned mirror.
    if (topLevelSite && topLevelSite.startsWith("https://")) {
      try {
        chrome.cookies.set({ ...details, partitionKey: { topLevelSite } }, () => {
          void chrome.runtime.lastError;
        });
      } catch {
        // ignore
      }
    }
    return;
  }
  setCookieWithPartitionBackup(details, topLevelSite);
}

function upgradeCookieForIframe(cookie, topLevelSite) {
  if (!chrome.cookies || typeof chrome.cookies.set !== "function") return;
  if (!cookie || typeof cookie.name !== "string" || !cookie.domain) return;
  if (cookie.sameSite === "no_restriction" && cookie.secure === true && (!topLevelSite || cookie.partitionKey)) return;
  const cleanDom = String(cookie.domain).replace(/^\./, "").toLowerCase();
  if (!cleanDom || isPrivateOrLocalHostname(cleanDom)) return;
  if (!isTrackedIframeHost(cleanDom)) return;
  if (isProtectedThirdPartyHost(cleanDom)) return;

  const dedupKey = `${cookie.storeId || "0"}|${topLevelSite || ""}|${cookie.domain}|${cookie.path || "/"}|${cookie.name}|${cookie.value}`;
  const now = Date.now();
  const prevTs = recentlyUpgradedCookies.get(dedupKey);
  if (prevTs && now - prevTs < 3000) return;
  recentlyUpgradedCookies.set(dedupKey, now);
  if (recentlyUpgradedCookies.size > 300) {
    for (const [k, ts] of recentlyUpgradedCookies.entries()) {
      if (now - ts > 10000) recentlyUpgradedCookies.delete(k);
    }
  }

  const isHostPrefixed = cookie.name.startsWith("__Host-");
  const details = {
    url: `https://${cleanDom}${isHostPrefixed ? "/" : cookie.path || "/"}`,
    name: cookie.name,
    value: cookie.value,
    path: isHostPrefixed ? "/" : cookie.path || "/",
    secure: true,
    httpOnly: Boolean(cookie.httpOnly),
    sameSite: "no_restriction",
    storeId: cookie.storeId,
  };
  if (!isHostPrefixed && !cookie.hostOnly) {
    details.domain = cookie.domain;
  }
  if (typeof cookie.expirationDate === "number" && Number.isFinite(cookie.expirationDate)) {
    details.expirationDate = cookie.expirationDate;
  }
  setCookieWithPartitionBackup(details, topLevelSite);
}

function upgradeExistingHostCookies(hostname, topLevelSite) {
  if (!chrome.cookies || typeof chrome.cookies.getAll !== "function") return;
  const clean = sanitizeDomain(hostname);
  if (!clean || isPrivateOrLocalHostname(clean)) return;
  const targets = new Set([clean]);
  const root = getHostRootAndBrand(clean).root;
  if (root && root !== clean && !isPrivateOrLocalHostname(root)) {
    targets.add(root);
  }
  for (const dom of targets) {
    try {
      chrome.cookies.getAll({ domain: dom }, (cookies) => {
        if (chrome.runtime.lastError || !Array.isArray(cookies)) return;
        for (const c of cookies) {
          upgradeCookieForIframe(c, topLevelSite);
        }
      });
    } catch {
      // ignore
    }
  }
}

function trackIframeHost(tabId, rawUrl, topLevelSite) {
  if (!relayPriceTabIds.has(tabId)) return;
  if (typeof rawUrl !== "string" || !rawUrl.startsWith("https://")) return;
  if (isAllowedRelayPriceUrl(rawUrl)) return;
  const host = extractHostname(rawUrl);
  if (!host || isPrivateOrLocalHostname(host)) return;
  let set = activeIframeHostsByTab.get(tabId);
  if (!set) {
    set = new Set();
    activeIframeHostsByTab.set(tabId, set);
  }
  const isNew = !set.has(host);
  set.add(host);
  if (isNew) {
    upgradeExistingHostCookies(host, topLevelSite || relayTabTopSiteById.get(tabId) || "");
  }
}

const UNBLOCK_RESPONSE_HEADERS = [
  { header: "x-frame-options", operation: "remove" },
  { header: "frame-options", operation: "remove" },
  { header: "content-security-policy", operation: "remove" },
  { header: "content-security-policy-report-only", operation: "remove" },
  { header: "cross-origin-embedder-policy", operation: "remove" },
  { header: "cross-origin-opener-policy", operation: "remove" },
  { header: "cross-origin-resource-policy", operation: "remove" },
];

const MULTI_PART_TLDS = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "com.hk",
  "com.tw",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.au",
  "net.au",
  "co.kr",
  "com.sg",
  "com.br",
  "co.in",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "github.io",
]);

const GENERIC_BRAND_LABELS = new Set([
  "www",
  "api",
  "app",
  "web",
  "new",
  "cdn",
  "auth",
  "login",
  "signin",
  "signup",
  "console",
  "panel",
  "admin",
  "portal",
  "dashboard",
  "chat",
  "ai",
  "gpt",
  "llm",
  "cloud",
  "proxy",
  "relay",
  "gateway",
  "hub",
  "home",
  "index",
  "mail",
  "docs",
  "status",
]);

// Active RelayPrice tab IDs (mirrored into DNR session rule 1001)
const relayPriceTabIds = new Set();
const relayTabTopSiteById = new Map();
let initialDnrSynced = false;
let dnrSyncChain = Promise.resolve();

// Managed native popup tabs: Map<popupTabId, { relayTabId, windowId, domain, initialOrigin }>
const managedPopupTabs = new Map();
let managedPopupsLoaded = false;
let managedPopupsLoadPromise = null;

function isAllowedRelayPriceUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      return u.protocol === "http:" || u.protocol === "https:";
    }
    if (u.protocol !== "https:") return false;
    return ALLOWED_EXACT_HOSTS.has(host) || host.endsWith(".relay-price-v2.pages.dev");
  } catch {
    return false;
  }
}

function normalizeHttpOrigin(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

function extractHostname(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function sanitizeDomain(raw) {
  if (typeof raw !== "string" || !raw) return "";
  const trimmed = raw.trim().toLowerCase();
  if (/^[a-z0-9.-]{1,253}$/.test(trimmed) && !trimmed.startsWith(".") && !trimmed.endsWith(".")) {
    return trimmed;
  }
  return "";
}

function isPrivateOrLocalHostname(rawHost) {
  if (typeof rawHost !== "string" || !rawHost) return true;
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }

  // IPv4 check
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  // IPv6 check (block loopback, unspecified, link-local, ULA, IPv4-mapped)
  if (host.includes(":")) {
    if (
      host === "::" ||
      host === "::1" ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.includes("::ffff:")
    ) {
      return true;
    }
    return false;
  }

  // Reject single-label intranet hostnames without a dot
  if (!host.includes(".")) return true;
  return false;
}

function validateExternalHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (isPrivateOrLocalHostname(u.hostname)) return null;
    return {
      href: u.href,
      origin: u.origin,
      hostname: u.hostname.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function getHostRootAndBrand(hostname) {
  const clean = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  if (!clean) return { root: "", brand: "" };
  const parts = clean.split(".").filter(Boolean);
  if (parts.length < 2) return { root: clean, brand: "" };
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return {
      root: parts.slice(-3).join("."),
      brand: parts[parts.length - 3],
    };
  }
  return {
    root: parts.slice(-2).join("."),
    brand: parts[parts.length - 2],
  };
}

/**
 * Checks whether two hostnames belong to the same site or a cross-TLD redirect mirror
 * (e.g. vsllm.com -> vsllm.cc or api.vsllm.com -> console.vsllm.com),
 * while strictly rejecting unrelated third-party hosts (e.g. challenges.cloudflare.com, github.com).
 */
function isRelatedSiteHost(hostA, hostB) {
  if (!hostA || !hostB) return false;
  const a = hostA.toLowerCase();
  const b = hostB.toLowerCase();
  if (a === b) return true;
  const ra = getHostRootAndBrand(a);
  const rb = getHostRootAndBrand(b);
  if (ra.root && ra.root === rb.root) return true;
  if (
    ra.brand &&
    ra.brand === rb.brand &&
    ra.brand.length >= 3 &&
    !GENERIC_BRAND_LABELS.has(ra.brand)
  ) {
    return true;
  }
  return false;
}

function sanitizeWindowBounds(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  if (typeof raw.width === "number" && Number.isFinite(raw.width)) {
    out.width = Math.max(360, Math.min(3840, Math.round(raw.width)));
  }
  if (typeof raw.height === "number" && Number.isFinite(raw.height)) {
    out.height = Math.max(300, Math.min(2160, Math.round(raw.height)));
  }
  if (typeof raw.left === "number" && Number.isFinite(raw.left)) {
    out.left = Math.max(-7680, Math.min(7680, Math.round(raw.left)));
  }
  if (typeof raw.top === "number" && Number.isFinite(raw.top)) {
    out.top = Math.max(-4320, Math.min(4320, Math.round(raw.top)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// A. Tab-Scoped Dynamic Session DNR Rule (Solves cross-domain redirect block)
// ---------------------------------------------------------------------------

function queryAllTabsSafe() {
  return new Promise((resolve) => {
    if (!chrome.tabs || typeof chrome.tabs.query !== "function") {
      resolve([]);
      return;
    }
    try {
      chrome.tabs.query({}, (tabs) => {
        if (chrome.runtime.lastError || !Array.isArray(tabs)) {
          resolve([]);
          return;
        }
        resolve(tabs);
      });
    } catch {
      resolve([]);
    }
  });
}

function updateSessionRulesSafe(options) {
  return new Promise((resolve) => {
    if (
      !chrome.declarativeNetRequest ||
      typeof chrome.declarativeNetRequest.updateSessionRules !== "function"
    ) {
      resolve(false);
      return;
    }
    try {
      chrome.declarativeNetRequest.updateSessionRules(options, () => {
        resolve(!chrome.runtime.lastError);
      });
    } catch {
      resolve(false);
    }
  });
}

function syncSessionDnrRule(guaranteedTabId) {
  const run = async () => {
    const tabs = await queryAllTabsSafe();
    const nextIds = new Set();
    const nextTopSites = new Map();
    for (const tab of tabs) {
      if (tab && Number.isInteger(tab.id) && tab.id >= 0 && isAllowedRelayPriceUrl(tab.url)) {
        nextIds.add(tab.id);
        const topSite = toTopLevelSite(tab.url);
        if (topSite) nextTopSites.set(tab.id, topSite);
      }
    }
    if (Number.isInteger(guaranteedTabId) && guaranteedTabId >= 0) {
      nextIds.add(guaranteedTabId);
    }

    relayPriceTabIds.clear();
    relayTabTopSiteById.clear();
    for (const id of nextIds) relayPriceTabIds.add(id);
    for (const [id, site] of nextTopSites.entries()) relayTabTopSiteById.set(id, site);
    initialDnrSynced = true;

    const activeIds = Array.from(nextIds);
    const addRules =
      activeIds.length > 0
        ? [
            {
              id: SESSION_UNBLOCK_RULE_ID,
              priority: 2,
              action: {
                type: "modifyHeaders",
                responseHeaders: UNBLOCK_RESPONSE_HEADERS,
              },
              condition: {
                tabIds: activeIds,
                resourceTypes: ["sub_frame"],
              },
            },
          ]
        : [];

    return updateSessionRulesSafe({
      removeRuleIds: [SESSION_UNBLOCK_RULE_ID],
      addRules,
    });
  };

  dnrSyncChain = dnrSyncChain.then(run, run);
  return dnrSyncChain;
}

// ---------------------------------------------------------------------------
// B. Managed Native Popup Window State (Volatile chrome.storage.session cache)
// ---------------------------------------------------------------------------

async function ensureManagedPopupsLoaded() {
  if (managedPopupsLoaded) return;
  if (managedPopupsLoadPromise) return managedPopupsLoadPromise;
  managedPopupsLoadPromise = (async () => {
    try {
      if (chrome.storage && chrome.storage.session) {
        const data = await chrome.storage.session.get(MANAGED_POPUPS_STORAGE_KEY);
        const rows =
          data && Array.isArray(data[MANAGED_POPUPS_STORAGE_KEY])
            ? data[MANAGED_POPUPS_STORAGE_KEY]
            : [];
        for (const row of rows) {
          if (
            row &&
            Number.isInteger(row.tabId) &&
            Number.isInteger(row.relayTabId) &&
            Number.isInteger(row.windowId) &&
            typeof row.domain === "string"
          ) {
            managedPopupTabs.set(row.tabId, {
              relayTabId: row.relayTabId,
              windowId: row.windowId,
              domain: row.domain,
              initialOrigin: typeof row.initialOrigin === "string" ? row.initialOrigin : "",
            });
          }
        }
      }
    } catch {
      // Ignore storage errors (fallback to in-memory Map)
    } finally {
      managedPopupsLoaded = true;
    }
  })();
  return managedPopupsLoadPromise;
}

function persistManagedPopups() {
  try {
    if (chrome.storage && chrome.storage.session) {
      const rows = [];
      for (const [tabId, entry] of managedPopupTabs.entries()) {
        rows.push({ tabId, ...entry });
      }
      chrome.storage.session.set({ [MANAGED_POPUPS_STORAGE_KEY]: rows }).catch(() => {});
    }
  } catch {
    // Ignore storage errors
  }
}

async function cleanupManagedPopupsForTab(closedTabId) {
  await ensureManagedPopupsLoaded();
  let changed = false;
  if (managedPopupTabs.delete(closedTabId)) {
    changed = true;
  }
  for (const [popupTabId, entry] of managedPopupTabs.entries()) {
    if (entry.relayTabId === closedTabId) {
      managedPopupTabs.delete(popupTabId);
      changed = true;
    }
  }
  if (changed) persistManagedPopups();
}

async function cleanupManagedPopupsForWindow(closedWindowId) {
  await ensureManagedPopupsLoaded();
  let changed = false;
  for (const [popupTabId, entry] of managedPopupTabs.entries()) {
    if (entry.windowId === closedWindowId) {
      managedPopupTabs.delete(popupTabId);
      changed = true;
    }
  }
  if (changed) persistManagedPopups();
}

function getTabSafe(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          resolve(null);
          return;
        }
        resolve(tab);
      });
    } catch {
      resolve(null);
    }
  });
}

function getWindowSafe(windowId) {
  return new Promise((resolve) => {
    try {
      chrome.windows.get(windowId, (win) => {
        if (chrome.runtime.lastError || !win) {
          resolve(null);
          return;
        }
        resolve(win);
      });
    } catch {
      resolve(null);
    }
  });
}

function updateWindowSafe(windowId, updateInfo) {
  return new Promise((resolve) => {
    try {
      chrome.windows.update(windowId, updateInfo, (win) => {
        if (chrome.runtime.lastError || !win) {
          resolve(null);
          return;
        }
        resolve(win);
      });
    } catch {
      resolve(null);
    }
  });
}

function updateTabSafe(tabId, updateInfo) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.update(tabId, updateInfo, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          resolve(null);
          return;
        }
        resolve(tab);
      });
    } catch {
      resolve(null);
    }
  });
}

function createPopupWindowSafe(createData) {
  return new Promise((resolve) => {
    try {
      chrome.windows.create(createData, (win) => {
        if (chrome.runtime.lastError || !win) {
          resolve(null);
          return;
        }
        resolve(win);
      });
    } catch {
      resolve(null);
    }
  });
}

async function openOrReuseManagedWindow(relayTabId, opts) {
  await ensureManagedPopupsLoaded();

  const validated = validateExternalHttpUrl(opts.url);
  if (!validated) {
    return { ok: false, reason: "invalid_url" };
  }

  const domain = sanitizeDomain(opts.domain) || sanitizeDomain(validated.hostname);
  const bounds = sanitizeWindowBounds(opts);
  const forceNavigate = Boolean(opts.forceNavigate);

  // Reuse existing managed popup window for the same (relayTabId, domain) if still alive
  for (const [existingTabId, entry] of Array.from(managedPopupTabs.entries())) {
    if (entry.relayTabId !== relayTabId) continue;
    if (domain && entry.domain !== domain) continue;

    const [win, tab] = await Promise.all([
      getWindowSafe(entry.windowId),
      getTabSafe(existingTabId),
    ]);

    if (!win || !tab) {
      managedPopupTabs.delete(existingTabId);
      persistManagedPopups();
      continue;
    }

    if (win.state && win.state !== "normal") {
      await updateWindowSafe(entry.windowId, { state: "normal" });
    }
    const updatePayload = { focused: true };
    if (bounds.left !== undefined) updatePayload.left = bounds.left;
    if (bounds.top !== undefined) updatePayload.top = bounds.top;
    if (bounds.width !== undefined) updatePayload.width = bounds.width;
    if (bounds.height !== undefined) updatePayload.height = bounds.height;

    const updatedWin = await updateWindowSafe(entry.windowId, updatePayload);
    if (!updatedWin) {
      await updateWindowSafe(entry.windowId, { focused: true });
    }

    if (forceNavigate) {
      await updateTabSafe(existingTabId, { url: validated.href, active: true });
    } else {
      await updateTabSafe(existingTabId, { active: true });
    }

    return {
      ok: true,
      windowId: entry.windowId,
      tabId: existingTabId,
      domain,
      reused: true,
    };
  }

  // Create a fresh Chrome-managed native popup window
  const primarySpec = {
    url: validated.href,
    type: "popup",
    focused: true,
    ...bounds,
  };
  let win = await createPopupWindowSafe(primarySpec);
  if (!win) {
    // Retry without screen left/top in case OS monitor geometry rejected coordinates
    win = await createPopupWindowSafe({
      url: validated.href,
      type: "popup",
      focused: true,
      width: bounds.width || 1040,
      height: bounds.height || 760,
    });
  }

  if (!win || typeof win.id !== "number") {
    return { ok: false, reason: "window_create_failed" };
  }

  const firstTab = Array.isArray(win.tabs) && win.tabs[0] ? win.tabs[0] : null;
  const createdTabId = firstTab && typeof firstTab.id === "number" ? firstTab.id : null;

  if (createdTabId !== null) {
    managedPopupTabs.set(createdTabId, {
      relayTabId,
      windowId: win.id,
      domain,
      initialOrigin: validated.origin,
    });
    persistManagedPopups();
  }

  return {
    ok: true,
    windowId: win.id,
    tabId: createdTabId,
    domain,
    reused: false,
  };
}

async function tileManagedWindows(relayTabId, items) {
  const list = Array.isArray(items) ? items.slice(0, 4) : [];
  const results = [];
  let openedCount = 0;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const res = await openOrReuseManagedWindow(relayTabId, item);
    results.push(res);
    if (res.ok) openedCount += 1;
  }

  return {
    ok: openedCount > 0,
    openedCount,
    windows: results,
    reason: openedCount > 0 ? "tiled" : "window_create_failed",
  };
}

// ---------------------------------------------------------------------------
// C. Cross-Frame & Cross-Window Local Autofill Routing
// ---------------------------------------------------------------------------

function sendMessageToFrame(tabId, frameId, payload, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const options = typeof frameId === "number" ? { frameId } : undefined;
    const cb = (res) => {
      if (chrome.runtime.lastError) {
        done(null);
        return;
      }
      done(res || null);
    };
    try {
      if (options) {
        chrome.tabs.sendMessage(tabId, payload, options, cb);
      } else {
        chrome.tabs.sendMessage(tabId, payload, cb);
      }
    } catch {
      done(null);
    }
  });
}

function getAllFramesSafe(tabId) {
  return new Promise((resolve) => {
    if (!chrome.webNavigation || typeof chrome.webNavigation.getAllFrames !== "function") {
      resolve(null);
      return;
    }
    try {
      chrome.webNavigation.getAllFrames({ tabId }, (frames) => {
        if (chrome.runtime.lastError || !Array.isArray(frames)) {
          resolve(null);
          return;
        }
        resolve(frames);
      });
    } catch {
      resolve(null);
    }
  });
}

async function routeAutofillRequest(relayTabId, msg) {
  await ensureManagedPopupsLoaded();

  const targetOrigin = normalizeHttpOrigin(msg.targetOrigin);
  if (!targetOrigin) {
    return { ok: false, filledCount: 0, fields: [], reason: "invalid_target_origin" };
  }

  const targetHost = extractHostname(targetOrigin);
  const reqDomain = sanitizeDomain(msg.domain) || sanitizeDomain(targetHost);

  const baseCreds = {
    type: "RELAYPRICE_DO_AUTOFILL",
    email: typeof msg.email === "string" ? msg.email : "",
    username: typeof msg.username === "string" ? msg.username : "",
    password: typeof msg.password === "string" ? msg.password : "",
  };

  let iframeFilled = 0;
  let popupFilled = 0;
  let matchedFramesCount = 0;
  let matchedPopupsCount = 0;
  let filledPopupWindowId = null;
  const fieldSet = new Set();

  // 1. Try matching child frames inside relayTabId (exact origin OR related redirect root/brand)
  const frames = await getAllFramesSafe(relayTabId);
  if (frames) {
    const exactFrames = [];
    const relatedFrames = [];

    for (const f of frames) {
      if (!f || f.frameId === 0 || typeof f.url !== "string") continue;
      if (isAllowedRelayPriceUrl(f.url)) continue;
      const frameOrigin = normalizeHttpOrigin(f.url);
      if (!frameOrigin) continue;

      if (frameOrigin === targetOrigin) {
        exactFrames.push({ frameId: f.frameId, origin: frameOrigin });
      } else {
        const frameHost = extractHostname(frameOrigin);
        if (isRelatedSiteHost(frameHost, targetHost) || (reqDomain && isRelatedSiteHost(frameHost, reqDomain))) {
          relatedFrames.push({ frameId: f.frameId, origin: frameOrigin });
        }
      }
    }

    const candidateFrames = exactFrames.length > 0 ? exactFrames : relatedFrames;
    matchedFramesCount = candidateFrames.length;

    if (candidateFrames.length > 0) {
      const results = await Promise.all(
        candidateFrames.map((f) =>
          sendMessageToFrame(relayTabId, f.frameId, {
            ...baseCreds,
            targetOrigin: f.origin,
          })
        )
      );
      for (const res of results) {
        if (res && typeof res.filledCount === "number" && res.filledCount > 0) {
          iframeFilled += res.filledCount;
          if (Array.isArray(res.fields)) {
            for (const field of res.fields) fieldSet.add(String(field));
          }
        }
      }
    }
  } else {
    // Fallback only when webNavigation.getAllFrames is unavailable
    const fallbackRes = await sendMessageToFrame(relayTabId, undefined, {
      ...baseCreds,
      targetOrigin,
    });
    if (fallbackRes && typeof fallbackRes.filledCount === "number" && fallbackRes.filledCount > 0) {
      matchedFramesCount = 1;
      iframeFilled += fallbackRes.filledCount;
      if (Array.isArray(fallbackRes.fields)) {
        for (const field of fallbackRes.fields) fieldSet.add(String(field));
      }
    }
  }

  // 2. Also try any managed popup tab belonging to relayTabId whose current origin matches
  //    targetOrigin OR whose recorded domain matches reqDomain (even after vsllm.com -> vsllm.cc redirect!)
  const candidatePopups = [];
  for (const [popupTabId, entry] of Array.from(managedPopupTabs.entries())) {
    if (entry.relayTabId !== relayTabId) continue;
    const popupTab = await getTabSafe(popupTabId);
    if (!popupTab) {
      managedPopupTabs.delete(popupTabId);
      persistManagedPopups();
      continue;
    }
    const popupUrl = typeof popupTab.url === "string" ? popupTab.url : "";
    if (!popupUrl || isAllowedRelayPriceUrl(popupUrl)) continue;
    const popupOrigin = normalizeHttpOrigin(popupUrl);
    if (!popupOrigin) continue;

    const popupHost = extractHostname(popupOrigin);
    const domainMatches = Boolean(reqDomain && entry.domain === reqDomain);
    const originMatches = popupOrigin === targetOrigin;
    const hostMatches =
      isRelatedSiteHost(popupHost, targetHost) || (reqDomain && isRelatedSiteHost(popupHost, reqDomain));

    if (originMatches || domainMatches || hostMatches) {
      candidatePopups.push({
        tabId: popupTabId,
        windowId: entry.windowId,
        origin: popupOrigin,
      });
    }
  }

  matchedPopupsCount = candidatePopups.length;
  if (candidatePopups.length > 0) {
    const popupResults = await Promise.all(
      candidatePopups.map(async (p) => {
        const res = await sendMessageToFrame(p.tabId, 0, {
          ...baseCreds,
          targetOrigin: p.origin,
        });
        return { popup: p, res };
      })
    );

    for (const { popup, res } of popupResults) {
      if (res && typeof res.filledCount === "number" && res.filledCount > 0) {
        popupFilled += res.filledCount;
        if (filledPopupWindowId === null) filledPopupWindowId = popup.windowId;
        if (Array.isArray(res.fields)) {
          for (const field of res.fields) fieldSet.add(String(field));
        }
      }
    }
  }

  // Gently bring the filled managed popup window forward when user autofilled into a popup
  if (popupFilled > 0 && iframeFilled === 0 && filledPopupWindowId !== null) {
    void updateWindowSafe(filledPopupWindowId, { focused: true });
  }

  const totalFilled = iframeFilled + popupFilled;
  const totalMatched = matchedFramesCount + matchedPopupsCount;

  if (totalMatched === 0) {
    return { ok: false, matchedFrames: 0, matchedPopups: 0, filledCount: 0, fields: [], reason: "no_matching_frame" };
  }

  return {
    ok: totalFilled > 0,
    matchedFrames: matchedFramesCount,
    matchedPopups: matchedPopupsCount,
    filledCount: totalFilled,
    fields: Array.from(fieldSet),
    reason: totalFilled > 0 ? "filled" : "no_inputs_found",
  };
}

async function collectInspectableCandidates(relayTabId, targetOrigin, reqDomain) {
  await ensureManagedPopupsLoaded();

  const targetHost = extractHostname(targetOrigin);
  const candidates = [];

  // 1. Prefer managed popup window belonging to relayTabId (where native logged-in cookies live!)
  for (const [popupTabId, entry] of Array.from(managedPopupTabs.entries())) {
    if (entry.relayTabId !== relayTabId) continue;
    const popupTab = await getTabSafe(popupTabId);
    if (!popupTab) {
      managedPopupTabs.delete(popupTabId);
      persistManagedPopups();
      continue;
    }
    const popupUrl = typeof popupTab.url === "string" ? popupTab.url : "";
    if (!popupUrl || isAllowedRelayPriceUrl(popupUrl)) continue;
    const popupOrigin = normalizeHttpOrigin(popupUrl);
    if (!popupOrigin) continue;

    const popupHost = extractHostname(popupOrigin);
    if (
      popupOrigin === targetOrigin ||
      (reqDomain && entry.domain === reqDomain) ||
      isRelatedSiteHost(popupHost, targetHost) ||
      (reqDomain && isRelatedSiteHost(popupHost, reqDomain))
    ) {
      candidates.push({ tabId: popupTabId, frameId: 0, origin: popupOrigin });
    }
  }

  // 2. Also include matching subframes inside relayTabId
  const frames = await getAllFramesSafe(relayTabId);
  if (frames) {
    for (const f of frames) {
      if (!f || f.frameId === 0 || typeof f.url !== "string") continue;
      if (isAllowedRelayPriceUrl(f.url)) continue;
      const frameOrigin = normalizeHttpOrigin(f.url);
      if (!frameOrigin) continue;
      const frameHost = extractHostname(frameOrigin);
      if (
        frameOrigin === targetOrigin ||
        isRelatedSiteHost(frameHost, targetHost) ||
        (reqDomain && isRelatedSiteHost(frameHost, reqDomain))
      ) {
        candidates.push({ tabId: relayTabId, frameId: f.frameId, origin: frameOrigin });
      }
    }
  }

  return candidates;
}

async function routeSessionInspectRequest(relayTabId, msg) {
  const targetOrigin = normalizeHttpOrigin(msg.targetOrigin);
  if (!targetOrigin) {
    return { ok: false, loggedIn: false, reason: "invalid_target_origin" };
  }

  const targetHost = extractHostname(targetOrigin);
  const reqDomain = sanitizeDomain(msg.domain) || sanitizeDomain(targetHost);
  const candidates = await collectInspectableCandidates(relayTabId, targetOrigin, reqDomain);

  if (candidates.length === 0) {
    return { ok: false, loggedIn: false, reason: "no_matching_frame" };
  }

  let bestFallback = null;
  for (const cand of candidates) {
    const res = await sendMessageToFrame(cand.tabId, cand.frameId, {
      type: "RELAYPRICE_DO_SESSION_INSPECT",
      targetOrigin: cand.origin,
    });
    if (res && res.ok) {
      if (res.loggedIn) return res;
      if (!bestFallback) bestFallback = res;
    }
  }
  return bestFallback || { ok: false, loggedIn: false, reason: "no_api_or_dom_clues" };
}

async function routeFreeProbeRequest(relayTabId, msg) {
  const targetOrigin = normalizeHttpOrigin(msg.targetOrigin);
  if (!targetOrigin) {
    return { ok: false, loggedIn: false, reason: "invalid_target_origin" };
  }

  const targetHost = extractHostname(targetOrigin);
  const reqDomain = sanitizeDomain(msg.domain) || sanitizeDomain(targetHost);
  const preferredModel =
    typeof msg.preferredModel === "string" ? msg.preferredModel.trim().slice(0, 120) : "";
  const candidates = await collectInspectableCandidates(relayTabId, targetOrigin, reqDomain);

  if (candidates.length === 0) {
    return { ok: false, loggedIn: false, domain: reqDomain, reason: "no_matching_frame" };
  }

  let bestFallback = null;
  for (const cand of candidates) {
    const res = await sendMessageToFrame(cand.tabId, cand.frameId, {
      type: "RELAYPRICE_DO_FREE_PROBE",
      targetOrigin: cand.origin,
      ...(preferredModel ? { preferredModel } : {}),
    });
    if (res && typeof res === "object") {
      if (res.ok || res.loggedIn) {
        return res;
      }
      if (!bestFallback) bestFallback = res;
    }
  }

  return bestFallback || { ok: false, loggedIn: false, domain: reqDomain, reason: "not_logged_in" };
}

async function routeSyncAccountRequest(relayTabId, msg) {
  const targetOrigin = normalizeHttpOrigin(msg.targetOrigin);
  if (!targetOrigin) {
    return { ok: false, loggedIn: false, reason: "invalid_target_origin" };
  }

  const targetHost = extractHostname(targetOrigin);
  const reqDomain = sanitizeDomain(msg.domain) || sanitizeDomain(targetHost);
  if (targetHost) trackIframeHost(relayTabId, targetOrigin);
  const candidates = await collectInspectableCandidates(relayTabId, targetOrigin, reqDomain);

  if (candidates.length === 0) {
    return { ok: false, loggedIn: false, domain: reqDomain, reason: "no_matching_frame" };
  }

  let bestFallback = null;
  for (const cand of candidates) {
    const authEntry = volatileFrameAuth.get(`${cand.tabId}|${cand.origin}`) || null;
    const res = await sendMessageToFrame(cand.tabId, cand.frameId, {
      type: "RELAYPRICE_DO_SYNC_ACCOUNT",
      targetOrigin: cand.origin,
      revealMasked: Boolean(msg.revealMasked),
      ...(authEntry && authEntry.authorization ? { authHeader: authEntry.authorization } : {}),
      ...(authEntry && authEntry.newApiUser ? { newApiUser: authEntry.newApiUser } : {}),
    });
    if (res && typeof res === "object") {
      if (res.ok && res.loggedIn) return res;
      if (!bestFallback) bestFallback = res;
    }
  }
  return bestFallback || { ok: false, loggedIn: false, domain: reqDomain, reason: "not_logged_in" };
}

async function routeCreateTokenRequest(relayTabId, msg) {
  const targetOrigin = normalizeHttpOrigin(msg.targetOrigin);
  if (!targetOrigin) {
    return { ok: false, loggedIn: false, reason: "invalid_target_origin" };
  }

  const targetHost = extractHostname(targetOrigin);
  const reqDomain = sanitizeDomain(msg.domain) || sanitizeDomain(targetHost);
  if (targetHost) trackIframeHost(relayTabId, targetOrigin);
  const candidates = await collectInspectableCandidates(relayTabId, targetOrigin, reqDomain);

  if (candidates.length === 0) {
    return { ok: false, loggedIn: false, domain: reqDomain, reason: "no_matching_frame" };
  }

  const name = typeof msg.name === "string" ? msg.name.trim().slice(0, 48) : "";
  const group = typeof msg.group === "string" ? msg.group.trim().slice(0, 64) : "";
  const unlimitedQuota = msg.unlimitedQuota !== false;
  const remainQuota = typeof msg.remainQuota === "number" && Number.isFinite(msg.remainQuota) ? Math.max(0, Math.round(msg.remainQuota)) : 0;

  let bestFallback = null;
  for (const cand of candidates) {
    const authEntry = volatileFrameAuth.get(`${cand.tabId}|${cand.origin}`) || null;
    const res = await sendMessageToFrame(cand.tabId, cand.frameId, {
      type: "RELAYPRICE_DO_CREATE_TOKEN",
      targetOrigin: cand.origin,
      name,
      group,
      unlimitedQuota,
      remainQuota,
      ...(authEntry && authEntry.authorization ? { authHeader: authEntry.authorization } : {}),
      ...(authEntry && authEntry.newApiUser ? { newApiUser: authEntry.newApiUser } : {}),
    });
    if (res && typeof res === "object") {
      if (res.ok) return res;
      if (res.loggedIn) bestFallback = res;
      else if (!bestFallback) bestFallback = res;
    }
  }
  return bestFallback || { ok: false, loggedIn: false, domain: reqDomain, reason: "create_failed" };
}

// ---------------------------------------------------------------------------
// D. Lifecycle Listeners & Message Router
// ---------------------------------------------------------------------------

void syncSessionDnrRule();
void ensureManagedPopupsLoaded();

if (chrome.webNavigation && chrome.webNavigation.onCommitted) {
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (!details || details.frameId === 0) return;
    trackIframeHost(details.tabId, details.url);
  });
}

if (chrome.cookies && chrome.cookies.onChanged) {
  chrome.cookies.onChanged.addListener((changeInfo) => {
    if (!changeInfo || changeInfo.removed || !changeInfo.cookie) return;
    upgradeCookieForIframe(changeInfo.cookie);
  });
}

// Crucial MV3 fix: Chrome drops third-party iframe Set-Cookie (SameSite=Lax/default) at the
// network layer BEFORE chrome.cookies.onChanged ever fires. Also, MV3 service workers sleep
// after 30s idle and clear in-memory `relayPriceTabIds`; handle cold-wake tabs by checking
// `details.initiator` or verifying the tab asynchronously so login cookies are NEVER dropped.
function handleSubframeSetCookieHeaders(details) {
  if (!details || details.frameId === 0) return;
  if (typeof details.url !== "string" || !details.url.startsWith("https://")) return;
  if (isAllowedRelayPriceUrl(details.url)) return;
  if (!Array.isArray(details.responseHeaders)) return;

  const setCookieValues = [];
  for (const h of details.responseHeaders) {
    if (h && typeof h.name === "string" && h.name.toLowerCase() === "set-cookie" && typeof h.value === "string") {
      setCookieValues.push(h.value);
    }
  }
  if (setCookieValues.length === 0) return;

  const knownRelayTab = relayPriceTabIds.has(details.tabId);
  const initiatorRaw =
    (typeof details.initiator === "string" && isAllowedRelayPriceUrl(details.initiator) && details.initiator) ||
    (typeof details.documentUrl === "string" && isAllowedRelayPriceUrl(details.documentUrl) && details.documentUrl) ||
    "";

  if (knownRelayTab || initiatorRaw) {
    const topSite = relayTabTopSiteById.get(details.tabId) || toTopLevelSite(initiatorRaw);
    if (!knownRelayTab && Number.isInteger(details.tabId) && details.tabId >= 0) {
      relayPriceTabIds.add(details.tabId);
      if (topSite) relayTabTopSiteById.set(details.tabId, topSite);
      void syncSessionDnrRule(details.tabId);
    }
    trackIframeHost(details.tabId, details.url, topSite);
    for (const raw of setCookieValues) {
      persistIframeSetCookie(details.url, raw, topSite);
    }
    return;
  }

  // Cold service-worker wake: relayPriceTabIds hasn't repopulated yet -> verify tab asynchronously
  if (!initialDnrSynced && Number.isInteger(details.tabId) && details.tabId >= 0) {
    void getTabSafe(details.tabId).then((tab) => {
      if (!tab || !isAllowedRelayPriceUrl(tab.url)) return;
      const topSite = toTopLevelSite(tab.url);
      relayPriceTabIds.add(details.tabId);
      if (topSite) relayTabTopSiteById.set(details.tabId, topSite);
      void syncSessionDnrRule(details.tabId);
      trackIframeHost(details.tabId, details.url, topSite);
      for (const raw of setCookieValues) {
        persistIframeSetCookie(details.url, raw, topSite);
      }
    });
  }
}

if (chrome.webRequest && chrome.webRequest.onHeadersReceived) {
  try {
    chrome.webRequest.onHeadersReceived.addListener(
      handleSubframeSetCookieHeaders,
      { urls: ["https://*/*"] },
      ["responseHeaders", "extraHeaders"],
    );
  } catch {
    // Fallback without extraHeaders if browser version rejects it
    try {
      chrome.webRequest.onHeadersReceived.addListener(
        handleSubframeSetCookieHeaders,
        { urls: ["https://*/*"] },
        ["responseHeaders"],
      );
    } catch {
      // ignore
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void syncSessionDnrRule();
});

chrome.runtime.onStartup.addListener(() => {
  void syncSessionDnrRule();
});

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const nextUrl =
      (changeInfo && typeof changeInfo.url === "string" && changeInfo.url) ||
      (tab && typeof tab.url === "string" ? tab.url : "");
    if (!nextUrl) return;

    const isAllowed = isAllowedRelayPriceUrl(nextUrl);
    if (isAllowed && !relayPriceTabIds.has(tabId)) {
      void syncSessionDnrRule(tabId);
    } else if (!isAllowed && changeInfo && typeof changeInfo.url === "string" && relayPriceTabIds.has(tabId)) {
      void syncSessionDnrRule();
    }
  });
}

// Observe volatile Authorization / New-Api-User headers sent by logged-in SPAs inside
// active RelayPrice iframes or managed popups (strictly in memory, never written to storage).
function recordFrameAuthHeaders(details) {
  if (!details || typeof details.url !== "string" || !details.url.startsWith("https://")) return;
  const isTrackedRelaySubframe = details.frameId > 0 && (relayPriceTabIds.size === 0 || relayPriceTabIds.has(details.tabId));
  const isManagedPopup = details.frameId === 0 && managedPopupTabs.has(details.tabId);
  if (!isTrackedRelaySubframe && !isManagedPopup) return;
  if (isAllowedRelayPriceUrl(details.url)) return;
  if (!details.url.includes("/api/")) return;
  if (!Array.isArray(details.requestHeaders)) return;

  let authorization = "";
  let newApiUser = "";
  for (const h of details.requestHeaders) {
    if (!h || typeof h.name !== "string" || typeof h.value !== "string") continue;
    const lower = h.name.toLowerCase();
    if (lower === "authorization" && /^Bearer\s+\S+/i.test(h.value.trim())) {
      authorization = h.value.trim();
    } else if (lower === "new-api-user" && h.value.trim()) {
      newApiUser = h.value.trim();
    }
  }
  if (!authorization && !newApiUser) return;
  const origin = normalizeHttpOrigin(details.url);
  if (!origin) return;
  const key = `${details.tabId}|${origin}`;
  const prev = volatileFrameAuth.get(key) || { authorization: "", newApiUser: "", updatedAt: 0 };
  volatileFrameAuth.set(key, {
    authorization: authorization || prev.authorization,
    newApiUser: newApiUser || prev.newApiUser,
    updatedAt: Date.now(),
  });
}

if (chrome.webRequest && chrome.webRequest.onSendHeaders) {
  for (const optList of [["requestHeaders", "extraHeaders"], ["requestHeaders"]]) {
    try {
      chrome.webRequest.onSendHeaders.addListener(
        recordFrameAuthHeaders,
        { urls: ["https://*/*"] },
        optList,
      );
      break;
    } catch {
      // try fallback without extraHeaders
    }
  }
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    activeIframeHostsByTab.delete(tabId);
    for (const key of Array.from(volatileFrameAuth.keys())) {
      if (key.startsWith(`${tabId}|`)) volatileFrameAuth.delete(key);
    }
    if (!initialDnrSynced || relayPriceTabIds.has(tabId)) {
      void syncSessionDnrRule();
    }
    void cleanupManagedPopupsForTab(tabId);
  });
}

if (chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    void cleanupManagedPopupsForWindow(windowId);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  // 0. Register verified RelayPrice tab immediately for tabIds-scoped DNR session rule
  if (msg.type === "RELAYPRICE_COMPANION_REGISTER_TAB") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, reason: "unauthorized_sender" });
      return false;
    }

    syncSessionDnrRule(tabId)
      .then((ok) => sendResponse({ ok: Boolean(ok), tabId }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // 1. Subframe & Managed Popup context verification
  if (msg.type === "RELAYPRICE_CHECK_CONTEXT") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const tabUrl = sender.tab && typeof sender.tab.url === "string" ? sender.tab.url : "";

    if (sender.frameId !== 0 && isAllowedRelayPriceUrl(tabUrl)) {
      sendResponse({ inRelayPrice: true, mode: "iframe" });
      return false;
    }

    if (tabId !== null && sender.frameId === 0) {
      ensureManagedPopupsLoaded()
        .then(() => {
          const managed = managedPopupTabs.get(tabId);
          if (managed) {
            sendResponse({ inRelayPrice: true, mode: "popup", domain: managed.domain });
          } else {
            sendResponse({ inRelayPrice: false });
          }
        })
        .catch(() => sendResponse({ inRelayPrice: false }));
      return true;
    }

    sendResponse({ inRelayPrice: false });
    return false;
  }

  // 2. Open or focus a Chrome-managed native popup window ("伴侣真窗")
  if (msg.type === "RELAYPRICE_OPEN_MANAGED_WINDOW") {
    const relayTabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (relayTabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, reason: "unauthorized_sender" });
      return false;
    }

    openOrReuseManagedWindow(relayTabId, msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, reason: "window_error" }));
    return true;
  }

  // 3. Tile up to 4 managed native popup windows in a non-overlapping screen grid
  if (msg.type === "RELAYPRICE_TILE_MANAGED_WINDOWS") {
    const relayTabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (relayTabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, openedCount: 0, reason: "unauthorized_sender" });
      return false;
    }

    tileManagedWindows(relayTabId, msg.items)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, openedCount: 0, reason: "tile_error" }));
    return true;
  }

  // 4. Local autofill request initiated by user click in RelayPrice top page
  if (msg.type === "RELAYPRICE_AUTOFILL_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, filledCount: 0, fields: [], reason: "unauthorized_sender" });
      return false;
    }

    routeAutofillRequest(tabId, msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, filledCount: 0, fields: [], reason: "routing_error" }));
    return true;
  }

  // 4b. Zero-recharge free-account first-hand session inspect initiated by user click in RelayPrice
  if (msg.type === "RELAYPRICE_SESSION_INSPECT_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, loggedIn: false, reason: "unauthorized_sender" });
      return false;
    }

    routeSessionInspectRequest(tabId, msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, loggedIn: false, reason: "routing_error" }));
    return true;
  }

  // 4c. Zero-cost free-model live probe initiated strictly by user click in RelayPrice
  if (msg.type === "RELAYPRICE_FREE_PROBE_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, loggedIn: false, reason: "unauthorized_sender" });
      return false;
    }

    routeFreeProbeRequest(tabId, msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, loggedIn: false, reason: "routing_error" }));
    return true;
  }

  // 4d. User-triggered in-site account / groups / tokens sync
  if (msg.type === "RELAYPRICE_SYNC_ACCOUNT_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, loggedIn: false, reason: "unauthorized_sender" });
      return false;
    }

    routeSyncAccountRequest(tabId, msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, loggedIn: false, reason: "routing_error" }));
    return true;
  }

async function handleInjectCookiesRequest(relayTabId, msg, senderUrl = "") {
  if (!chrome.cookies || typeof chrome.cookies.set !== "function") {
    return { ok: false, injectedCount: 0, reason: "cookies_api_unavailable" };
  }
  const targetDomain = sanitizeDomain(msg.domain);
  if (!targetDomain || isPrivateOrLocalHostname(targetDomain) || isProtectedThirdPartyHost(targetDomain)) {
    return { ok: false, injectedCount: 0, reason: "disallowed_domain" };
  }
  trackIframeHost(relayTabId, `https://${targetDomain}/`);
  let topLevelSite = "";
  try {
    if (senderUrl) {
      const parsedSender = new URL(senderUrl);
      if (parsedSender.protocol === "https:") topLevelSite = parsedSender.origin;
    }
  } catch {
    topLevelSite = "";
  }
  const list = Array.isArray(msg.cookies) ? msg.cookies.slice(0, 40) : [];
  let injectedCount = 0;
  let skippedCount = 0;

  for (const raw of list) {
    if (!raw || typeof raw !== "object") {
      skippedCount += 1;
      continue;
    }
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const value = typeof raw.value === "string" ? raw.value : "";
    if (!name || !value) {
      skippedCount += 1;
      continue;
    }
    const rawDom = typeof raw.domain === "string" ? raw.domain.trim().toLowerCase() : "";
    const cleanDom = rawDom.replace(/^\./, "") || targetDomain;
    if (
      isPrivateOrLocalHostname(cleanDom) ||
      isProtectedThirdPartyHost(cleanDom) ||
      !(cleanDom === targetDomain || targetDomain.endsWith(`.${cleanDom}`) || cleanDom.endsWith(`.${targetDomain}`))
    ) {
      skippedCount += 1;
      continue;
    }
    const path = typeof raw.path === "string" && raw.path.startsWith("/") ? raw.path : "/";
    const details = {
      url: `https://${cleanDom}${path}`,
      name,
      value,
      path,
      secure: true,
      httpOnly: Boolean(raw.httpOnly),
      sameSite: "no_restriction",
    };
    if (rawDom.startsWith(".")) {
      details.domain = rawDom;
    }
    const exp = typeof raw.expirationDate === "number" ? raw.expirationDate : typeof raw.expires === "number" ? raw.expires : null;
    if (exp !== null && Number.isFinite(exp) && exp > Math.floor(Date.now() / 1000)) {
      details.expirationDate = exp;
    }
    const okUnpart = await new Promise((resolve) => {
      try {
        chrome.cookies.set(details, (setCookie) => {
          resolve(Boolean(!chrome.runtime.lastError && setCookie));
        });
      } catch {
        resolve(false);
      }
    });
    // Also set CHIPS-partitioned copy for the RelayPrice top-level origin so Chrome 3P cookie partitioning
    // still sends session / new_api_refresh cookies inside cross-site RelayPrice iframes.
    let okPart = false;
    if (topLevelSite) {
      okPart = await new Promise((resolve) => {
        try {
          chrome.cookies.set(
            { ...details, partitionKey: { topLevelSite } },
            (setCookie) => {
              resolve(Boolean(!chrome.runtime.lastError && setCookie));
            },
          );
        } catch {
          resolve(false);
        }
      });
    }
    if (okUnpart || okPart) injectedCount += 1;
    else skippedCount += 1;
  }

  return { ok: injectedCount > 0, injectedCount, skippedCount, domain: targetDomain };
}

async function handleExportCookiesRequest(msg) {
  if (!chrome.cookies || typeof chrome.cookies.getAll !== "function") {
    return { ok: false, cookies: [], reason: "cookies_api_unavailable" };
  }
  const targetDomain = sanitizeDomain(msg.domain);
  if (!targetDomain || isPrivateOrLocalHostname(targetDomain) || isProtectedThirdPartyHost(targetDomain)) {
    return { ok: false, cookies: [], reason: "disallowed_domain" };
  }
  const cookies = await new Promise((resolve) => {
    try {
      chrome.cookies.getAll({ domain: targetDomain }, (list) => {
        if (chrome.runtime.lastError || !Array.isArray(list)) {
          resolve([]);
          return;
        }
        resolve(
          list.slice(0, 30).map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.hostOnly ? c.domain.replace(/^\./, "") : c.domain,
            path: c.path || "/",
            secure: Boolean(c.secure),
            httpOnly: Boolean(c.httpOnly),
            ...(typeof c.expirationDate === "number" ? { expirationDate: c.expirationDate } : {}),
          })),
        );
      });
    } catch {
      resolve([]);
    }
  });
  return { ok: cookies.length > 0, cookies, domain: targetDomain };
}

  // 4e. User-triggered create token inside active logged-in relay station session
  if (msg.type === "RELAYPRICE_CREATE_TOKEN_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, loggedIn: false, reason: "unauthorized_sender" });
      return false;
    }

    routeCreateTokenRequest(tabId, msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, loggedIn: false, reason: "routing_error" }));
    return true;
  }

  // 4f. Inject decrypted E2EE cookies for a specific relay station into Chrome cookie jar (SameSite=None; Secure)
  if (msg.type === "RELAYPRICE_INJECT_COOKIES_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, injectedCount: 0, reason: "unauthorized_sender" });
      return false;
    }

    handleInjectCookiesRequest(tabId, msg, senderUrl)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, injectedCount: 0, reason: "inject_error" }));
    return true;
  }

  // 4g. Export active session cookies for a specific relay station so RelayPrice can E2EE-sync back to cloud
  if (msg.type === "RELAYPRICE_EXPORT_COOKIES_REQUEST") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (tabId === null || sender.frameId !== 0 || !isAllowedRelayPriceUrl(senderUrl)) {
      sendResponse({ ok: false, cookies: [], reason: "unauthorized_sender" });
      return false;
    }

    handleExportCookiesRequest(msg)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, cookies: [], reason: "export_error" }));
    return true;
  }

  // 5. Passive user-confirmed API key capture from a RelayPrice subframe OR managed popup window
  if (msg.type === "RELAYPRICE_KEY_CAPTURED") {
    const senderTabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const senderTabUrl = sender.tab && typeof sender.tab.url === "string" ? sender.tab.url : "";

    const apiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
    if (apiKey.length < 16 || apiKey.length > 256 || /\s/.test(apiKey)) {
      sendResponse({ ok: false, reason: "invalid_key" });
      return false;
    }

    (async () => {
      await ensureManagedPopupsLoaded();

      let targetRelayTabId = null;
      let managedEntry = null;

      if (senderTabId !== null && sender.frameId !== 0 && isAllowedRelayPriceUrl(senderTabUrl)) {
        targetRelayTabId = senderTabId;
      } else if (senderTabId !== null && managedPopupTabs.has(senderTabId)) {
        managedEntry = managedPopupTabs.get(senderTabId);
        targetRelayTabId = managedEntry.relayTabId;
      } else {
        sendResponse({ ok: false, reason: "unauthorized_frame" });
        return;
      }

      // Prefer Chrome-authenticated sender.url hostname to prevent domain spoofing.
      let domain = "";
      if (typeof sender.url === "string" && sender.url) {
        try {
          domain = sanitizeDomain(new URL(sender.url).hostname);
        } catch {
          domain = "";
        }
      }
      if (!domain) {
        domain = sanitizeDomain(msg.domain);
      }
      if (!domain && managedEntry && managedEntry.domain) {
        domain = sanitizeDomain(managedEntry.domain);
      }
      if (!domain) {
        sendResponse({ ok: false, reason: "invalid_domain" });
        return;
      }

      const forwardPayload = {
        type: "RELAYPRICE_KEY_CAPTURED",
        domain,
        apiKey,
        ...(managedEntry && managedEntry.domain ? { sourceDomain: managedEntry.domain } : {}),
      };

      const res = await sendMessageToFrame(targetRelayTabId, 0, forwardPayload);
      sendResponse({ ok: Boolean(res && res.ok) });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});

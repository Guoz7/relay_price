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
    for (const tab of tabs) {
      if (tab && Number.isInteger(tab.id) && tab.id >= 0 && isAllowedRelayPriceUrl(tab.url)) {
        nextIds.add(tab.id);
      }
    }
    if (Number.isInteger(guaranteedTabId) && guaranteedTabId >= 0) {
      nextIds.add(guaranteedTabId);
    }

    relayPriceTabIds.clear();
    for (const id of nextIds) relayPriceTabIds.add(id);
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

function sendMessageToFrame(tabId, frameId, payload) {
  return new Promise((resolve) => {
    const options = typeof frameId === "number" ? { frameId } : undefined;
    const cb = (res) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(res || null);
    };
    try {
      if (options) {
        chrome.tabs.sendMessage(tabId, payload, options, cb);
      } else {
        chrome.tabs.sendMessage(tabId, payload, cb);
      }
    } catch {
      resolve(null);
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

// ---------------------------------------------------------------------------
// D. Lifecycle Listeners & Message Router
// ---------------------------------------------------------------------------

void syncSessionDnrRule();
void ensureManagedPopupsLoaded();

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

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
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

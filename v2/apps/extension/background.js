/**
 * RelayPrice 4窗站内伴侣 - Background Service Worker (MV3)
 *
 * Security & Privacy Guarantees:
 * - Purely local in-memory message router between RelayPrice top frame and its subframes.
 * - ZERO outbound network requests (no fetch / XHR / WebSocket).
 * - ZERO persistent storage of emails, passwords, or API keys.
 * - Strict origin verification on both sender and target subframe.
 */

const ALLOWED_EXACT_HOSTS = new Set([
  "relay-price-v2.pages.dev",
  "agentied.work",
  "www.agentied.work",
  "localhost",
  "127.0.0.1",
]);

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

function sanitizeDomain(raw) {
  if (typeof raw !== "string" || !raw) return "";
  const trimmed = raw.trim().toLowerCase();
  if (/^[a-z0-9.-]{1,253}$/.test(trimmed) && !trimmed.startsWith(".") && !trimmed.endsWith(".")) {
    return trimmed;
  }
  return "";
}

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

async function routeAutofillRequest(tabId, msg) {
  const targetOrigin = normalizeHttpOrigin(msg.targetOrigin);
  if (!targetOrigin) {
    return { ok: false, filledCount: 0, fields: [], reason: "invalid_target_origin" };
  }

  const payload = {
    type: "RELAYPRICE_DO_AUTOFILL",
    targetOrigin,
    email: typeof msg.email === "string" ? msg.email : "",
    username: typeof msg.username === "string" ? msg.username : "",
    password: typeof msg.password === "string" ? msg.password : "",
  };

  const frames = await getAllFramesSafe(tabId);
  if (frames) {
    // Only dispatch credentials to child frames whose Chrome-verified URL matches targetOrigin.
    const matchingFrames = frames.filter(
      (f) => f && f.frameId !== 0 && normalizeHttpOrigin(f.url) === targetOrigin
    );

    if (matchingFrames.length === 0) {
      return { ok: false, filledCount: 0, fields: [], reason: "no_matching_frame" };
    }

    const results = await Promise.all(
      matchingFrames.map((f) => sendMessageToFrame(tabId, f.frameId, payload))
    );

    let totalFilled = 0;
    const fieldSet = new Set();
    for (const res of results) {
      if (res && typeof res.filledCount === "number" && res.filledCount > 0) {
        totalFilled += res.filledCount;
        if (Array.isArray(res.fields)) {
          for (const f of res.fields) fieldSet.add(String(f));
        }
      }
    }

    return {
      ok: totalFilled > 0,
      matchedFrames: matchingFrames.length,
      filledCount: totalFilled,
      fields: Array.from(fieldSet),
      reason: totalFilled > 0 ? "filled" : "no_inputs_found",
    };
  }

  // Fallback only when webNavigation.getAllFrames is unavailable;
  // autofill-frame.js still strictly verifies window.location.origin === targetOrigin.
  const fallbackRes = await sendMessageToFrame(tabId, undefined, payload);
  const filledCount =
    fallbackRes && typeof fallbackRes.filledCount === "number" ? fallbackRes.filledCount : 0;
  return {
    ok: filledCount > 0,
    matchedFrames: fallbackRes ? 1 : 0,
    filledCount,
    fields: fallbackRes && Array.isArray(fallbackRes.fields) ? fallbackRes.fields : [],
    reason: filledCount > 0 ? "filled" : "no_inputs_found",
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  // 1. Subframe context verification fallback
  if (msg.type === "RELAYPRICE_CHECK_CONTEXT") {
    const tabUrl = sender.tab && typeof sender.tab.url === "string" ? sender.tab.url : "";
    const inRelayPrice = sender.frameId !== 0 && isAllowedRelayPriceUrl(tabUrl);
    sendResponse({ inRelayPrice });
    return false;
  }

  // 2. Local autofill request initiated by user click in RelayPrice top page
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

  // 3. Passive user-confirmed API key capture from a subframe back to RelayPrice top page
  if (msg.type === "RELAYPRICE_KEY_CAPTURED") {
    const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null;
    const tabUrl = sender.tab && typeof sender.tab.url === "string" ? sender.tab.url : "";
    if (tabId === null || sender.frameId === 0 || !isAllowedRelayPriceUrl(tabUrl)) {
      sendResponse({ ok: false, reason: "unauthorized_frame" });
      return false;
    }

    const apiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
    if (apiKey.length < 16 || apiKey.length > 256 || /\s/.test(apiKey)) {
      sendResponse({ ok: false, reason: "invalid_key" });
      return false;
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
    if (!domain) {
      sendResponse({ ok: false, reason: "invalid_domain" });
      return false;
    }

    sendMessageToFrame(tabId, 0, {
      type: "RELAYPRICE_KEY_CAPTURED",
      domain,
      apiKey,
    })
      .then((res) => sendResponse({ ok: Boolean(res && res.ok) }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});

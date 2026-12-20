/**
 * RelayPrice 4窗站内伴侣 - RelayPrice Page Bridge Content Script (v1.4.0)
 *
 * Runs strictly in the top-level RelayPrice page (all_frames: false).
 * Bridges window.postMessage <-> chrome.runtime messaging with strict source/origin validation.
 */
(() => {
  if (window !== window.top) return;
  if (window.__RELAYPRICE_COMPANION_BRIDGE_LOADED__) return;
  window.__RELAYPRICE_COMPANION_BRIDGE_LOADED__ = true;

  const VERSION = "1.6.4";
  const CAPABILITIES = [
    "iframe_unblock",
    "redirect_unblock",
    "iframe_cookie_keepalive",
    "managed_popup",
    "local_autofill",
    "key_capture",
    "session_inspect",
    "free_model_probe",
    "account_group_token_sync",
    "create_token",
    "e2ee_cookie_inject",
    "e2ee_cookie_export",
  ];

  function postToPage(payload) {
    try {
      window.postMessage(payload, window.location.origin);
    } catch {
      // Ignore cross-origin edge cases
    }
  }

  function registerCurrentTab() {
    try {
      chrome.runtime.sendMessage({ type: "RELAYPRICE_COMPANION_REGISTER_TAB" }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context invalidated after reload
    }
  }

  function announceReady() {
    postToPage({
      type: "RELAYPRICE_COMPANION_READY",
      version: VERSION,
      capabilities: CAPABILITIES,
    });
  }

  function normalizeTargetOrigin(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return u.origin;
    } catch {
      return null;
    }
  }

  function normalizeHttpUrl(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return u.href;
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

  function pickFiniteNumber(val) {
    return typeof val === "number" && Number.isFinite(val) ? Math.round(val) : undefined;
  }

  // Immediately register this RelayPrice tab so background.js activates the tabIds DNR session rule
  // before any sub_frame navigation or cross-domain redirect (e.g. vsllm.com -> vsllm.cc) fires.
  registerCurrentTab();

  // Announce readiness immediately, and once again when DOM finishes parsing
  // so React mounts receive the ready event with zero race conditions.
  announceReady();
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", announceReady, { once: true });
  }

  // Listen to explicit user-triggered messages from the RelayPrice web app
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "RELAYPRICE_COMPANION_PING") {
      registerCurrentTab();
      announceReady();
      return;
    }

    if (msg.type === "RELAYPRICE_AUTOFILL_REQUEST") {
      const targetOrigin = normalizeTargetOrigin(msg.targetOrigin);
      if (!targetOrigin) return;
      const domain = sanitizeDomain(msg.domain);

      const request = {
        type: "RELAYPRICE_AUTOFILL_REQUEST",
        targetOrigin,
        domain,
        email: typeof msg.email === "string" ? msg.email : "",
        username: typeof msg.username === "string" ? msg.username : "",
        password: typeof msg.password === "string" ? msg.password : "",
      };

      try {
        chrome.runtime.sendMessage(request, (res) => {
          if (chrome.runtime.lastError) {
            postToPage({
              type: "RELAYPRICE_AUTOFILL_RESULT",
              targetOrigin,
              domain,
              ok: false,
              filledCount: 0,
              fields: [],
              reason: "extension_disconnected",
            });
            return;
          }
          postToPage({
            type: "RELAYPRICE_AUTOFILL_RESULT",
            targetOrigin,
            domain,
            ok: Boolean(res && res.ok),
            filledCount: res && typeof res.filledCount === "number" ? res.filledCount : 0,
            fields: res && Array.isArray(res.fields) ? res.fields : [],
            reason: res && typeof res.reason === "string" ? res.reason : "unknown",
          });
        });
      } catch {
        // Extension context invalidated after reload — notify page so UI tells user to press F5!
        postToPage({
          type: "RELAYPRICE_AUTOFILL_RESULT",
          targetOrigin,
          domain,
          ok: false,
          filledCount: 0,
          fields: [],
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_SESSION_INSPECT_REQUEST") {
      const targetOrigin = normalizeTargetOrigin(msg.targetOrigin);
      if (!targetOrigin) return;
      const domain = sanitizeDomain(msg.domain);
      try {
        chrome.runtime.sendMessage(
          { type: "RELAYPRICE_SESSION_INSPECT_REQUEST", targetOrigin, domain },
          (res) => {
            if (chrome.runtime.lastError) {
              postToPage({
                type: "RELAYPRICE_SESSION_INSPECT_RESULT",
                targetOrigin,
                domain,
                ok: false,
                loggedIn: false,
                reason: "extension_disconnected",
              });
              return;
            }
            postToPage({
              type: "RELAYPRICE_SESSION_INSPECT_RESULT",
              targetOrigin,
              domain,
              ...(res && typeof res === "object" ? res : { ok: false, loggedIn: false, reason: "unknown" }),
            });
          }
        );
      } catch {
        postToPage({
          type: "RELAYPRICE_SESSION_INSPECT_RESULT",
          targetOrigin,
          domain,
          ok: false,
          loggedIn: false,
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_FREE_PROBE_REQUEST") {
      const targetOrigin = normalizeTargetOrigin(msg.targetOrigin);
      if (!targetOrigin) return;
      const domain = sanitizeDomain(msg.domain);
      const preferredModel =
        typeof msg.preferredModel === "string" ? msg.preferredModel.trim().slice(0, 120) : "";

      try {
        chrome.runtime.sendMessage(
          {
            type: "RELAYPRICE_FREE_PROBE_REQUEST",
            targetOrigin,
            domain,
            ...(preferredModel ? { preferredModel } : {}),
          },
          (res) => {
            if (chrome.runtime.lastError) {
              postToPage({
                type: "RELAYPRICE_FREE_PROBE_RESULT",
                targetOrigin,
                domain,
                ok: false,
                loggedIn: false,
                reason: "extension_disconnected",
              });
              return;
            }
            const safeRes = res && typeof res === "object" ? res : {};
            postToPage({
              type: "RELAYPRICE_FREE_PROBE_RESULT",
              targetOrigin,
              domain: sanitizeDomain(safeRes.domain) || domain,
              ok: Boolean(safeRes.ok),
              loggedIn: Boolean(safeRes.loggedIn),
              ...(typeof safeRes.modelUsed === "string" ? { modelUsed: safeRes.modelUsed.slice(0, 120) } : {}),
              ...(typeof safeRes.httpStatus === "number" && Number.isFinite(safeRes.httpStatus)
                ? { httpStatus: Math.round(safeRes.httpStatus) }
                : {}),
              ...(typeof safeRes.ttftMs === "number" && Number.isFinite(safeRes.ttftMs)
                ? { ttftMs: Math.round(safeRes.ttftMs) }
                : {}),
              ...(typeof safeRes.elapsedMs === "number" && Number.isFinite(safeRes.elapsedMs)
                ? { elapsedMs: Math.round(safeRes.elapsedMs) }
                : {}),
              ...(typeof safeRes.hasResponseId === "boolean" ? { hasResponseId: safeRes.hasResponseId } : {}),
              ...(Array.isArray(safeRes.freeModels)
                ? {
                    freeModels: safeRes.freeModels
                      .filter((m) => typeof m === "string" && m.trim())
                      .slice(0, 5),
                  }
                : {}),
              ...(safeRes.stationFingerprint && typeof safeRes.stationFingerprint === "object"
                ? { stationFingerprint: safeRes.stationFingerprint }
                : {}),
              ...(typeof safeRes.errorPreview === "string" ? { errorPreview: safeRes.errorPreview.slice(0, 80) } : {}),
              reason: typeof safeRes.reason === "string" ? safeRes.reason : "unknown",
            });
          }
        );
      } catch {
        postToPage({
          type: "RELAYPRICE_FREE_PROBE_RESULT",
          targetOrigin,
          domain,
          ok: false,
          loggedIn: false,
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_SYNC_ACCOUNT_REQUEST") {
      const targetOrigin = normalizeTargetOrigin(msg.targetOrigin);
      if (!targetOrigin) return;
      const domain = sanitizeDomain(msg.domain);
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      try {
        chrome.runtime.sendMessage(
          {
            type: "RELAYPRICE_SYNC_ACCOUNT_REQUEST",
            targetOrigin,
            domain,
            revealMasked: Boolean(msg.revealMasked),
          },
          (res) => {
            if (chrome.runtime.lastError) {
              postToPage({
                type: "RELAYPRICE_SYNC_ACCOUNT_RESULT",
                requestId,
                targetOrigin,
                domain,
                ok: false,
                loggedIn: false,
                reason: "extension_disconnected",
              });
              return;
            }
            postToPage({
              type: "RELAYPRICE_SYNC_ACCOUNT_RESULT",
              requestId,
              targetOrigin,
              domain,
              ...(res && typeof res === "object" ? res : { ok: false, loggedIn: false, reason: "unknown" }),
            });
          }
        );
      } catch {
        postToPage({
          type: "RELAYPRICE_SYNC_ACCOUNT_RESULT",
          requestId,
          targetOrigin,
          domain,
          ok: false,
          loggedIn: false,
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_CREATE_TOKEN_REQUEST") {
      const targetOrigin = normalizeTargetOrigin(msg.targetOrigin);
      if (!targetOrigin) return;
      const domain = sanitizeDomain(msg.domain);
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      try {
        chrome.runtime.sendMessage(
          {
            type: "RELAYPRICE_CREATE_TOKEN_REQUEST",
            targetOrigin,
            domain,
            name: typeof msg.name === "string" ? msg.name.slice(0, 48) : "",
            group: typeof msg.group === "string" ? msg.group.slice(0, 64) : "",
            unlimitedQuota: msg.unlimitedQuota !== false,
            remainQuota: pickFiniteNumber(msg.remainQuota) ?? 0,
          },
          (res) => {
            if (chrome.runtime.lastError) {
              postToPage({
                type: "RELAYPRICE_CREATE_TOKEN_RESULT",
                requestId,
                targetOrigin,
                domain,
                ok: false,
                loggedIn: false,
                reason: "extension_disconnected",
              });
              return;
            }
            postToPage({
              type: "RELAYPRICE_CREATE_TOKEN_RESULT",
              requestId,
              targetOrigin,
              domain,
              ...(res && typeof res === "object" ? res : { ok: false, loggedIn: false, reason: "unknown" }),
            });
          }
        );
      } catch {
        postToPage({
          type: "RELAYPRICE_CREATE_TOKEN_RESULT",
          requestId,
          targetOrigin,
          domain,
          ok: false,
          loggedIn: false,
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_INJECT_COOKIES_REQUEST") {
      const domain = sanitizeDomain(msg.domain);
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      const cookies = Array.isArray(msg.cookies) ? msg.cookies.slice(0, 40) : [];
      if (!domain || cookies.length === 0) {
        postToPage({
          type: "RELAYPRICE_INJECT_COOKIES_RESULT",
          requestId,
          domain,
          ok: false,
          injectedCount: 0,
          reason: "invalid_params",
        });
        return;
      }
      try {
        chrome.runtime.sendMessage(
          { type: "RELAYPRICE_INJECT_COOKIES_REQUEST", domain, cookies },
          (res) => {
            if (chrome.runtime.lastError) {
              postToPage({
                type: "RELAYPRICE_INJECT_COOKIES_RESULT",
                requestId,
                domain,
                ok: false,
                injectedCount: 0,
                reason: "extension_disconnected",
              });
              return;
            }
            postToPage({
              type: "RELAYPRICE_INJECT_COOKIES_RESULT",
              requestId,
              domain,
              ...(res && typeof res === "object" ? res : { ok: false, injectedCount: 0 }),
            });
          },
        );
      } catch {
        postToPage({
          type: "RELAYPRICE_INJECT_COOKIES_RESULT",
          requestId,
          domain,
          ok: false,
          injectedCount: 0,
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_EXPORT_COOKIES_REQUEST") {
      const domain = sanitizeDomain(msg.domain);
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      if (!domain) return;
      try {
        chrome.runtime.sendMessage({ type: "RELAYPRICE_EXPORT_COOKIES_REQUEST", domain }, (res) => {
          if (chrome.runtime.lastError) {
            postToPage({
              type: "RELAYPRICE_EXPORT_COOKIES_RESULT",
              requestId,
              domain,
              ok: false,
              cookies: [],
              reason: "extension_disconnected",
            });
            return;
          }
          postToPage({
            type: "RELAYPRICE_EXPORT_COOKIES_RESULT",
            requestId,
            domain,
            ...(res && typeof res === "object" ? res : { ok: false, cookies: [] }),
          });
        });
      } catch {
        postToPage({
          type: "RELAYPRICE_EXPORT_COOKIES_RESULT",
          requestId,
          domain,
          ok: false,
          cookies: [],
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_OPEN_MANAGED_WINDOW") {
      const url = normalizeHttpUrl(msg.url);
      const domain = sanitizeDomain(msg.domain);
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      if (!url) {
        postToPage({
          type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
          action: "open",
          requestId,
          domain,
          ok: false,
          reason: "invalid_url",
        });
        return;
      }

      const request = {
        type: "RELAYPRICE_OPEN_MANAGED_WINDOW",
        url,
        domain,
        left: pickFiniteNumber(msg.left),
        top: pickFiniteNumber(msg.top),
        width: pickFiniteNumber(msg.width),
        height: pickFiniteNumber(msg.height),
        forceNavigate: Boolean(msg.forceNavigate),
      };

      try {
        chrome.runtime.sendMessage(request, (res) => {
          if (chrome.runtime.lastError) {
            postToPage({
              type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
              action: "open",
              requestId,
              domain,
              ok: false,
              reason: "extension_disconnected",
            });
            return;
          }
          postToPage({
            type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
            action: "open",
            requestId,
            domain,
            ok: Boolean(res && res.ok),
            windowId: res && typeof res.windowId === "number" ? res.windowId : undefined,
            tabId: res && typeof res.tabId === "number" ? res.tabId : undefined,
            reused: Boolean(res && res.reused),
            reason: res && typeof res.reason === "string" ? res.reason : undefined,
          });
        });
      } catch {
        postToPage({
          type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
          action: "open",
          requestId,
          domain,
          ok: false,
          reason: "extension_invalidated",
        });
      }
      return;
    }

    if (msg.type === "RELAYPRICE_TILE_MANAGED_WINDOWS") {
      const requestId = typeof msg.requestId === "string" ? msg.requestId : undefined;
      const rawItems = Array.isArray(msg.items) ? msg.items.slice(0, 4) : [];
      const items = [];
      for (const item of rawItems) {
        if (!item || typeof item !== "object") continue;
        const url = normalizeHttpUrl(item.url);
        if (!url) continue;
        items.push({
          url,
          domain: sanitizeDomain(item.domain),
          left: pickFiniteNumber(item.left),
          top: pickFiniteNumber(item.top),
          width: pickFiniteNumber(item.width),
          height: pickFiniteNumber(item.height),
          forceNavigate: Boolean(item.forceNavigate),
        });
      }

      if (items.length === 0) {
        postToPage({
          type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
          action: "tile",
          requestId,
          ok: false,
          openedCount: 0,
          reason: "no_valid_items",
        });
        return;
      }

      try {
        chrome.runtime.sendMessage(
          {
            type: "RELAYPRICE_TILE_MANAGED_WINDOWS",
            items,
          },
          (res) => {
            if (chrome.runtime.lastError) {
              postToPage({
                type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
                action: "tile",
                requestId,
                ok: false,
                openedCount: 0,
                reason: "extension_disconnected",
              });
              return;
            }
            postToPage({
              type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
              action: "tile",
              requestId,
              ok: Boolean(res && res.ok),
              openedCount: res && typeof res.openedCount === "number" ? res.openedCount : 0,
              windows: res && Array.isArray(res.windows) ? res.windows : [],
              reason: res && typeof res.reason === "string" ? res.reason : undefined,
            });
          }
        );
      } catch {
        postToPage({
          type: "RELAYPRICE_MANAGED_WINDOW_RESULT",
          action: "tile",
          requestId,
          ok: false,
          openedCount: 0,
          reason: "extension_invalidated",
        });
      }
    }
  });

  // Receive user-confirmed captured API keys from background.js -> forward to RelayPrice page
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "RELAYPRICE_KEY_CAPTURED") {
      const domain = typeof msg.domain === "string" ? msg.domain.trim() : "";
      const sourceDomain = typeof msg.sourceDomain === "string" ? msg.sourceDomain.trim() : "";
      const apiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
      if (domain && apiKey.length >= 16) {
        postToPage({
          type: "RELAYPRICE_KEY_CAPTURED",
          domain,
          ...(sourceDomain ? { sourceDomain } : {}),
          apiKey,
        });
        sendResponse({ ok: true });
        return false;
      }
      sendResponse({ ok: false });
      return false;
    }

    return false;
  });
})();

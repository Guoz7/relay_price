/**
 * RelayPrice 4窗站内伴侣 - RelayPrice Page Bridge Content Script
 *
 * Runs strictly in the top-level RelayPrice page (all_frames: false).
 * Bridges window.postMessage <-> chrome.runtime messaging with strict source/origin validation.
 */
(() => {
  if (window !== window.top) return;
  if (window.__RELAYPRICE_COMPANION_BRIDGE_LOADED__) return;
  window.__RELAYPRICE_COMPANION_BRIDGE_LOADED__ = true;

  const VERSION = "1.0.0";
  const CAPABILITIES = ["iframe_unblock", "local_autofill", "key_capture"];

  function postToPage(payload) {
    try {
      window.postMessage(payload, window.location.origin);
    } catch {
      // Ignore cross-origin edge cases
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
      announceReady();
      return;
    }

    if (msg.type === "RELAYPRICE_AUTOFILL_REQUEST") {
      const targetOrigin = normalizeTargetOrigin(msg.targetOrigin);
      if (!targetOrigin) return;

      const request = {
        type: "RELAYPRICE_AUTOFILL_REQUEST",
        targetOrigin,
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
            ok: Boolean(res && res.ok),
            filledCount: res && typeof res.filledCount === "number" ? res.filledCount : 0,
            fields: res && Array.isArray(res.fields) ? res.fields : [],
            reason: res && typeof res.reason === "string" ? res.reason : "unknown",
          });
        });
      } catch {
        // Extension context invalidated after reload
      }
    }
  });

  // Receive user-confirmed captured API keys from background.js -> forward to RelayPrice page
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "RELAYPRICE_KEY_CAPTURED") {
      const domain = typeof msg.domain === "string" ? msg.domain.trim() : "";
      const apiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : "";
      if (domain && apiKey.length >= 16) {
        postToPage({
          type: "RELAYPRICE_KEY_CAPTURED",
          domain,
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

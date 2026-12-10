/**
 * RelayPrice 4窗站内伴侣 - Subframe & Managed Popup Local Autofill & Passive Key Capture Script
 *
 * Security & Compliance Rules:
 * 1. ONLY runs inside child frames hosted by RelayPrice OR top-level Chrome popup windows
 *    explicitly created & verified by background.js ("伴侣真窗").
 * 2. Normal browser tabs and unrelated iframes exit immediately with ZERO listeners & ZERO DOM work.
 * 3. Local autofill runs ONLY on explicit user click in RelayPrice AND strict
 *    location.origin === msg.targetOrigin match.
 * 4. NEVER clicks submit buttons, NEVER submits forms, NEVER touches CAPTCHA /
 *    Turnstile / reCAPTCHA / hCaptcha / OTP / verification-code elements.
 * 5. API key capture is strictly passive & opt-in: shows a non-blocking banner
 *    and ONLY sends the key back when the user explicitly clicks "回填到 RelayPrice".
 */
(() => {
  if (window.__RELAYPRICE_COMPANION_FRAME_LOADED__) return;
  window.__RELAYPRICE_COMPANION_FRAME_LOADED__ = true;

  const isTopWindow = window === window.top;

  const ALLOWED_EXACT_HOSTS = new Set([
    "relay-price-v2.pages.dev",
    "agentied.work",
    "www.agentied.work",
    "localhost",
    "127.0.0.1",
  ]);

  function isAllowedRelayPriceOrigin(originStr) {
    if (typeof originStr !== "string" || !originStr || originStr === "null") return false;
    try {
      const u = new URL(originStr);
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

  /**
   * Fast zero-overhead check via Chromium location.ancestorOrigins.
   * Returns:
   * - true: confirmed inside a RelayPrice top-level page
   * - false: confirmed NOT inside RelayPrice (exit immediately with zero DOM work)
   * - null: ancestorOrigins unavailable/opaque (needs async background check)
   */
  function checkAncestorSync() {
    const ancestors = window.location && window.location.ancestorOrigins;
    if (ancestors && ancestors.length > 0) {
      const topOrigin = ancestors[ancestors.length - 1];
      if (!topOrigin || topOrigin === "null") return null;
      return isAllowedRelayPriceOrigin(topOrigin);
    }
    return null;
  }

  const syncContext = isTopWindow ? null : checkAncestorSync();
  if (syncContext === false) {
    // Normal website iframe unrelated to RelayPrice -> exit cleanly with zero listeners.
    return;
  }

  // ---------------------------------------------------------------------------
  // 1. Safe DOM Inspection & Native Value Injection (React / Vue / AntD / Semi)
  // ---------------------------------------------------------------------------

  const FORBIDDEN_INPUT_RE =
    /(captcha|turnstile|recaptcha|hcaptcha|geetest|cf-turnstile|verify[-_\s]?code|verification[-_\s]?code|auth[-_\s]?code|sms[-_\s]?code|email[-_\s]?code|mail[-_\s]?code|otp|totp|2fa|mfa|invite|aff[-_\s]?code|promo|coupon|referral|验证码|图形码|校验码|动态码|口令|邀请码|推荐码|人机)/i;

  const FORBIDDEN_ANCESTOR_SELECTOR = [
    '[class*="captcha" i]',
    '[id*="captcha" i]',
    '[class*="turnstile" i]',
    '[id*="turnstile" i]',
    '[class*="recaptcha" i]',
    '[id*="recaptcha" i]',
    '[class*="hcaptcha" i]',
    '[id*="hcaptcha" i]',
    '[class*="geetest" i]',
    '[id*="geetest" i]',
  ].join(",");

  const EMAIL_HINT_RE = /(e[-_]?mail|mail|邮箱|电子邮箱)/i;
  const USERNAME_HINT_RE = /(user[-_]?name|account|login[-_]?id|login[-_]?name|nick|用户名|账号|账户|登录名|帐号)/i;
  const COMBINED_LOGIN_RE = /(用户名.{0,4}邮箱|邮箱.{0,4}用户名|账号.{0,4}邮箱|email.{0,6}user|user.{0,6}email)/i;
  const OLD_PASSWORD_RE = /(old[-_]?pass|current[-_]?pass|orig[-_]?pass|旧密码|原密码|当前密码)/i;

  const IGNORED_TYPES = new Set([
    "hidden",
    "checkbox",
    "radio",
    "submit",
    "button",
    "reset",
    "file",
    "image",
    "range",
    "color",
    "date",
    "time",
    "search",
  ]);

  function getLabelText(input) {
    const parts = [];
    if (input.labels && input.labels.length > 0) {
      for (const lbl of input.labels) {
        if (lbl && lbl.textContent) parts.push(lbl.textContent);
      }
    }
    const id = input.getAttribute("id");
    if (id && !parts.length) {
      try {
        const explicit = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (explicit && explicit.textContent) parts.push(explicit.textContent);
      } catch {
        // Ignore invalid selector
      }
    }
    const fieldWrap = input.closest(
      ".semi-form-field, .ant-form-item, .el-form-item, .n-form-item, .form-group, label"
    );
    if (fieldWrap) {
      const lbl = fieldWrap.querySelector("label, .semi-form-field-label-text, .ant-form-item-label, .el-form-item__label");
      if (lbl && lbl.textContent) parts.push(lbl.textContent);
    }
    return parts.join(" ").trim();
  }

  function getInputMetadata(input) {
    return [
      input.getAttribute("name") || "",
      input.getAttribute("id") || "",
      input.getAttribute("placeholder") || "",
      input.getAttribute("autocomplete") || "",
      input.getAttribute("aria-label") || "",
      input.getAttribute("data-testid") || "",
      getLabelText(input),
    ]
      .join(" ")
      .trim();
  }

  function isVisibleEditableInput(input) {
    if (!(input instanceof HTMLInputElement)) return false;
    if (input.disabled || input.readOnly) return false;
    const type = (input.getAttribute("type") || "text").toLowerCase();
    if (IGNORED_TYPES.has(type)) return false;

    const style = window.getComputedStyle(input);
    if (!style || style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = input.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 10) return false;
    return true;
  }

  function isForbiddenInput(input, meta) {
    if (FORBIDDEN_INPUT_RE.test(meta)) return true;
    try {
      if (input.closest(FORBIDDEN_ANCESTOR_SELECTOR)) return true;
    } catch {
      // Ignore selector error
    }
    return false;
  }

  function collectCandidateInputs(root, out) {
    if (!root || !root.querySelectorAll) return;
    const inputs = root.querySelectorAll("input");
    for (const el of inputs) {
      if (isVisibleEditableInput(el)) {
        out.push(el);
      }
    }
    // Traverse open shadow roots (skipping our own companion UI hosts)
    const allEls = root.querySelectorAll("*");
    for (const el of allEls) {
      if (el.id === "rp-companion-toast-host" || el.id === "rp-companion-key-host") continue;
      if (el.shadowRoot) {
        collectCandidateInputs(el.shadowRoot, out);
      }
    }
  }

  function setNativeInputValue(input, value) {
    const prevValue = input.value;
    const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
    if (descriptor && typeof descriptor.set === "function") {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }

    // Ensure React 16+ internal _valueTracker recognizes the mutation
    const tracker = input._valueTracker;
    if (tracker && typeof tracker.setValue === "function") {
      tracker.setValue(prevValue);
    }

    try {
      input.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: value,
        })
      );
    } catch {
      input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
    }
    input.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));
  }

  function performLocalAutofill(msg) {
    const email = typeof msg.email === "string" ? msg.email.trim() : "";
    const username = typeof msg.username === "string" ? msg.username.trim() : "";
    const password = typeof msg.password === "string" ? msg.password : "";

    const rawInputs = [];
    collectCandidateInputs(document, rawInputs);

    const safeInputs = [];
    for (const input of rawInputs) {
      const meta = getInputMetadata(input);
      if (isForbiddenInput(input, meta)) continue;
      safeInputs.push({
        el: input,
        type: (input.getAttribute("type") || "text").toLowerCase(),
        autocomplete: (input.getAttribute("autocomplete") || "").toLowerCase(),
        meta,
      });
    }

    const filledEls = new Set();
    const filledFields = [];

    // 1. Password fields (fill up to 2: password + confirm password; skip explicit old-password fields)
    const passwordItems = safeInputs.filter(
      (item) =>
        (item.type === "password" ||
          item.autocomplete === "new-password" ||
          item.autocomplete === "current-password") &&
        !OLD_PASSWORD_RE.test(item.meta)
    );
    if (password && passwordItems.length > 0) {
      let pwdFilled = 0;
      for (const item of passwordItems) {
        if (pwdFilled >= 2) break;
        setNativeInputValue(item.el, password);
        filledEls.add(item.el);
        filledFields.push(pwdFilled === 0 ? "password" : "password_confirm");
        pwdFilled += 1;
      }
    }

    const nonPasswordItems = safeInputs.filter(
      (item) => !filledEls.has(item.el) && item.type !== "password"
    );

    // 2. Email input
    let emailItem = nonPasswordItems.find(
      (item) =>
        item.type === "email" ||
        item.autocomplete === "email" ||
        (EMAIL_HINT_RE.test(item.meta) && !COMBINED_LOGIN_RE.test(item.meta))
    );
    if (!emailItem) {
      emailItem = nonPasswordItems.find((item) => EMAIL_HINT_RE.test(item.meta));
    }

    if (email && emailItem) {
      setNativeInputValue(emailItem.el, email);
      filledEls.add(emailItem.el);
      filledFields.push("email");
    }

    // 3. Username / account input
    const usernameCandidates = nonPasswordItems.filter((item) => !filledEls.has(item.el));
    const usernameItem = usernameCandidates.find(
      (item) =>
        item.autocomplete === "username" ||
        USERNAME_HINT_RE.test(item.meta) ||
        COMBINED_LOGIN_RE.test(item.meta)
    );

    if (usernameItem) {
      const valueToFill = username || (!emailItem ? email : "");
      if (valueToFill) {
        setNativeInputValue(usernameItem.el, valueToFill);
        filledEls.add(usernameItem.el);
        filledFields.push(username ? "username" : "email");
      }
    }

    // 4. Fallback for minimal login forms with one unlabeled text input right before password
    if (!filledFields.includes("email") && !filledFields.includes("username") && passwordItems.length > 0) {
      const primaryPwd = passwordItems[0].el;
      const pwdForm = primaryPwd.form;
      const pwdIdx = safeInputs.findIndex((item) => item.el === primaryPwd);
      for (let i = pwdIdx - 1; i >= 0; i -= 1) {
        const prev = safeInputs[i];
        if (filledEls.has(prev.el)) continue;
        if (prev.type !== "text" && prev.type !== "email") continue;
        if (pwdForm && prev.el.form && prev.el.form !== pwdForm) continue;
        const fallbackValue = email || username;
        if (fallbackValue) {
          setNativeInputValue(prev.el, fallbackValue);
          filledEls.add(prev.el);
          filledFields.push(email ? "email" : "username");
        }
        break;
      }
    }

    const filledCount = filledEls.size;
    if (filledCount > 0) {
      showAutofillToast(
        `RelayPrice 伴侣已本地填入 ${filledCount} 项，请自行完成验证码并提交`,
        "success"
      );
    } else {
      showAutofillToast(
        "RelayPrice 伴侣未检测到可填输入框，请先切到登录或注册页",
        "warn"
      );
    }

    return { ok: filledCount > 0, filledCount, fields: filledFields };
  }

  // ---------------------------------------------------------------------------
  // 2. Isolated Shadow DOM Toast (Top-Right, 3 seconds, non-blocking)
  // ---------------------------------------------------------------------------

  let toastTimer = null;

  function showAutofillToast(message, variant) {
    const HOST_ID = "rp-companion-toast-host";
    let host = document.getElementById(HOST_ID);
    let shadow;

    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.style.cssText =
        "position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;max-width:calc(100vw - 24px);";
      shadow = host.attachShadow({ mode: "closed" });
      host.__rpShadow = shadow;
      (document.body || document.documentElement).appendChild(host);
    } else {
      shadow = host.__rpShadow;
    }

    if (!shadow) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }

    const isSuccess = variant === "success";
    const bg = isSuccess ? "rgba(15, 23, 42, 0.94)" : "rgba(120, 53, 15, 0.94)";
    const border = isSuccess ? "rgba(52, 211, 153, 0.55)" : "rgba(251, 191, 36, 0.55)";
    const dot = isSuccess ? "#34D399" : "#FBBF24";

    shadow.innerHTML = "";
    const style = document.createElement("style");
    style.textContent = `
      .rp-toast {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 13px;
        border-radius: 10px;
        background: ${bg};
        border: 1px solid ${border};
        color: #F8FAFC;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.4;
        box-shadow: 0 10px 25px rgba(2, 6, 23, 0.32);
        transition: opacity 0.25s ease, transform 0.25s ease;
        opacity: 1;
        transform: translateY(0);
      }
      .rp-toast.hide {
        opacity: 0;
        transform: translateY(-6px);
      }
      .rp-dot {
        width: 8px;
        height: 8px;
        border-radius: 9999px;
        background: ${dot};
        flex-shrink: 0;
      }
    `;

    const box = document.createElement("div");
    box.className = "rp-toast";
    const dotEl = document.createElement("span");
    dotEl.className = "rp-dot";
    const textEl = document.createElement("span");
    textEl.textContent = message;
    box.appendChild(dotEl);
    box.appendChild(textEl);

    shadow.appendChild(style);
    shadow.appendChild(box);

    toastTimer = setTimeout(() => {
      box.classList.add("hide");
      toastTimer = setTimeout(() => {
        if (host && host.parentNode) host.parentNode.removeChild(host);
        toastTimer = null;
      }, 260);
    }, 3000);
  }

  // ---------------------------------------------------------------------------
  // 3. Passive, User-Confirmed API Key Capture Bar (Bottom-Right)
  // ---------------------------------------------------------------------------

  const API_KEY_RE = /\bsk-[A-Za-z0-9_-]{20,160}\b/g;
  const dismissedKeys = new Set();
  const sentKeys = new Set();
  let currentOfferedKey = null;
  let keyBarTimer = null;

  function isLikelyRealApiKey(candidate) {
    if (typeof candidate !== "string") return false;
    if (!candidate.startsWith("sk-") || candidate.length < 24 || candidate.length > 164) return false;
    const body = candidate.slice(3);
    // Reject obvious placeholder/documentation strings
    if (/^(x+|0+|1+|a+|test|demo|example|your[_-]?api[_-]?key|placeholder|12345678)/i.test(body)) {
      return false;
    }
    // Reject low-entropy strings (e.g. sk-aaaaaaaaaaaa...)
    const uniqueChars = new Set(body.toLowerCase()).size;
    if (uniqueChars < 6) return false;
    return true;
  }

  function maskKeyPreview(key) {
    if (key.length <= 14) return key;
    return `${key.slice(0, 8)}••••${key.slice(-4)}`;
  }

  function extractKeysFromText(text) {
    if (typeof text !== "string" || text.indexOf("sk-") === -1) return [];
    const matches = text.match(API_KEY_RE);
    if (!matches) return [];
    const valid = [];
    for (const m of matches) {
      if (isLikelyRealApiKey(m) && !dismissedKeys.has(m) && !sentKeys.has(m)) {
        valid.push(m);
      }
    }
    return valid;
  }

  function removeKeyBar() {
    if (keyBarTimer) {
      clearTimeout(keyBarTimer);
      keyBarTimer = null;
    }
    const host = document.getElementById("rp-companion-key-host");
    if (host && host.parentNode) {
      host.parentNode.removeChild(host);
    }
    currentOfferedKey = null;
  }

  function showPassiveKeyBar(apiKey) {
    if (!apiKey || dismissedKeys.has(apiKey) || sentKeys.has(apiKey)) return;
    if (currentOfferedKey === apiKey) return;
    currentOfferedKey = apiKey;

    const HOST_ID = "rp-companion-key-host";
    let host = document.getElementById(HOST_ID);
    let shadow;

    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.style.cssText =
        "position:fixed;bottom:12px;right:12px;z-index:2147483647;max-width:calc(100vw - 24px);";
      shadow = host.attachShadow({ mode: "closed" });
      host.__rpShadow = shadow;
      (document.body || document.documentElement).appendChild(host);
    } else {
      shadow = host.__rpShadow;
    }

    if (!shadow) return;
    if (keyBarTimer) {
      clearTimeout(keyBarTimer);
      keyBarTimer = null;
    }

    shadow.innerHTML = "";
    const style = document.createElement("style");
    style.textContent = `
      .rp-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        padding: 9px 12px;
        border-radius: 12px;
        background: rgba(15, 23, 42, 0.96);
        border: 1px solid rgba(59, 130, 246, 0.55);
        color: #F8FAFC;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 12px;
        box-shadow: 0 12px 28px rgba(2, 6, 23, 0.38);
      }
      .rp-meta {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .rp-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        border-radius: 6px;
        background: #2563EB;
        color: #FFFFFF;
        font-size: 10px;
        font-weight: 800;
        flex-shrink: 0;
      }
      .rp-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        padding: 2px 6px;
        border-radius: 6px;
        background: rgba(30, 41, 59, 0.9);
        color: #93C5FD;
      }
      .rp-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-left: auto;
      }
      .rp-btn {
        border: none;
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .rp-btn-primary {
        background: #2563EB;
        color: #FFFFFF;
      }
      .rp-btn-primary:hover {
        background: #1D4ED8;
      }
      .rp-btn-ghost {
        background: rgba(148, 163, 184, 0.16);
        color: #CBD5E1;
      }
      .rp-btn-ghost:hover {
        background: rgba(148, 163, 184, 0.28);
      }
    `;

    const bar = document.createElement("div");
    bar.className = "rp-bar";

    const meta = document.createElement("div");
    meta.className = "rp-meta";
    const badge = document.createElement("span");
    badge.className = "rp-badge";
    badge.textContent = "RP";
    const label = document.createElement("span");
    label.textContent = "发现 API Key";
    const code = document.createElement("code");
    code.className = "rp-code";
    code.textContent = maskKeyPreview(apiKey);
    meta.appendChild(badge);
    meta.appendChild(label);
    meta.appendChild(code);

    const actions = document.createElement("div");
    actions.className = "rp-actions";

    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "rp-btn rp-btn-primary";
    sendBtn.textContent = "回填到 RelayPrice";
    sendBtn.addEventListener("click", () => {
      sendBtn.disabled = true;
      sendBtn.textContent = "回填中…";
      try {
        chrome.runtime.sendMessage(
          {
            type: "RELAYPRICE_KEY_CAPTURED",
            domain: window.location.hostname,
            apiKey,
          },
          () => {
            sentKeys.add(apiKey);
            sendBtn.textContent = "已回填 ✓";
            sendBtn.style.background = "#059669";
            keyBarTimer = setTimeout(removeKeyBar, 1800);
          }
        );
      } catch {
        removeKeyBar();
      }
    });

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "rp-btn rp-btn-ghost";
    dismissBtn.textContent = "忽略";
    dismissBtn.addEventListener("click", () => {
      dismissedKeys.add(apiKey);
      removeKeyBar();
    });

    actions.appendChild(sendBtn);
    actions.appendChild(dismissBtn);

    bar.appendChild(meta);
    bar.appendChild(actions);

    shadow.appendChild(style);
    shadow.appendChild(bar);
  }

  function scanRootForVisibleKey(root) {
    if (!root || document.visibilityState === "hidden") return null;
    // Check visible code/pre/dialog/table cells and non-password text inputs
    const selectors = "code, pre, [role='dialog'], .semi-modal-body, .ant-modal-body, .el-dialog__body, td, input[type='text'], textarea";
    let nodes;
    try {
      nodes = root.querySelectorAll ? root.querySelectorAll(selectors) : [];
    } catch {
      return null;
    }

    const limit = Math.min(nodes.length, 250);
    for (let i = 0; i < limit; i += 1) {
      const node = nodes[i];
      if (!node || node.id === "rp-companion-key-host" || node.id === "rp-companion-toast-host") {
        continue;
      }
      const raw =
        node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
          ? node.value
          : node.textContent;
      if (!raw || raw.length > 8000) continue;
      const found = extractKeysFromText(raw);
      if (found.length > 0) return found[0];
    }
    return null;
  }

  function enablePassiveKeyCapture() {
    // Trigger 1: User copies a key (selection or copy event)
    document.addEventListener(
      "copy",
      (event) => {
        try {
          const selected = window.getSelection ? String(window.getSelection()) : "";
          let activeSelection = "";
          const active = document.activeElement;
          if (
            active instanceof HTMLTextAreaElement ||
            (active instanceof HTMLInputElement && active.type !== "password")
          ) {
            const start = typeof active.selectionStart === "number" ? active.selectionStart : 0;
            const end = typeof active.selectionEnd === "number" ? active.selectionEnd : active.value.length;
            activeSelection = active.value.slice(start, end) || active.value;
          }
          const clipText =
            event.clipboardData && typeof event.clipboardData.getData === "function"
              ? event.clipboardData.getData("text/plain")
              : "";
          const found = extractKeysFromText(selected || activeSelection || clipText);
          if (found.length > 0) {
            showPassiveKeyBar(found[0]);
          }
        } catch {
          // Ignore selection/clipboard errors
        }
      },
      true
    );

    // Trigger 2: User clicks a "Copy / Reveal / Create Token" UI element
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const container =
          target.closest("tr, [role='dialog'], .semi-modal, .ant-modal, .el-dialog, .card") ||
          document;
        setTimeout(() => {
          const key = scanRootForVisibleKey(container);
          if (key) showPassiveKeyBar(key);
        }, 180);
      },
      true
    );

    // Trigger 3: Lightweight debounced MutationObserver when newly created keys appear in modals/tables
    let scanTimer = null;
    const observer = new MutationObserver(() => {
      if (scanTimer) return;
      scanTimer = setTimeout(() => {
        scanTimer = null;
        const key = scanRootForVisibleKey(document);
        if (key) showPassiveKeyBar(key);
      }, 700);
    });

    const startObserver = () => {
      const target = document.body || document.documentElement;
      if (!target) return;
      observer.observe(target, { childList: true, subtree: true });
      const initialKey = scanRootForVisibleKey(document);
      if (initialKey) showPassiveKeyBar(initialKey);
    };

    if (document.readyState === "loading") {
      window.addEventListener("DOMContentLoaded", startObserver, { once: true });
    } else {
      startObserver();
    }
  }

  // ---------------------------------------------------------------------------
  // 3b. Zero-Recharge Free-Account First-Hand Station Inspector (Opt-in Read-Only)
  //     Reads ONLY desensitized station facts from same-origin public & logged-in
  //     endpoints (/api/status, /api/topup/info, /api/user/self, /api/user/self/groups,
  //     /api/user/models) + visible /topup rate text. NEVER returns email, username,
  //     passwords, cookies, or API keys.
  // ---------------------------------------------------------------------------

  async function safeSameOriginJson(path) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      const resp = await fetch(`${window.location.origin}${path}`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) return null;
      const doc = await resp.json();
      if (!doc || typeof doc !== "object") return null;
      if (doc.success === false) return null;
      return doc.data !== undefined ? doc.data : doc;
    } catch {
      return null;
    }
  }

  function mapPaymentLabels(rawList, statusObj, topupObj) {
    const out = new Set();
    const push = (s) => {
      const low = String(s || "").toLowerCase();
      if (!low) return;
      if (low.includes("alipay") || low.includes("支付宝")) out.add("支付宝");
      if (low.includes("wxpay") || low.includes("wechat") || low.includes("微信")) out.add("微信");
      if (low.includes("usdt") || low.includes("crypto") || low.includes("epusdt")) out.add("USDT");
      if (low.includes("stripe") || low.includes("card") || low.includes("visa")) out.add("银行卡/Stripe");
      if (low.includes("cdk") || low.includes("redeem") || low.includes("发卡") || low.includes("卡密")) out.add("卡密");
    };
    if (Array.isArray(rawList)) {
      for (const item of rawList) {
        if (typeof item === "string") push(item);
        else if (item && typeof item === "object") {
          push(item.type || item.name || item.key || item.title || "");
        }
      }
    }
    if (statusObj && typeof statusObj === "object") {
      if (statusObj.enable_stripe_topup) out.add("银行卡/Stripe");
      if (typeof statusObj.top_up_link === "string" && statusObj.top_up_link.trim()) out.add("卡密");
      if (Array.isArray(statusObj.payment_methods)) {
        for (const p of statusObj.payment_methods) push(typeof p === "string" ? p : p && (p.type || p.name));
      }
    }
    if (topupObj && typeof topupObj === "object") {
      if (topupObj.enable_stripe_topup) out.add("银行卡/Stripe");
      if (Array.isArray(topupObj.pay_methods)) {
        for (const p of topupObj.pay_methods) push(typeof p === "string" ? p : p && (p.type || p.name));
      }
    }
    return Array.from(out);
  }

  function scanVisibleTopupClues() {
    const bodyText = (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 12000);
    if (!bodyText) return { rateText: "", minTopupText: "" };
    let rateText = "";
    const rMatch =
      bodyText.match(/(?:[¥￥]\s*\d+(?:\.\d+)?\s*[=＝/:：]\s*\$\s*\d+(?:\.\d+)?|\$\s*1(?:\.0+)?\s*[=＝/:：]\s*[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:元|RMB|CNY)\s*(?:[=＝/]|兑(?:换)?)\s*1\s*(?:美元|美金|刀|\$|USD))/i);
    if (rMatch) rateText = rMatch[0].replace(/\s+/g, "");
    let minTopupText = "";
    const mMatch =
      bodyText.match(/(?:最低|最小)(?:充值|起充)(?:金额|门槛)?\s*[：:=]?\s*[¥￥$]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|USD|美元|刀)?/i);
    if (mMatch) minTopupText = mMatch[0].trim().slice(0, 24);
    return { rateText, minTopupText };
  }

  async function performSessionInspect() {
    const [statusData, selfData, groupsData, modelsData, topupInfo] = await Promise.all([
      safeSameOriginJson("/api/status"),
      safeSameOriginJson("/api/user/self"),
      safeSameOriginJson("/api/user/self/groups"),
      safeSameOriginJson("/api/user/models"),
      safeSameOriginJson("/api/topup/info"),
    ]);

    const st = statusData && typeof statusData === "object" ? statusData : {};
    const me = selfData && typeof selfData === "object" ? selfData : null;
    const ti = topupInfo && typeof topupInfo === "object" ? topupInfo : {};
    const domClues = scanVisibleTopupClues();

    const toNum = (v) => {
      if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const price = toNum(ti.price !== undefined ? ti.price : st.price);
    const usdExchangeRate = toNum(ti.usd_exchange_rate !== undefined ? ti.usd_exchange_rate : st.usd_exchange_rate);
    const quotaDisplayType = String(st.quota_display_type || "").trim().toUpperCase();
    const quotaPerUnit = toNum(st.quota_per_unit) || 500000;
    const minTopupVal = toNum(
      ti.min_topup !== undefined
        ? ti.min_topup
        : st.min_topup !== undefined
          ? st.min_topup
          : ti.stripe_min_topup !== undefined
            ? ti.stripe_min_topup
            : st.stripe_min_topup,
    );
    const payMethods = mapPaymentLabels(ti.pay_methods || st.payment_methods, st, ti);

    let signupBonusUsd = null;
    let defaultGroup = "";
    if (me) {
      const rawQuota = toNum(me.quota);
      if (rawQuota !== null && quotaPerUnit > 0) {
        signupBonusUsd = Math.round((rawQuota / quotaPerUnit) * 1000) / 1000;
      }
      if (typeof me.group === "string" && me.group.trim()) {
        defaultGroup = me.group.trim().slice(0, 32);
      }
    }

    const usableGroups = [];
    if (groupsData && typeof groupsData === "object" && !Array.isArray(groupsData)) {
      for (const [gName, gVal] of Object.entries(groupsData)) {
        if (!gName) continue;
        const ratio = gVal && typeof gVal === "object" ? toNum(gVal.ratio) : null;
        usableGroups.push(ratio !== null ? `${gName}(${ratio}x)` : gName);
        if (usableGroups.length >= 12) break;
      }
    }

    let usableModelCount = null;
    if (Array.isArray(modelsData)) {
      usableModelCount = modelsData.length;
    }

    let registerGate = "";
    if (st.email_verification) registerGate = "需邮箱验证";
    else if (st.register_enabled === true && !st.email_verification) registerGate = "直接注册";

    const topUpLink = typeof st.top_up_link === "string" ? st.top_up_link.trim().slice(0, 120) : "";

    // Infer concise topupActual suggestion from live /api/topup/info + /api/status + visible DOM
    let topupActualHint = domClues.rateText;
    if (!topupActualHint && price !== null && price > 0) {
      if (quotaDisplayType === "CNY" || (usdExchangeRate !== null && Math.abs(price - usdExchangeRate) < 0.05)) {
        topupActualHint = `¥${price}=$1`;
      } else if (price <= 3 && usdExchangeRate !== null && usdExchangeRate >= 5) {
        topupActualHint = `接口标¥${price} / 美元汇¥${usdExchangeRate}（请看充值页实付确认）`;
      } else {
        topupActualHint = `¥${price}=$1`;
      }
    }

    const minTopupHint =
      minTopupVal !== null && minTopupVal > 0
        ? `¥${minTopupVal}起充`
        : domClues.minTopupText || "";

    const trialBonusHint =
      signupBonusUsd !== null
        ? signupBonusUsd > 0
          ? `免费新号实测余额 $${signupBonusUsd}`
          : "新号无赠送($0)"
        : "";

    const summaryParts = [];
    summaryParts.push(me ? "[免费账号一手实测]" : "[未登录公开页读取]");
    if (price !== null) {
      summaryParts.push(
        `price=${price}${usdExchangeRate !== null ? ` / fx=${usdExchangeRate}` : ""}${quotaDisplayType ? ` (${quotaDisplayType})` : ""}`,
      );
    }
    if (minTopupHint) summaryParts.push(minTopupHint);
    if (trialBonusHint) summaryParts.push(trialBonusHint);
    if (defaultGroup) summaryParts.push(`新号默认组:${defaultGroup}`);
    if (usableGroups.length > 0) {
      summaryParts.push(`本号可用分组(${usableGroups.length}): ${usableGroups.slice(0, 6).join("、")}`);
    }
    if (usableModelCount !== null) summaryParts.push(`本号真实可用模型:${usableModelCount}款`);
    if (st.checkin_enabled) summaryParts.push("支持每日签到");
    if (topUpLink) summaryParts.push(`发卡/充值链:${topUpLink}`);

    const hasAnyData = Boolean(
      me || price !== null || usableGroups.length > 0 || usableModelCount !== null || domClues.rateText,
    );

    return {
      ok: hasAnyData,
      loggedIn: Boolean(me),
      origin: window.location.origin,
      pathname: window.location.pathname,
      price,
      usdExchangeRate,
      quotaDisplayType,
      topupActualHint,
      minTopupHint,
      payMethods,
      registerGate,
      trialBonusHint,
      signupBonusUsd,
      defaultGroup,
      usableGroups,
      usableModelCount,
      checkinEnabled: Boolean(st.checkin_enabled),
      summaryNote: summaryParts.join(" · "),
      reason: hasAnyData ? "ok" : "no_api_or_dom_clues",
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Verified Context Activation & Autofill / Session-Inspect Command Listener
  //    (strict location.origin === msg.targetOrigin; zero listeners on normal tabs)
  // ---------------------------------------------------------------------------

  let companionActivated = false;

  function activateCompanion() {
    if (companionActivated) return;
    companionActivated = true;

    enablePassiveKeyCapture();

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== "object") return false;

      if (msg.type === "RELAYPRICE_DO_AUTOFILL") {
        if (typeof msg.targetOrigin !== "string" || window.location.origin !== msg.targetOrigin) {
          return false;
        }
        try {
          const result = performLocalAutofill(msg);
          sendResponse(result);
        } catch {
          sendResponse({ ok: false, filledCount: 0, fields: [] });
        }
        return false;
      }

      if (msg.type === "RELAYPRICE_DO_SESSION_INSPECT") {
        if (typeof msg.targetOrigin !== "string" || window.location.origin !== msg.targetOrigin) {
          return false;
        }
        performSessionInspect()
          .then((result) => sendResponse(result))
          .catch(() => sendResponse({ ok: false, loggedIn: false, reason: "inspect_error" }));
        return true;
      }

      return false;
    });
  }

  if (!isTopWindow && syncContext === true) {
    activateCompanion();
  } else {
    // Top-level pages (only activate if background confirms managed popup window)
    // and iframes with opaque ancestorOrigins verify via background.js before attaching any listeners.
    try {
      chrome.runtime.sendMessage({ type: "RELAYPRICE_CHECK_CONTEXT" }, (res) => {
        if (!chrome.runtime.lastError && res && res.inRelayPrice) {
          activateCompanion();
        }
      });
    } catch {
      // Ignore context errors
    }
  }
})();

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
  const COMBINED_LOGIN_RE = /(用户名.{0,6}邮箱|邮箱.{0,6}用户名|账号.{0,6}邮箱|email.{0,14}user|user(?:name)?.{0,14}email)/i;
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
          (res) => {
            if (chrome.runtime.lastError || !res || res.ok !== true) {
              sendBtn.disabled = false;
              sendBtn.textContent = "回填失败，点击重试";
              sendBtn.style.background = "#dc2626";
              return;
            }
            sentKeys.add(apiKey);
            sendBtn.textContent = "已回填 ✓";
            sendBtn.style.background = "#059669";
            keyBarTimer = setTimeout(removeKeyBar, 1800);
          }
        );
      } catch {
        sendBtn.disabled = false;
        sendBtn.textContent = "扩展已重载，点击重试";
        sendBtn.style.background = "#dc2626";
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
  // 3b. Zero-Recharge Free-Account Station Inspector & Zero-Cost Free Probe
  //     Reads ONLY desensitized station facts from same-origin endpoints.
  //     Any API key used for a strictly ¥0 model probe is kept strictly in local
  //     memory inside this origin, discarded immediately, and NEVER returned or
  //     uploaded anywhere.
  // ---------------------------------------------------------------------------

  const NON_CHAT_PROBE_MODEL_RE =
    /(embed|rerank|whisper|tts|audio|speech|dall-e|gpt-image|flux|midjourney|mj_|sora|video|moderation|realtime|transcribe)/i;
  const PREFERRED_CHAT_PROBE_RE =
    /(:free\b|flash|mini|lite|nano|haiku|deepseek|qwen|glm|gpt-4o-mini|gpt-3\.5|llama)/i;

  function toFiniteNum(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function redactSecretText(raw) {
    return String(raw || "")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***")
      .replace(/\bBearer\s+\S+/gi, "Bearer ***")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim()
      .slice(0, 60);
  }

  let cachedNewApiUserId = "";

  function getStoredNewApiUserId() {
    if (cachedNewApiUserId) return cachedNewApiUserId;
    try {
      const raw = window.localStorage && window.localStorage.getItem("user");
      if (raw) {
        const parsed = JSON.parse(raw);
        const uid = parsed && (parsed.id ?? parsed.user_id ?? parsed.userId);
        if (uid !== undefined && uid !== null && String(uid).trim()) {
          cachedNewApiUserId = String(uid).trim();
          return cachedNewApiUserId;
        }
      }
    } catch {
      // ignore storage/parse errors
    }
    return "";
  }

  async function safeSameOriginRawJson(path, timeoutMs = 5000, explicitUserId = "", authHeader = "") {
    let timer = null;
    try {
      const ctrl = new AbortController();
      timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const uid = explicitUserId || getStoredNewApiUserId();
      const headers = { Accept: "application/json" };
      if (uid) headers["New-Api-User"] = uid;
      if (authHeader) headers["Authorization"] = authHeader;
      const resp = await fetch(`${window.location.origin}${path}`, {
        method: "GET",
        credentials: "include",
        headers,
        signal: ctrl.signal,
      });
      if (!resp.ok) return null;
      const doc = await resp.json();
      if (!doc || typeof doc !== "object") return null;
      if (doc.success === false) return null;
      return doc;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function safeSameOriginPostJson(path, bodyObj, timeoutMs = 6000, explicitUserId = "", authHeader = "") {
    let timer = null;
    try {
      const ctrl = new AbortController();
      timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const uid = explicitUserId || getStoredNewApiUserId();
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json",
      };
      if (uid) headers["New-Api-User"] = uid;
      if (authHeader) headers["Authorization"] = authHeader;
      const resp = await fetch(`${window.location.origin}${path}`, {
        method: "POST",
        credentials: "include",
        headers,
        body: bodyObj !== undefined ? JSON.stringify(bodyObj) : "{}",
        signal: ctrl.signal,
      });
      const text = await resp.text().catch(() => "");
      let doc = null;
      try {
        doc = text ? JSON.parse(text) : null;
      } catch {
        doc = null;
      }
      return { ok: resp.ok && (!doc || doc.success !== false), status: resp.status, doc, raw: text.slice(0, 200) };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        doc: null,
        raw: err && err.message ? String(err.message).slice(0, 120) : "network_error",
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function unwrapJsonData(doc) {
    if (!doc || typeof doc !== "object") return null;
    return doc.data !== undefined ? doc.data : doc;
  }

  async function safeSameOriginJson(path, timeoutMs = 5000, explicitUserId = "", authHeader = "") {
    const doc = await safeSameOriginRawJson(path, timeoutMs, explicitUserId, authHeader);
    return unwrapJsonData(doc);
  }

  function countUptimeMonitors(uptimeData) {
    if (!uptimeData) return null;
    if (Array.isArray(uptimeData)) {
      let hasGroupList = false;
      let groupedCount = 0;
      for (const item of uptimeData) {
        if (item && typeof item === "object" && Array.isArray(item.monitorList)) {
          hasGroupList = true;
          groupedCount += item.monitorList.length;
        }
      }
      return hasGroupList ? groupedCount : uptimeData.length;
    }
    if (typeof uptimeData === "object") {
      if (Array.isArray(uptimeData.monitors)) return uptimeData.monitors.length;
      if (Array.isArray(uptimeData.publicGroupList)) {
        return countUptimeMonitors(uptimeData.publicGroupList);
      }
    }
    return null;
  }

  function buildStationFingerprint(st, price, usdExchangeRate, quotaDisplayType, uptimeMonitorCount) {
    const systemName = typeof st.system_name === "string" ? st.system_name.trim().slice(0, 64) : "";
    const version = typeof st.version === "string" ? st.version.trim().slice(0, 32) : "";
    const parts = [];
    if (systemName) parts.push(systemName);
    if (version) parts.push(version);
    if (price !== null) parts.push(`price=${price}`);
    if (usdExchangeRate !== null) parts.push(`fx=${usdExchangeRate}`);
    if (quotaDisplayType) parts.push(quotaDisplayType);
    return {
      systemName,
      version,
      price,
      usdExchangeRate,
      quotaDisplayType,
      ...(uptimeMonitorCount !== null ? { uptimeMonitorCount } : {}),
      summary: parts.join(" · "),
    };
  }

  function normalizeUserModelsSet(modelsData) {
    const out = new Set();
    const absorb = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        if (typeof item === "string" && item.trim()) {
          out.add(item.trim());
        } else if (item && typeof item === "object") {
          const name = item.id || item.model_name || item.name;
          if (typeof name === "string" && name.trim()) out.add(name.trim());
        }
      }
    };
    if (Array.isArray(modelsData)) {
      absorb(modelsData);
    } else if (modelsData && typeof modelsData === "object") {
      if (Array.isArray(modelsData.models)) absorb(modelsData.models);
      else if (Array.isArray(modelsData.data)) absorb(modelsData.data);
      else {
        for (const val of Object.values(modelsData)) {
          if (Array.isArray(val)) absorb(val);
        }
      }
    }
    return out;
  }

  function extractPricingStructure(pricingDoc) {
    if (!pricingDoc || typeof pricingDoc !== "object") {
      return { items: [], groupRatioMap: {} };
    }
    let items = [];
    if (Array.isArray(pricingDoc.data)) {
      items = pricingDoc.data;
    } else if (pricingDoc.data && typeof pricingDoc.data === "object") {
      if (Array.isArray(pricingDoc.data.data)) items = pricingDoc.data.data;
      else if (Array.isArray(pricingDoc.data.models)) items = pricingDoc.data.models;
      else if (Array.isArray(pricingDoc.data.items)) items = pricingDoc.data.items;
    } else if (Array.isArray(pricingDoc.models)) {
      items = pricingDoc.models;
    } else if (Array.isArray(pricingDoc)) {
      items = pricingDoc;
    }

    const groupRatioMap = {};
    const absorbGroupSource = (src) => {
      if (!src || typeof src !== "object" || Array.isArray(src)) return;
      for (const [gName, gVal] of Object.entries(src)) {
        if (!gName) continue;
        const r = typeof gVal === "object" && gVal !== null ? toFiniteNum(gVal.ratio) : toFiniteNum(gVal);
        if (r !== null) groupRatioMap[gName] = r;
      }
    };
    absorbGroupSource(pricingDoc.group_ratio);
    if (pricingDoc.data && typeof pricingDoc.data === "object" && !Array.isArray(pricingDoc.data)) {
      absorbGroupSource(pricingDoc.data.group_ratio);
    }
    return { items, groupRatioMap };
  }

  function evaluateFreeModels({ me, groupsData, modelsData, pricingDoc }) {
    const defaultGroup =
      me && typeof me.group === "string" && me.group.trim() ? me.group.trim().slice(0, 32) : "default";
    const userModelsSet = normalizeUserModelsSet(modelsData);
    const { items, groupRatioMap } = extractPricingStructure(pricingDoc);

    const accessibleGroupsSet = new Set();
    if (groupsData && typeof groupsData === "object" && !Array.isArray(groupsData)) {
      for (const [gName, gVal] of Object.entries(groupsData)) {
        if (!gName) continue;
        accessibleGroupsSet.add(gName);
        if (gVal && typeof gVal === "object") {
          const r = toFiniteNum(gVal.ratio);
          if (r !== null) groupRatioMap[gName] = r;
        }
      }
    }
    if (defaultGroup) accessibleGroupsSet.add(defaultGroup);

    if (userModelsSet.size === 0 || items.length === 0) {
      return { entries: [], freeModels: [], defaultGroup, groupRatioMap };
    }

    const seen = new Set();
    const entries = [];

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const modelName = String(item.model_name || item.model || item.id || item.name || "").trim();
      if (!modelName || modelName.length > 120 || seen.has(modelName)) continue;
      if (!userModelsSet.has(modelName)) continue;

      const quotaType = toFiniteNum(item.quota_type);
      if (quotaType !== 0) continue;

      const modelRatio = toFiniteNum(item.model_ratio);
      const modelPrice =
        item.model_price === undefined || item.model_price === null ? 0 : toFiniteNum(item.model_price);
      const enableGroups = Array.isArray(item.enable_groups)
        ? item.enable_groups.map((g) => String(g || "").trim()).filter(Boolean)
        : [];

      if (enableGroups.length > 0 && accessibleGroupsSet.size > 0) {
        const hasAnyGroup = enableGroups.some((g) => accessibleGroupsSet.has(g));
        if (!hasAnyGroup) continue;
      }

      const isModelLevelFree = modelRatio === 0 && modelPrice === 0;
      const zeroRatioGroups = [];
      for (const [gName, gRatio] of Object.entries(groupRatioMap)) {
        if (gRatio !== 0) continue;
        if (accessibleGroupsSet.size > 0 && !accessibleGroupsSet.has(gName)) continue;
        if (enableGroups.length > 0 && !enableGroups.includes(gName)) continue;
        zeroRatioGroups.push(gName);
      }

      if (!isModelLevelFree && zeroRatioGroups.length === 0) continue;

      seen.add(modelName);
      entries.push({
        modelName,
        isModelLevelFree,
        zeroRatioGroups,
        enableGroups,
        isChatCandidate: !NON_CHAT_PROBE_MODEL_RE.test(modelName),
        isPreferred: PREFERRED_CHAT_PROBE_RE.test(modelName),
      });
    }

    entries.sort((a, b) => {
      if (a.isChatCandidate !== b.isChatCandidate) return a.isChatCandidate ? -1 : 1;
      const aHasFreeSuffix = a.modelName.toLowerCase().includes(":free");
      const bHasFreeSuffix = b.modelName.toLowerCase().includes(":free");
      if (aHasFreeSuffix !== bHasFreeSuffix) return aHasFreeSuffix ? -1 : 1;
      if (a.isModelLevelFree !== b.isModelLevelFree) return a.isModelLevelFree ? -1 : 1;
      if (a.isPreferred !== b.isPreferred) return a.isPreferred ? -1 : 1;
      return a.modelName.length - b.modelName.length;
    });

    const freeModels = entries.slice(0, 5).map((e) => e.modelName);
    return { entries, freeModels, defaultGroup, groupRatioMap };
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
    const [statusData, selfData, groupsData, modelsData, topupInfo, uptimeData] = await Promise.all([
      safeSameOriginJson("/api/status"),
      safeSameOriginJson("/api/user/self"),
      safeSameOriginJson("/api/user/self/groups"),
      safeSameOriginJson("/api/user/models"),
      safeSameOriginJson("/api/topup/info"),
      safeSameOriginJson("/api/uptime/status"),
    ]);

    const st = statusData && typeof statusData === "object" ? statusData : {};
    const me = selfData && typeof selfData === "object" ? selfData : null;
    if (me && (me.id !== undefined && me.id !== null)) {
      cachedNewApiUserId = String(me.id);
    }
    const ti = topupInfo && typeof topupInfo === "object" ? topupInfo : {};
    const domClues = scanVisibleTopupClues();
    const uptimeMonitorCount = countUptimeMonitors(uptimeData);

    // Fetch /api/pricing only when logged in to identify strictly ¥0 free models available on this account
    const pricingDoc = me ? await safeSameOriginRawJson("/api/pricing", 6500) : null;

    const price = toFiniteNum(ti.price !== undefined ? ti.price : st.price);
    const usdExchangeRate = toFiniteNum(ti.usd_exchange_rate !== undefined ? ti.usd_exchange_rate : st.usd_exchange_rate);
    const quotaDisplayType = String(st.quota_display_type || "").trim().toUpperCase();
    const quotaPerUnit = toFiniteNum(st.quota_per_unit) || 500000;
    const minTopupVal = toFiniteNum(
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
      const rawQuota = toFiniteNum(me.quota);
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
        const ratio = gVal && typeof gVal === "object" ? toFiniteNum(gVal.ratio) : null;
        usableGroups.push(ratio !== null ? `${gName}(${ratio}x)` : gName);
        if (usableGroups.length >= 12) break;
      }
    }

    let usableModelCount = null;
    if (Array.isArray(modelsData)) {
      usableModelCount = modelsData.length;
    }

    const freeEval = me
      ? evaluateFreeModels({ me, groupsData, modelsData, pricingDoc })
      : { freeModels: [] };
    const freeModels = freeEval.freeModels;
    const stationFingerprint = buildStationFingerprint(
      st,
      price,
      usdExchangeRate,
      quotaDisplayType,
      uptimeMonitorCount,
    );

    let registerGate = "";
    if (st.register_enabled === false) registerGate = "暂停注册";
    else if (st.email_verification) registerGate = "需邮箱验证";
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
    if (registerGate === "暂停注册") summaryParts.push("注册状态:暂停注册");
    if (trialBonusHint) summaryParts.push(trialBonusHint);
    if (defaultGroup) summaryParts.push(`新号默认组:${defaultGroup}`);
    if (usableGroups.length > 0) {
      summaryParts.push(`本号可用分组(${usableGroups.length}): ${usableGroups.slice(0, 6).join("、")}`);
    }
    if (usableModelCount !== null) summaryParts.push(`本号真实可用模型:${usableModelCount}款`);
    if (me) {
      summaryParts.push(
        freeModels.length > 0 ? `0元可测模型:${freeModels.join("、")}` : "0元免费模型:暂无",
      );
    }
    if (uptimeMonitorCount !== null && uptimeMonitorCount > 0) {
      summaryParts.push(`内置监控:${uptimeMonitorCount}项`);
    }
    if (st.checkin_enabled) summaryParts.push("支持每日签到");
    if (topUpLink) summaryParts.push(`发卡/充值链:${topUpLink}`);

    const hasAnyData = Boolean(
      me || price !== null || usableGroups.length > 0 || usableModelCount !== null || domClues.rateText || uptimeMonitorCount !== null,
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
      freeModels,
      uptimeMonitorCount,
      stationFingerprint,
      checkinEnabled: Boolean(st.checkin_enabled),
      summaryNote: summaryParts.join(" · "),
      reason: hasAnyData ? "ok" : "no_api_or_dom_clues",
    };
  }

  function extractTokenList(tokenDoc) {
    const raw = unwrapJsonData(tokenDoc);
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === "object") {
      if (Array.isArray(raw.items)) return raw.items;
      if (Array.isArray(raw.list)) return raw.list;
      if (Array.isArray(raw.data)) return raw.data;
    }
    return [];
  }

  function pickTokenAndFreeModel(tokenList, chatEntries, defaultGroup, groupRatioMap) {
    if (!Array.isArray(tokenList) || tokenList.length === 0 || chatEntries.length === 0) {
      return { pair: null, hadMaskedTokenOnly: false };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const activeTokens = [];
    let hadMaskedTokenOnly = false;

    for (const t of tokenList) {
      if (!t || typeof t !== "object") continue;
      if (t.status !== undefined && Number(t.status) !== 1) continue;
      const exp = toFiniteNum(t.expired_time);
      if (exp !== null && exp > 0 && exp < nowSec) continue;

      const unlimited = t.unlimited_quota === true;
      const remain = toFiniteNum(t.remain_quota);
      if (!unlimited && (remain === null || remain <= 0)) continue;

      const rawKey = typeof t.key === "string" ? t.key.trim() : "";
      if (!rawKey) continue;
      if (/\*|•|\.\.\./.test(rawKey)) {
        hadMaskedTokenOnly = true;
        continue;
      }

      const tokenGroup = typeof t.group === "string" && t.group.trim() ? t.group.trim() : defaultGroup;
      const modelLimitsEnabled = t.model_limits_enabled === true;
      const allowedModelsSet =
        modelLimitsEnabled && typeof t.model_limits === "string"
          ? new Set(
              t.model_limits
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            )
          : null;

      activeTokens.push({
        rawKey,
        unlimited,
        remain: remain ?? 0,
        tokenGroup,
        allowedModelsSet,
      });
    }

    activeTokens.sort((a, b) => {
      if (a.unlimited !== b.unlimited) return a.unlimited ? -1 : 1;
      return b.remain - a.remain;
    });

    for (const entry of chatEntries) {
      for (const tok of activeTokens) {
        if (tok.allowedModelsSet && !tok.allowedModelsSet.has(entry.modelName)) continue;
        if (entry.enableGroups.length > 0 && !entry.enableGroups.includes(tok.tokenGroup)) continue;
        const tokenGroupZero = groupRatioMap[tok.tokenGroup] === 0;
        if (!entry.isModelLevelFree && !tokenGroupZero) continue;
        return {
          pair: { token: tok, entry },
          hadMaskedTokenOnly: false,
        };
      }
    }

    return { pair: null, hadMaskedTokenOnly };
  }

  async function readChatCompletionProbeResponse(resp, t0) {
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    const isSse = contentType.includes("text/event-stream");

    if (isSse && resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let firstChunkMs = null;
      let firstContentMs = null;
      let hasResponseId = false;
      let hasChoiceOrDone = false;
      let bytesRead = 0;
      let sseError = "";

      try {
        while (bytesRead < 65536) {
          const { value, done } = await reader.read();
          if (done) break;
          bytesRead += value ? value.byteLength : 0;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            if (payload === "[DONE]") {
              hasChoiceOrDone = true;
              continue;
            }
            try {
              const obj = JSON.parse(payload);
              if (obj && typeof obj === "object") {
                if (firstChunkMs === null) firstChunkMs = Math.round(performance.now() - t0);
                if (obj.error) {
                  sseError = redactSecretText(
                    typeof obj.error === "string"
                      ? obj.error
                      : obj.error.message || JSON.stringify(obj.error),
                  );
                  break;
                }
                if (typeof obj.id === "string" && obj.id.trim().length > 0) {
                  hasResponseId = true;
                }
                if (Array.isArray(obj.choices) && obj.choices.length > 0) {
                  hasChoiceOrDone = true;
                  const c0 = obj.choices[0];
                  const delta = c0 && typeof c0 === "object" ? c0.delta || c0.message : null;
                  const hasText = Boolean(
                    (delta &&
                      ((typeof delta.content === "string" && delta.content.length > 0) ||
                        (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0))) ||
                      (c0 && typeof c0.text === "string" && c0.text.length > 0),
                  );
                  if (hasText && firstContentMs === null) {
                    firstContentMs = Math.round(performance.now() - t0);
                  }
                }
              }
            } catch {
              // Ignore malformed partial SSE line
            }
          }

          if (sseError) break;
          if (hasChoiceOrDone && firstContentMs !== null && hasResponseId) {
            break;
          }
        }
      } finally {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancel error
        }
      }

      const elapsedMs = Math.round(performance.now() - t0);
      if (sseError) {
        return {
          ok: false,
          ttftMs: null,
          elapsedMs,
          hasResponseId,
          errorPreview: sseError,
          reason: "api_error_body",
        };
      }
      if (!hasChoiceOrDone && !hasResponseId) {
        return {
          ok: false,
          ttftMs: null,
          elapsedMs,
          hasResponseId: false,
          errorPreview: "空流或非标准 SSE 响应",
          reason: "invalid_response",
        };
      }
      return {
        ok: true,
        ttftMs: firstContentMs ?? firstChunkMs ?? elapsedMs,
        elapsedMs,
        hasResponseId,
        errorPreview: "",
        reason: "ok",
      };
    }

    const rawText = (await resp.text()).slice(0, 16384);
    const elapsedMs = Math.round(performance.now() - t0);

    // Handle proxies that return SSE data: lines without text/event-stream Content-Type
    if (/^\s*data:\s*/m.test(rawText)) {
      let hasResponseId = false;
      let hasChoiceOrDone = false;
      let sseError = "";
      for (const rawLine of rawText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        if (payload === "[DONE]") {
          hasChoiceOrDone = true;
          continue;
        }
        try {
          const obj = JSON.parse(payload);
          if (obj && typeof obj === "object") {
            if (obj.error) {
              sseError = redactSecretText(
                typeof obj.error === "string"
                  ? obj.error
                  : obj.error.message || JSON.stringify(obj.error),
              );
              break;
            }
            if (typeof obj.id === "string" && obj.id.trim().length > 0) hasResponseId = true;
            if (Array.isArray(obj.choices) && obj.choices.length > 0) hasChoiceOrDone = true;
          }
        } catch {
          // Ignore malformed line
        }
      }
      if (sseError) {
        return {
          ok: false,
          ttftMs: null,
          elapsedMs,
          hasResponseId,
          errorPreview: sseError,
          reason: "api_error_body",
        };
      }
      if (hasChoiceOrDone || hasResponseId) {
        return {
          ok: true,
          ttftMs: elapsedMs,
          elapsedMs,
          hasResponseId,
          errorPreview: "",
          reason: "ok",
        };
      }
    }

    let doc = null;
    try {
      doc = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        ttftMs: null,
        elapsedMs,
        hasResponseId: false,
        errorPreview: redactSecretText(rawText) || "非 JSON 响应（可能被登录页或人机盾拦截）",
        reason: "invalid_response",
      };
    }

    if (!doc || typeof doc !== "object") {
      return {
        ok: false,
        ttftMs: null,
        elapsedMs,
        hasResponseId: false,
        errorPreview: "响应体为空",
        reason: "invalid_response",
      };
    }
    if (doc.error) {
      return {
        ok: false,
        ttftMs: null,
        elapsedMs,
        hasResponseId: false,
        errorPreview: redactSecretText(
          typeof doc.error === "string" ? doc.error : doc.error.message || JSON.stringify(doc.error),
        ),
        reason: "api_error_body",
      };
    }

    const hasResponseId = typeof doc.id === "string" && doc.id.trim().length > 0;
    const hasChoices = Array.isArray(doc.choices) && doc.choices.length > 0;
    if (!hasResponseId && !hasChoices) {
      return {
        ok: false,
        ttftMs: null,
        elapsedMs,
        hasResponseId: false,
        errorPreview: "缺少 choices 或 response id",
        reason: "invalid_response",
      };
    }
    return {
      ok: true,
      ttftMs: elapsedMs,
      elapsedMs,
      hasResponseId,
      errorPreview: "",
      reason: "ok",
    };
  }

  async function performZeroCostFreeProbe(msg) {
    const domain = window.location.hostname;
    const [statusData, selfData, groupsData, modelsData, pricingDoc, uptimeData] = await Promise.all([
      safeSameOriginJson("/api/status"),
      safeSameOriginJson("/api/user/self"),
      safeSameOriginJson("/api/user/self/groups"),
      safeSameOriginJson("/api/user/models"),
      safeSameOriginRawJson("/api/pricing", 6500),
      safeSameOriginJson("/api/uptime/status"),
    ]);

    const st = statusData && typeof statusData === "object" ? statusData : {};
    const me = selfData && typeof selfData === "object" ? selfData : null;
    if (me && (me.id !== undefined && me.id !== null)) {
      cachedNewApiUserId = String(me.id);
    }
    const price = toFiniteNum(st.price);
    const usdExchangeRate = toFiniteNum(st.usd_exchange_rate);
    const quotaDisplayType = String(st.quota_display_type || "").trim().toUpperCase();
    const uptimeMonitorCount = countUptimeMonitors(uptimeData);
    const stationFingerprint = buildStationFingerprint(
      st,
      price,
      usdExchangeRate,
      quotaDisplayType,
      uptimeMonitorCount,
    );

    if (!me) {
      return {
        ok: false,
        loggedIn: false,
        domain,
        stationFingerprint,
        reason: "not_logged_in",
      };
    }

    const { entries, freeModels, defaultGroup, groupRatioMap } = evaluateFreeModels({
      me,
      groupsData,
      modelsData,
      pricingDoc,
    });

    const preferredModel =
      msg && typeof msg.preferredModel === "string" ? msg.preferredModel.trim() : "";
    let chatEntries = entries.filter((e) => e.isChatCandidate);
    if (preferredModel) {
      chatEntries = chatEntries.filter((e) => e.modelName === preferredModel);
    }

    if (chatEntries.length === 0) {
      return {
        ok: false,
        loggedIn: true,
        domain,
        freeModels,
        stationFingerprint,
        reason: "no_free_model",
      };
    }

    let tokenDoc = await safeSameOriginRawJson("/api/token/?p=0&size=10", 5000);
    if (!tokenDoc) {
      tokenDoc = await safeSameOriginRawJson("/api/token/?p=0&size=5", 5000);
    }
    const tokenList = extractTokenList(tokenDoc);
    const { pair, hadMaskedTokenOnly } = pickTokenAndFreeModel(
      tokenList,
      chatEntries,
      defaultGroup,
      groupRatioMap,
    );

    // Wipe any other raw key strings from local tokenList immediately before network I/O
    for (const t of tokenList) {
      if (t && typeof t === "object" && "key" in t) t.key = "";
    }

    if (!pair) {
      return {
        ok: false,
        loggedIn: true,
        domain,
        freeModels,
        stationFingerprint,
        ...(hadMaskedTokenOnly
          ? { errorPreview: "站点令牌列表未返回完整明文密钥，请手工复制测试" }
          : {}),
        reason: "no_active_token",
      };
    }

    const chosenModel = pair.entry.modelName;
    let ephemeralKey = pair.token.rawKey.startsWith("sk-")
      ? pair.token.rawKey
      : `sk-${pair.token.rawKey}`;
    pair.token.rawKey = "";

    const t0 = performance.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);

    try {
      const resp = await fetch(`${window.location.origin}/v1/chat/completions`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ephemeralKey}`,
        },
        body: JSON.stringify({
          model: chosenModel,
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 4,
          stream: true,
        }),
        signal: ctrl.signal,
      });

      const httpStatus = resp.status;
      if (!resp.ok) {
        const errText = (await resp.text().catch(() => "")).slice(0, 500);
        const elapsedMs = Math.round(performance.now() - t0);
        return {
          ok: false,
          loggedIn: true,
          domain,
          modelUsed: chosenModel,
          httpStatus,
          ttftMs: null,
          elapsedMs,
          hasResponseId: false,
          freeModels,
          stationFingerprint,
          errorPreview: redactSecretText(errText) || `HTTP ${httpStatus}`,
          reason: "http_error",
        };
      }

      const parsed = await readChatCompletionProbeResponse(resp, t0);
      return {
        ok: parsed.ok,
        loggedIn: true,
        domain,
        modelUsed: chosenModel,
        httpStatus,
        ttftMs: parsed.ttftMs,
        elapsedMs: parsed.elapsedMs,
        hasResponseId: parsed.hasResponseId,
        freeModels,
        stationFingerprint,
        ...(parsed.errorPreview ? { errorPreview: parsed.errorPreview } : {}),
        reason: parsed.reason,
      };
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - t0);
      const isAbort = err && typeof err === "object" && err.name === "AbortError";
      return {
        ok: false,
        loggedIn: true,
        domain,
        modelUsed: chosenModel,
        httpStatus: 0,
        ttftMs: null,
        elapsedMs,
        hasResponseId: false,
        freeModels,
        stationFingerprint,
        errorPreview: isAbort ? "请求超时 (>15s)" : redactSecretText(err && err.message ? err.message : "网络请求失败"),
        reason: isAbort ? "timeout" : "network_error",
      };
    } finally {
      clearTimeout(timer);
      ephemeralKey = "";
    }
  }

  function normalizeFullApiKey(raw) {
    const clean = typeof raw === "string" ? raw.trim() : "";
    if (!clean) return "";
    if (/\*|•|\.\.\./.test(clean)) return "";
    return clean.startsWith("sk-") ? clean : `sk-${clean}`;
  }

  function normalizeStoredBearerToken(raw) {
    if (typeof raw !== "string") return "";
    let s = raw.trim();
    if (!s) return "";
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      s = s.slice(1, -1).trim();
    }
    if (/^Bearer\s+/i.test(s)) {
      s = s.replace(/^Bearer\s+/i, "").trim();
    }
    if (s.length < 16 || s.length > 4096 || /\s/.test(s)) return "";
    return s;
  }

  function extractTokenFromParsedObj(obj, depth = 0) {
    if (!obj || typeof obj !== "object" || depth > 3) return "";
    const directKeys = ["access_token", "accessToken", "token", "sub2api_token", "auth_token", "authToken", "jwt"];
    for (const k of directKeys) {
      if (typeof obj[k] === "string") {
        const tok = normalizeStoredBearerToken(obj[k]);
        if (tok) return tok;
      }
    }
    const nestedKeys = ["state", "data", "auth", "user", "session"];
    for (const k of nestedKeys) {
      if (obj[k] && typeof obj[k] === "object") {
        const found = extractTokenFromParsedObj(obj[k], depth + 1);
        if (found) return found;
      }
    }
    return "";
  }

  // Strictly same-origin read-only lookup for Sub2API JWT Bearer tokens in volatile
  // browser storage; never persisted and never sent outside window.location.origin.
  function getStoredSub2ApiAuthToken() {
    const directKeys = [
      "access_token",
      "token",
      "sub2api_token",
      "auth_token",
      "authToken",
      "accessToken",
      "jwt_token",
      "sub2api_access_token",
    ];
    const jsonKeys = ["auth", "sub2api_auth", "auth-storage", "pinia-auth", "persist:auth", "user"];
    const stores = [];
    try {
      if (window.localStorage) stores.push(window.localStorage);
    } catch {
      // Storage blocked
    }
    try {
      if (window.sessionStorage) stores.push(window.sessionStorage);
    } catch {
      // Storage blocked
    }

    for (const store of stores) {
      for (const key of directKeys) {
        try {
          const raw = store.getItem(key);
          if (!raw) continue;
          const direct = normalizeStoredBearerToken(raw);
          if (direct) return direct;
          if (raw.trim().startsWith("{")) {
            const parsed = JSON.parse(raw);
            const nested = extractTokenFromParsedObj(parsed);
            if (nested) return nested;
          }
        } catch {
          // Ignore individual key read/parse errors
        }
      }
      for (const key of jsonKeys) {
        try {
          const raw = store.getItem(key);
          if (!raw || !raw.trim().startsWith("{")) continue;
          const parsed = JSON.parse(raw);
          const nested = extractTokenFromParsedObj(parsed);
          if (nested) return nested;
        } catch {
          // Ignore JSON parse errors
        }
      }
    }
    return "";
  }

  function formatBearerHeader(raw) {
    const tok = normalizeStoredBearerToken(raw);
    return tok ? `Bearer ${tok}` : "";
  }

  function isSub2ApiEnvelopeError(doc) {
    if (!doc || typeof doc !== "object") return true;
    if (doc.success === false) return true;
    if (typeof doc.code === "number" && doc.code !== 0 && doc.code !== 200) return true;
    return false;
  }

  function extractSub2ApiUserObj(doc) {
    if (!doc || typeof doc !== "object" || isSub2ApiEnvelopeError(doc)) return null;
    const unwrapped = unwrapJsonData(doc);
    const candidate =
      unwrapped && typeof unwrapped === "object" && unwrapped.user && typeof unwrapped.user === "object"
        ? unwrapped.user
        : unwrapped && typeof unwrapped === "object"
          ? unwrapped
          : null;
    if (!candidate || typeof candidate !== "object") return null;
    const hasIdentity =
      (candidate.id !== undefined && candidate.id !== null) ||
      (typeof candidate.email === "string" && candidate.email.trim().length > 0) ||
      (typeof candidate.username === "string" && candidate.username.trim().length > 0) ||
      toFiniteNum(candidate.balance) !== null;
    return hasIdentity ? candidate : null;
  }

  async function fetchSub2ApiMe(passedAuthHeader = "") {
    const passedHdr = formatBearerHeader(passedAuthHeader);
    const storedHdr = formatBearerHeader(getStoredSub2ApiAuthToken());
    const attempts = [];
    if (passedHdr) attempts.push(passedHdr);
    if (storedHdr && storedHdr !== passedHdr) attempts.push(storedHdr);
    if (attempts.length === 0) attempts.push("");

    for (const hdr of attempts) {
      const doc = await safeSameOriginRawJson("/api/v1/auth/me", 5000, "", hdr);
      const userObj = extractSub2ApiUserObj(doc);
      if (userObj) {
        return { me: userObj, authHeader: hdr };
      }
    }
    return null;
  }

  function extractSub2ApiList(doc, preferredKeys = ["items", "list", "keys", "groups", "data"]) {
    if (!doc || typeof doc !== "object" || isSub2ApiEnvelopeError(doc)) return [];
    const unwrapped = unwrapJsonData(doc);
    if (Array.isArray(unwrapped)) return unwrapped;
    if (unwrapped && typeof unwrapped === "object") {
      for (const k of preferredKeys) {
        if (Array.isArray(unwrapped[k])) return unwrapped[k];
      }
    }
    for (const k of preferredKeys) {
      if (Array.isArray(doc[k])) return doc[k];
    }
    return [];
  }

  function normalizeSub2ApiGroups(groupsDoc) {
    const rawList = extractSub2ApiList(groupsDoc, ["items", "groups", "list", "data"]);
    const out = [];
    const seen = new Set();

    if (rawList.length > 0) {
      for (const item of rawList) {
        if (typeof item === "string" && item.trim()) {
          const name = item.trim().slice(0, 48);
          if (seen.has(name)) continue;
          seen.add(name);
          out.push({ id: null, name, ratio: null, desc: "" });
        } else if (item && typeof item === "object") {
          const rawName = item.name || item.group_name || item.slug || item.title || (item.id !== undefined ? String(item.id) : "");
          const name = String(rawName || "").trim().slice(0, 48);
          if (!name || seen.has(name)) continue;
          seen.add(name);
          const id = item.id !== undefined && item.id !== null ? item.id : null;
          const ratio = toFiniteNum(
            item.rate_multiplier !== undefined
              ? item.rate_multiplier
              : item.multiplier !== undefined
                ? item.multiplier
                : item.price_multiplier !== undefined
                  ? item.price_multiplier
                  : item.ratio,
          );
          const descRaw = item.description || item.desc || item.platform || "";
          const desc = typeof descRaw === "string" ? descRaw.trim().slice(0, 60) : "";
          out.push({ id, name, ratio, desc });
        }
        if (out.length >= 24) break;
      }
      return out;
    }

    const unwrapped = unwrapJsonData(groupsDoc);
    if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
      for (const [gName, gVal] of Object.entries(unwrapped)) {
        const name = String(gName || "").trim().slice(0, 48);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const id = gVal && typeof gVal === "object" && gVal.id !== undefined && gVal.id !== null ? gVal.id : null;
        const ratio =
          gVal && typeof gVal === "object"
            ? toFiniteNum(gVal.rate_multiplier ?? gVal.multiplier ?? gVal.ratio)
            : toFiniteNum(gVal);
        const desc =
          gVal && typeof gVal === "object" && typeof (gVal.description || gVal.desc) === "string"
            ? String(gVal.description || gVal.desc).trim().slice(0, 60)
            : "";
        out.push({ id, name, ratio, desc });
        if (out.length >= 24) break;
      }
    }
    return out;
  }

  function normalizeSub2ApiStatus(rawStatus) {
    if (typeof rawStatus === "number" && Number.isFinite(rawStatus)) return rawStatus;
    if (typeof rawStatus === "boolean") return rawStatus ? 1 : 0;
    const s = String(rawStatus || "").trim().toLowerCase();
    if (!s || s === "active" || s === "enabled" || s === "normal" || s === "1" || s === "true") return 1;
    return 0;
  }

  async function tryRevealTokenKey(tokenId, uid, authHeader = "") {
    if (tokenId === undefined || tokenId === null) return "";
    const res = await safeSameOriginPostJson(`/api/token/${encodeURIComponent(String(tokenId))}/key`, {}, 5000, uid, authHeader);
    if (!res.ok || !res.doc) return "";
    const candidate =
      typeof res.doc.data === "string"
        ? res.doc.data
        : res.doc.data && typeof res.doc.data.key === "string"
          ? res.doc.data.key
          : typeof res.doc.key === "string"
            ? res.doc.key
            : "";
    return normalizeFullApiKey(candidate);
  }

  async function performSub2ApiAccountSync(domain, passedAuthHeader) {
    const subAuth = await fetchSub2ApiMe(passedAuthHeader);
    if (!subAuth) {
      return {
        ok: false,
        loggedIn: false,
        domain,
        reason: "not_logged_in",
      };
    }

    const me = subAuth.me;
    const authHdr = subAuth.authHeader;
    const [groupsDoc, keysDoc] = await Promise.all([
      safeSameOriginRawJson("/api/v1/groups/available", 5000, "", authHdr),
      safeSameOriginRawJson("/api/v1/keys?page=1&page_size=30", 6000, "", authHdr),
    ]);

    const groups = normalizeSub2ApiGroups(groupsDoc);
    const groupNameById = new Map();
    for (const g of groups) {
      if (g.id !== null && g.id !== undefined) {
        groupNameById.set(String(g.id), g.name);
      }
    }

    const defaultGroup =
      (typeof me.default_group === "string" && me.default_group.trim()) ||
      (typeof me.group === "string" && me.group.trim()) ||
      (groups[0] && groups[0].name) ||
      "default";

    const balanceVal = toFiniteNum(
      me.balance !== undefined
        ? me.balance
        : me.remain_balance !== undefined
          ? me.remain_balance
          : me.credit !== undefined
            ? me.credit
            : me.quota,
    );
    const currencyRaw = String(me.currency || me.quota_display_type || "").trim().toUpperCase();
    const curPrefix = currencyRaw === "CNY" || currencyRaw === "RMB" ? "¥" : "$";
    const balance = balanceVal !== null ? Math.round(balanceVal * 10000) / 10000 : null;
    const balanceText = balanceVal !== null ? `${curPrefix}${balanceVal.toFixed(2)}` : "";

    const rawKeys = extractSub2ApiList(keysDoc, ["items", "keys", "list", "data"]);
    const tokens = [];
    for (const t of rawKeys.slice(0, 20)) {
      if (!t || typeof t !== "object") continue;
      const tid = t.id !== undefined && t.id !== null ? String(t.id) : "";
      const name =
        typeof t.name === "string" && t.name.trim()
          ? t.name.trim().slice(0, 48)
          : `Key #${tid || tokens.length + 1}`;
      const rawGroup =
        (t.group && typeof t.group === "object" && typeof t.group.name === "string" && t.group.name.trim()) ||
        (typeof t.group_name === "string" && t.group_name.trim()) ||
        (typeof t.group === "string" && t.group.trim()) ||
        (t.group_id !== undefined && t.group_id !== null ? groupNameById.get(String(t.group_id)) || "" : "") ||
        defaultGroup;
      const group = String(rawGroup).slice(0, 48);
      const status = normalizeSub2ApiStatus(t.status);
      const rawKeyStr =
        typeof t.key === "string"
          ? t.key
          : typeof t.api_key === "string"
            ? t.api_key
            : typeof t.token === "string"
              ? t.token
              : "";
      const fullKey = normalizeFullApiKey(rawKeyStr);
      const quotaLimit = toFiniteNum(t.quota_limit ?? t.quota ?? t.remain_quota);
      const unlimitedQuota = t.unlimited_quota === true || quotaLimit === null || quotaLimit <= 0;
      const remainQuotaText = unlimitedQuota ? "无限额" : `${curPrefix}${quotaLimit.toFixed(2)}`;

      tokens.push({
        id: tid,
        name,
        key: fullKey,
        isMasked: !fullKey,
        group,
        status,
        unlimitedQuota,
        remainQuotaText,
      });
    }

    return {
      ok: true,
      loggedIn: true,
      engine: "sub2api",
      domain,
      userId: me.id !== undefined && me.id !== null ? String(me.id) : "",
      username: typeof me.username === "string" ? me.username.trim().slice(0, 64) : "",
      email: typeof me.email === "string" ? me.email.trim().slice(0, 120) : "",
      defaultGroup: defaultGroup.slice(0, 48),
      balance,
      balanceText,
      quotaDisplayType: currencyRaw || "USD",
      groups,
      tokens,
      reason: "ok",
    };
  }

  async function performAccountGroupTokenSync(msg) {
    const domain = window.location.hostname;
    const authHeader = msg && typeof msg.authHeader === "string" ? msg.authHeader.trim() : "";
    const passedUid = msg && typeof msg.newApiUser === "string" ? msg.newApiUser.trim() : "";

    const [statusData, selfData] = await Promise.all([
      safeSameOriginJson("/api/status", 5000),
      safeSameOriginJson("/api/user/self", 5000, passedUid, authHeader),
    ]);

    const st = statusData && typeof statusData === "object" ? statusData : {};
    const me = selfData && typeof selfData === "object" ? selfData : null;
    if (!me) {
      return performSub2ApiAccountSync(domain, authHeader);
    }

    const uid = me.id !== undefined && me.id !== null ? String(me.id) : (passedUid || getStoredNewApiUserId());
    if (uid) cachedNewApiUserId = uid;

    const [groupsData, tokenDoc0, tokenDoc1] = await Promise.all([
      safeSameOriginJson("/api/user/self/groups", 5000, uid, authHeader),
      safeSameOriginRawJson("/api/token/?p=0&size=30", 6000, uid, authHeader),
      safeSameOriginRawJson("/api/token/?p=1&size=30", 6000, uid, authHeader),
    ]);
    const list0 = extractTokenList(tokenDoc0);
    const list1 = extractTokenList(tokenDoc1);
    const rawTokens = list0.length >= list1.length ? list0 : list1;

    const quotaPerUnit = toFiniteNum(st.quota_per_unit) || 500000;
    const quotaDisplayType = String(st.quota_display_type || "").trim().toUpperCase();
    const curPrefix = quotaDisplayType === "CNY" ? "¥" : "$";
    const rawQuota = toFiniteNum(me.quota);
    const balance =
      rawQuota !== null && quotaPerUnit > 0
        ? Math.round((rawQuota / quotaPerUnit) * 10000) / 10000
        : null;
    const balanceText =
      rawQuota !== null && quotaPerUnit > 0
        ? `${curPrefix}${(rawQuota / quotaPerUnit).toFixed(2)}`
        : "";
    const defaultGroup =
      typeof me.group === "string" && me.group.trim() ? me.group.trim().slice(0, 48) : "default";

    const groups = [];
    if (groupsData && typeof groupsData === "object" && !Array.isArray(groupsData)) {
      for (const [gName, gVal] of Object.entries(groupsData)) {
        if (!gName) continue;
        const ratio =
          gVal && typeof gVal === "object"
            ? toFiniteNum(gVal.ratio)
            : toFiniteNum(gVal);
        const desc =
          gVal && typeof gVal === "object" && typeof gVal.desc === "string"
            ? gVal.desc.trim().slice(0, 60)
            : "";
        groups.push({ name: gName.slice(0, 48), ratio, desc });
        if (groups.length >= 24) break;
      }
    }
    if (groups.length === 0 && defaultGroup) {
      groups.push({ name: defaultGroup, ratio: null, desc: "" });
    }

    const revealMasked = Boolean(msg && msg.revealMasked);
    let revealedAttempts = 0;
    const tokens = [];

    for (const t of rawTokens.slice(0, 20)) {
      if (!t || typeof t !== "object") continue;
      const tid = t.id !== undefined && t.id !== null ? String(t.id) : "";
      const name = typeof t.name === "string" && t.name.trim() ? t.name.trim().slice(0, 48) : `令牌 #${tid || tokens.length + 1}`;
      const group = typeof t.group === "string" && t.group.trim() ? t.group.trim().slice(0, 48) : defaultGroup;
      const status = t.status !== undefined ? Number(t.status) : 1;
      const unlimitedQuota = t.unlimited_quota === true;
      const remVal = toFiniteNum(t.remain_quota);
      const remainQuotaText = unlimitedQuota
        ? "无限额"
        : remVal !== null && quotaPerUnit > 0
          ? `${curPrefix}${(remVal / quotaPerUnit).toFixed(2)}`
          : "";

      let fullKey = normalizeFullApiKey(t.key);
      if (!fullKey && revealMasked && tid && status === 1 && revealedAttempts < 5) {
        revealedAttempts += 1;
        fullKey = await tryRevealTokenKey(tid, uid, authHeader);
      }

      tokens.push({
        id: tid,
        name,
        key: fullKey,
        isMasked: !fullKey,
        group,
        status,
        unlimitedQuota,
        remainQuotaText,
      });
    }

    return {
      ok: true,
      loggedIn: true,
      engine: "new-api",
      domain,
      userId: uid,
      username: typeof me.username === "string" ? me.username.trim().slice(0, 64) : "",
      email: typeof me.email === "string" ? me.email.trim().slice(0, 120) : "",
      defaultGroup,
      balance,
      balanceText,
      quotaDisplayType,
      groups,
      tokens,
      reason: "ok",
    };
  }

  function extractKeyAndIdFromCreateDoc(doc) {
    if (!doc || typeof doc !== "object") return { key: "", id: "", obj: null };
    const unwrapped = unwrapJsonData(doc);
    if (typeof unwrapped === "string") {
      return { key: normalizeFullApiKey(unwrapped), id: "", obj: null };
    }
    const obj =
      unwrapped && typeof unwrapped === "object"
        ? unwrapped.item && typeof unwrapped.item === "object"
          ? unwrapped.item
          : unwrapped.token && typeof unwrapped.token === "object"
            ? unwrapped.token
            : unwrapped
        : doc;
    const rawKey =
      (typeof obj.key === "string" && obj.key) ||
      (typeof obj.api_key === "string" && obj.api_key) ||
      (typeof obj.token === "string" && obj.token) ||
      (typeof obj.secret === "string" && obj.secret) ||
      (typeof doc.key === "string" && doc.key) ||
      "";
    const rawId =
      obj.id !== undefined && obj.id !== null
        ? String(obj.id).trim()
        : doc.id !== undefined && doc.id !== null
          ? String(doc.id).trim()
          : "";
    return { key: normalizeFullApiKey(rawKey), id: rawId, obj };
  }

  async function performSub2ApiCreateToken(msg, domain, passedAuthHeader) {
    const subAuth = await fetchSub2ApiMe(passedAuthHeader);
    if (!subAuth) {
      return { ok: false, loggedIn: false, domain, reason: "not_logged_in" };
    }
    const authHdr = subAuth.authHeader;

    const groupsDoc = await safeSameOriginRawJson("/api/v1/groups/available", 5000, "", authHdr);
    const availableGroups = normalizeSub2ApiGroups(groupsDoc);
    const reqGroup = typeof msg.group === "string" ? msg.group.trim().slice(0, 64) : "";

    let matchedGroup = null;
    if (reqGroup) {
      matchedGroup =
        availableGroups.find((g) => g.name === reqGroup) ||
        availableGroups.find((g) => g.name.toLowerCase() === reqGroup.toLowerCase()) ||
        availableGroups.find((g) => g.id !== null && String(g.id) === reqGroup) ||
        null;
    }
    if (!matchedGroup && availableGroups.length > 0 && (!reqGroup || reqGroup.toLowerCase() === "default")) {
      matchedGroup = availableGroups[0];
    }

    const resolvedGroupName = (matchedGroup && matchedGroup.name) || reqGroup || "default";
    let resolvedGroupId = matchedGroup && matchedGroup.id !== null && matchedGroup.id !== undefined ? matchedGroup.id : null;
    if (resolvedGroupId === null && /^\d+$/.test(reqGroup)) {
      resolvedGroupId = Number(reqGroup);
    } else if (typeof resolvedGroupId === "string" && /^\d+$/.test(resolvedGroupId)) {
      resolvedGroupId = Number(resolvedGroupId);
    }

    const name =
      typeof msg.name === "string" && msg.name.trim()
        ? msg.name.trim().slice(0, 48)
        : `rp-${resolvedGroupName.slice(0, 20)}-${Date.now().toString(36).slice(-4)}`;

    const primaryPayload = {
      name,
      ...(resolvedGroupId !== null ? { group_id: resolvedGroupId } : {}),
      ...(resolvedGroupName ? { group: resolvedGroupName } : {}),
    };

    const isSubPostOk = (res) =>
      Boolean(res && res.ok && (!res.doc || !isSub2ApiEnvelopeError(res.doc)));

    let createRes = await safeSameOriginPostJson("/api/v1/keys", primaryPayload, 6500, "", authHdr);
    if (!isSubPostOk(createRes) && (createRes.status === 400 || createRes.status === 422 || (createRes.doc && isSub2ApiEnvelopeError(createRes.doc)))) {
      const fallbackPayload =
        resolvedGroupId !== null
          ? { name, group_id: resolvedGroupId }
          : { name };
      const retryRes = await safeSameOriginPostJson("/api/v1/keys", fallbackPayload, 6500, "", authHdr);
      if (isSubPostOk(retryRes)) {
        createRes = retryRes;
      }
    }

    if (!isSubPostOk(createRes)) {
      const errMsg =
        (createRes.doc && typeof createRes.doc.message === "string" && createRes.doc.message) ||
        (createRes.doc && typeof createRes.doc.error === "string" && createRes.doc.error) ||
        createRes.raw ||
        `HTTP ${createRes.status || 0}`;
      return {
        ok: false,
        loggedIn: true,
        engine: "sub2api",
        domain,
        reason: "create_rejected",
        error: redactSecretText(errMsg),
      };
    }

    const direct = extractKeyAndIdFromCreateDoc(createRes.doc);
    let tid = direct.id;
    let fullKey = direct.key;
    let resolvedName =
      direct.obj && typeof direct.obj.name === "string" && direct.obj.name.trim()
        ? direct.obj.name.trim()
        : name;
    let finalGroup =
      (direct.obj && direct.obj.group && typeof direct.obj.group === "object" && typeof direct.obj.group.name === "string" && direct.obj.group.name.trim()) ||
      (direct.obj && typeof direct.obj.group_name === "string" && direct.obj.group_name.trim()) ||
      (direct.obj && typeof direct.obj.group === "string" && direct.obj.group.trim()) ||
      resolvedGroupName;

    if (!fullKey) {
      const listDoc = await safeSameOriginRawJson("/api/v1/keys?page=1&page_size=10", 6000, "", authHdr);
      const list = extractSub2ApiList(listDoc, ["items", "keys", "list", "data"]);
      const matched =
        (tid ? list.find((t) => t && typeof t === "object" && String(t.id ?? "") === tid) : null) ||
        list.find((t) => t && typeof t === "object" && String(t.name || "").trim() === name) ||
        list[0] ||
        null;
      if (matched) {
        if (!tid && matched.id !== undefined && matched.id !== null) tid = String(matched.id);
        fullKey = normalizeFullApiKey(matched.key || matched.api_key || matched.token || "");
        if (typeof matched.name === "string" && matched.name.trim()) resolvedName = matched.name.trim();
        const mg =
          (matched.group && typeof matched.group === "object" && typeof matched.group.name === "string" && matched.group.name.trim()) ||
          (typeof matched.group_name === "string" && matched.group_name.trim()) ||
          (typeof matched.group === "string" && matched.group.trim());
        if (mg) finalGroup = mg;
      }
    }

    if (!fullKey && tid) {
      const detailDoc = await safeSameOriginRawJson(`/api/v1/keys/${encodeURIComponent(tid)}`, 5000, "", authHdr);
      const fromDetail = extractKeyAndIdFromCreateDoc(detailDoc);
      if (fromDetail.key) fullKey = fromDetail.key;
    }

    return {
      ok: true,
      loggedIn: true,
      engine: "sub2api",
      domain,
      token: {
        id: tid,
        name: resolvedName,
        key: fullKey,
        isMasked: !fullKey,
        group: finalGroup,
        unlimitedQuota: true,
      },
      reason: fullKey ? "ok" : "created_masked",
    };
  }

  async function performCreateToken(msg) {
    const domain = window.location.hostname;
    const authHeader = msg && typeof msg.authHeader === "string" ? msg.authHeader.trim() : "";
    const passedUid = msg && typeof msg.newApiUser === "string" ? msg.newApiUser.trim() : "";
    const selfData = await safeSameOriginJson("/api/user/self", 5000, passedUid, authHeader);
    const me = selfData && typeof selfData === "object" ? selfData : null;
    if (!me) {
      return performSub2ApiCreateToken(msg, domain, authHeader);
    }
    const uid = me.id !== undefined && me.id !== null ? String(me.id) : (passedUid || getStoredNewApiUserId());
    if (uid) cachedNewApiUserId = uid;

    const group =
      typeof msg.group === "string" && msg.group.trim()
        ? msg.group.trim().slice(0, 48)
        : typeof me.group === "string" && me.group.trim()
          ? me.group.trim()
          : "default";
    const name =
      typeof msg.name === "string" && msg.name.trim()
        ? msg.name.trim().slice(0, 48)
        : `rp-${group}-${Date.now().toString(36).slice(-4)}`;
    const unlimitedQuota = msg.unlimitedQuota !== false;
    const remainQuota =
      !unlimitedQuota && typeof msg.remainQuota === "number" && msg.remainQuota > 0
        ? Math.round(msg.remainQuota)
        : 0;

    const payload = {
      name,
      remain_quota: remainQuota,
      expired_time: -1,
      unlimited_quota: unlimitedQuota,
      model_limits_enabled: false,
      model_limits: "",
      allow_ips: "",
      group,
    };

    const createRes = await safeSameOriginPostJson("/api/token/", payload, 6500, uid, authHeader);
    if (!createRes.ok) {
      const errMsg =
        (createRes.doc && typeof createRes.doc.message === "string" && createRes.doc.message) ||
        createRes.raw ||
        `HTTP ${createRes.status || 0}`;
      return {
        ok: false,
        loggedIn: true,
        engine: "new-api",
        domain,
        reason: "create_rejected",
        error: redactSecretText(errMsg),
      };
    }

    // Prefer immediate key/id returned directly by POST /api/token/ to bypass list cache lag
    const direct = extractKeyAndIdFromCreateDoc(createRes.doc);
    if (direct.key) {
      return {
        ok: true,
        loggedIn: true,
        engine: "new-api",
        domain,
        token: {
          id: direct.id,
          name: direct.obj && typeof direct.obj.name === "string" && direct.obj.name.trim() ? direct.obj.name.trim() : name,
          key: direct.key,
          isMasked: false,
          group: direct.obj && typeof direct.obj.group === "string" && direct.obj.group.trim() ? direct.obj.group.trim() : group,
          unlimitedQuota: direct.obj && typeof direct.obj.unlimited_quota === "boolean" ? direct.obj.unlimited_quota : unlimitedQuota,
        },
        reason: "ok",
      };
    }
    if (direct.id) {
      const directRevealed = await tryRevealTokenKey(direct.id, uid, authHeader);
      if (directRevealed) {
        return {
          ok: true,
          loggedIn: true,
          engine: "new-api",
          domain,
          token: {
            id: direct.id,
            name: direct.obj && typeof direct.obj.name === "string" && direct.obj.name.trim() ? direct.obj.name.trim() : name,
            key: directRevealed,
            isMasked: false,
            group: direct.obj && typeof direct.obj.group === "string" && direct.obj.group.trim() ? direct.obj.group.trim() : group,
            unlimitedQuota: direct.obj && typeof direct.obj.unlimited_quota === "boolean" ? direct.obj.unlimited_quota : unlimitedQuota,
          },
          reason: "ok",
        };
      }
    }

    // Re-read latest tokens (both p=0 and p=1 for compatibility across New-API versions)
    const [td0, td1] = await Promise.all([
      safeSameOriginRawJson("/api/token/?p=0&size=8", 6000, uid, authHeader),
      safeSameOriginRawJson("/api/token/?p=1&size=8", 6000, uid, authHeader),
    ]);
    const list0 = extractTokenList(td0);
    const list1 = extractTokenList(td1);
    const list = list0.length >= list1.length ? list0 : list1;
    const matched =
      (direct.id ? list.find((t) => t && typeof t === "object" && String(t.id ?? "") === direct.id) : null) ||
      list.find((t) => t && typeof t === "object" && String(t.name || "").trim() === name) ||
      list[0] ||
      null;

    if (!matched) {
      return {
        ok: true,
        loggedIn: true,
        engine: "new-api",
        domain,
        token: { id: direct.id, name, key: "", isMasked: true, group, unlimitedQuota },
        reason: "created_no_list",
      };
    }

    const tid = matched.id !== undefined && matched.id !== null ? String(matched.id) : direct.id;
    let fullKey = normalizeFullApiKey(matched.key);
    if (!fullKey && tid) {
      fullKey = await tryRevealTokenKey(tid, uid, authHeader);
    }

    return {
      ok: true,
      loggedIn: true,
      engine: "new-api",
      domain,
      token: {
        id: tid,
        name: typeof matched.name === "string" && matched.name.trim() ? matched.name.trim() : name,
        key: fullKey,
        isMasked: !fullKey,
        group: typeof matched.group === "string" && matched.group.trim() ? matched.group.trim() : group,
        unlimitedQuota: matched.unlimited_quota === true,
      },
      reason: "ok",
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Verified Context Activation & Autofill / Session-Inspect Command Listener
  //    (strict location.origin === msg.targetOrigin; zero listeners on normal tabs)
  // ---------------------------------------------------------------------------

  async function tryHydrateNewApiSession() {
    try {
      // Skip if SPA already has localStorage.user OR we already hydrated in this iframe session
      if (getStoredNewApiUserId()) return;
      if (window.sessionStorage && window.sessionStorage.getItem("rp_session_hydrated_v1") === "1") return;

      let selfDoc = await safeSameOriginRawJson("/api/user/self", 4500);
      let userObj = selfDoc && selfDoc.data && typeof selfDoc.data === "object" ? selfDoc.data : null;

      // New API v0.9+/v1.0 uses HttpOnly new_api_refresh (path=/api/user/auth) to mint a live session
      if (!userObj || (!userObj.id && !userObj.username)) {
        try {
          const refResp = await fetch(`${window.location.origin}/api/user/auth/refresh`, {
            method: "POST",
            credentials: "include",
            headers: { Accept: "application/json", "Content-Type": "application/json" },
            body: "{}",
          });
          if (refResp.ok) {
            const refDoc = await refResp.json().catch(() => null);
            const accessToken =
              refDoc && refDoc.data && typeof refDoc.data.access_token === "string"
                ? refDoc.data.access_token.trim()
                : "";
            if (refDoc && refDoc.data && refDoc.data.user && typeof refDoc.data.user === "object") {
              userObj = refDoc.data.user;
            } else {
              const authHdr = accessToken ? `Bearer ${accessToken}` : "";
              selfDoc = await safeSameOriginRawJson("/api/user/self", 4500, "", authHdr);
              userObj = selfDoc && selfDoc.data && typeof selfDoc.data === "object" ? selfDoc.data : null;
            }
          }
        } catch {
          // ignore refresh errors on non-New-API sites
        }
      }

      if (!userObj || (!userObj.id && !userObj.username)) return;

      try {
        window.localStorage.setItem("user", JSON.stringify(userObj));
        if (userObj.id !== undefined && userObj.id !== null) {
          cachedNewApiUserId = String(userObj.id).trim();
        }
        if (window.sessionStorage) {
          window.sessionStorage.setItem("rp_session_hydrated_v1", "1");
        }
      } catch {
        return;
      }

      const p = (window.location.pathname || "/").toLowerCase();
      if (p === "/" || p === "/login" || p === "/register" || p === "/signin" || p.startsWith("/auth")) {
        window.location.replace(`${window.location.origin}/console`);
      } else {
        window.location.reload();
      }
    } catch {
      // never break page rendering
    }
  }

  let companionActivated = false;

  function activateCompanion() {
    if (companionActivated) return;
    companionActivated = true;

    enablePassiveKeyCapture();
    void tryHydrateNewApiSession();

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

      if (msg.type === "RELAYPRICE_DO_FREE_PROBE") {
        if (typeof msg.targetOrigin !== "string" || window.location.origin !== msg.targetOrigin) {
          return false;
        }
        performZeroCostFreeProbe(msg)
          .then((result) => sendResponse(result))
          .catch(() =>
            sendResponse({
              ok: false,
              loggedIn: false,
              domain: window.location.hostname,
              reason: "probe_error",
            }),
          );
        return true;
      }

      if (msg.type === "RELAYPRICE_DO_SYNC_ACCOUNT") {
        if (typeof msg.targetOrigin !== "string" || window.location.origin !== msg.targetOrigin) {
          return false;
        }
        performAccountGroupTokenSync(msg)
          .then((result) => sendResponse(result))
          .catch(() =>
            sendResponse({
              ok: false,
              loggedIn: false,
              domain: window.location.hostname,
              reason: "sync_error",
            }),
          );
        return true;
      }

      if (msg.type === "RELAYPRICE_DO_CREATE_TOKEN") {
        if (typeof msg.targetOrigin !== "string" || window.location.origin !== msg.targetOrigin) {
          return false;
        }
        performCreateToken(msg)
          .then((result) => sendResponse(result))
          .catch(() =>
            sendResponse({
              ok: false,
              loggedIn: false,
              domain: window.location.hostname,
              reason: "create_error",
            }),
          );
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

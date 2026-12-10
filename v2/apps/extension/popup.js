(() => {
  const manifest = chrome.runtime.getManifest();
  const version = (manifest && manifest.version) || "1.2.0";
  const VERSION_CHECK_URL = "https://agentied.work/downloads/companion-version.json";
  const DEFAULT_DOWNLOAD_URL = "https://agentied.work/downloads/relayprice-companion-ext.zip";

  const versionBadge = document.getElementById("version-badge");
  const statusCard = document.getElementById("status-card");
  const statusText = document.getElementById("status-text");
  const updateCard = document.getElementById("update-card");
  const updateText = document.getElementById("update-text");
  const checkUpdateBtn = document.getElementById("check-update-btn");
  const reloadExtBtn = document.getElementById("reload-ext-btn");
  const openWorkbenchBtn = document.getElementById("open-workbench-btn");
  const openHomeBtn = document.getElementById("open-home-btn");
  const openAltBtn = document.getElementById("open-alt-btn");

  let latestDownloadUrl = DEFAULT_DOWNLOAD_URL;

  if (versionBadge) {
    versionBadge.textContent = `v${version}`;
  }
  if (statusText) {
    statusText.textContent = `RelayPrice 4窗伴侣 v${version} 运行中`;
  }

  function isNewerVersion(remoteVer, localVer) {
    const a = String(remoteVer || "").trim().split(".").map((n) => parseInt(n, 10) || 0);
    const b = String(localVer || "").trim().split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
      const av = a[i] || 0;
      const bv = b[i] || 0;
      if (av !== bv) return av > bv;
    }
    return false;
  }

  // Verify the scoped declarativeNetRequest ruleset is enabled
  if (
    chrome.declarativeNetRequest &&
    typeof chrome.declarativeNetRequest.getEnabledRulesets === "function"
  ) {
    chrome.declarativeNetRequest.getEnabledRulesets((rulesets) => {
      if (chrome.runtime.lastError || !Array.isArray(rulesets)) return;
      const active = rulesets.includes("relayprice_subframe_headers");
      if (!active && statusCard && statusText) {
        statusCard.classList.add("warn");
        statusText.textContent = `RelayPrice 4窗伴侣 v${version} 规则未激活`;
      }
    });
  }

  function openUrl(url) {
    if (chrome.tabs && typeof chrome.tabs.create === "function") {
      chrome.tabs.create({ url });
      window.close();
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  async function checkForUpdates() {
    if (!updateText || !updateCard) return;
    updateCard.classList.remove("has-update");
    updateText.textContent = "正在检查线上版本…";
    try {
      const res = await fetch(`${VERSION_CHECK_URL}?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const remoteVer = typeof data.version === "string" ? data.version.trim() : "";
      if (typeof data.downloadUrl === "string" && data.downloadUrl.startsWith("https://")) {
        latestDownloadUrl = data.downloadUrl;
      }
      if (remoteVer && isNewerVersion(remoteVer, version)) {
        updateCard.classList.add("has-update");
        updateText.textContent = `发现新版 v${remoteVer}（当前 v${version}）`;
        if (checkUpdateBtn) {
          checkUpdateBtn.textContent = "下载新版";
          checkUpdateBtn.classList.add("primary");
          checkUpdateBtn.onclick = () => openUrl(latestDownloadUrl);
        }
      } else {
        updateText.textContent = `已是最新版 v${version}`;
        if (checkUpdateBtn) {
          checkUpdateBtn.textContent = "检查";
          checkUpdateBtn.classList.remove("primary");
          checkUpdateBtn.onclick = () => void checkForUpdates();
        }
      }
    } catch {
      updateText.textContent = `当前 v${version}（离线或网络波动）`;
    }
  }

  if (checkUpdateBtn) {
    checkUpdateBtn.onclick = () => void checkForUpdates();
  }

  if (reloadExtBtn) {
    reloadExtBtn.addEventListener("click", () => {
      if (chrome.runtime && typeof chrome.runtime.reload === "function") {
        chrome.runtime.reload();
      }
    });
  }

  if (openWorkbenchBtn) {
    openWorkbenchBtn.addEventListener("click", () => {
      openUrl("https://agentied.work/verify");
    });
  }

  if (openHomeBtn) {
    openHomeBtn.addEventListener("click", () => {
      openUrl("https://agentied.work/");
    });
  }

  if (openAltBtn) {
    openAltBtn.addEventListener("click", () => {
      openUrl("https://relay-price-v2.pages.dev/verify");
    });
  }

  void checkForUpdates();
})();

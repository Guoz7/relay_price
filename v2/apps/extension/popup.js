(() => {
  const manifest = chrome.runtime.getManifest();
  const version = (manifest && manifest.version) || "1.0.0";

  const versionBadge = document.getElementById("version-badge");
  const statusCard = document.getElementById("status-card");
  const statusText = document.getElementById("status-text");
  const openWorkbenchBtn = document.getElementById("open-workbench-btn");
  const openHomeBtn = document.getElementById("open-home-btn");
  const openAltBtn = document.getElementById("open-alt-btn");

  if (versionBadge) {
    versionBadge.textContent = `v${version}`;
  }
  if (statusText) {
    statusText.textContent = `RelayPrice 4窗伴侣 v${version} 运行中`;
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

  if (openWorkbenchBtn) {
    openWorkbenchBtn.addEventListener("click", () => {
      openUrl("https://relay-price-v2.pages.dev/verify");
    });
  }

  if (openHomeBtn) {
    openHomeBtn.addEventListener("click", () => {
      openUrl("https://relay-price-v2.pages.dev/");
    });
  }

  if (openAltBtn) {
    openAltBtn.addEventListener("click", () => {
      openUrl("https://agentied.work/verify");
    });
  }
})();

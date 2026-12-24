const analyticsOrigin = document.querySelector('meta[name="guide-analytics-origin"]').content;

if (analyticsOrigin && location.origin === "https://aipc.tk3.biz") {
  const analyticsControls = document.querySelector("#guide-analytics");
  const analyticsToggle = analyticsControls.querySelector("button");
  const consentKey = "aipc-guide-analytics-v1";
  let analyticsFrame;

  function hasAnalyticsConsent() {
    try {
      return Boolean(localStorage.getItem(consentKey));
    } catch {
      return false;
    }
  }

  function updateGuideAnalytics(enabled) {
    analyticsToggle.textContent = enabled ? analyticsToggle.dataset.disable : analyticsToggle.dataset.enable;
    if (enabled && !analyticsFrame) {
      const language = document.documentElement.lang === "en" ? "en" : "ja";
      analyticsFrame = document.createElement("iframe");
      analyticsFrame.src = `${analyticsOrigin}/guides/metrics.html#${language}`;
      analyticsFrame.setAttribute("sandbox", "allow-scripts allow-same-origin");
      analyticsFrame.referrerPolicy = "no-referrer";
      analyticsFrame.title = analyticsToggle.dataset.frameTitle;
      analyticsFrame.hidden = true;
      analyticsControls.append(analyticsFrame);
    } else if (!enabled && analyticsFrame) {
      analyticsFrame.remove();
      analyticsFrame = null;
    }
  }

  analyticsToggle.addEventListener("click", () => {
    const enabled = !analyticsFrame;
    try {
      if (enabled) localStorage.setItem(consentKey, new Date().toISOString());
      else localStorage.removeItem(consentKey);
    } catch {
      // The setting still applies to the current page when storage is disabled.
    }
    updateGuideAnalytics(enabled);
  });

  window.addEventListener("storage", ({ key }) => {
    if (key === consentKey || key === null) updateGuideAnalytics(hasAnalyticsConsent());
  });
  window.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) updateGuideAnalytics(hasAnalyticsConsent());
  });

  updateGuideAnalytics(hasAnalyticsConsent());
  analyticsControls.hidden = false;
}

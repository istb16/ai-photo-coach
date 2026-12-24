// Only the consented guide embed starts the container.
const permittedMetricsOrigin = document.querySelector('meta[name="guide-analytics-origin"]').content;
if (location.origin === permittedMetricsOrigin && window.parent !== window && ["#ja", "#en"].includes(location.hash)) {
  const locale = location.hash.slice(1);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() {
    window.dataLayer.push(arguments);
  };
  window.gtag("consent", "default", {
    analytics_storage: "denied",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
  window.gtag("set", {
    page_location: `https://aipc.tk3.biz/guides/${locale}.html`,
    page_referrer: "",
    language: locale,
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  window.gtag("js", new Date());
  window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
  window.gtag("config", "G-32X548Y7L2", { send_page_view: false });
  window.gtag("event", "page_view", { send_to: "G-32X548Y7L2" });

  const container = document.createElement("script");
  container.async = true;
  container.referrerPolicy = "no-referrer";
  container.src = "https://www.googletagmanager.com/gtm.js?id=GTM-N58XT89Z";
  document.head.append(container);
}

// Drop-in tagged-link visit beacon for roshansahani.dev & demo pages.
// Supports cross-day visitor memory (`dm_vid` in localStorage), timezone context,
// and self-visit mute (`?dm_ignore=1` once to ignore your own browser).
(() => {
  try {
    const qs = new URLSearchParams(location.search);
    if (qs.get("dm_ignore") === "1") { localStorage.setItem("dm_ignore", "1"); return; }
    if (qs.get("dm_ignore") === "0") localStorage.removeItem("dm_ignore");
    if (localStorage.getItem("dm_ignore") === "1") return;
    const urlRef = qs.get("ref");
    if (urlRef) {
      sessionStorage.setItem("dm_ref", urlRef);
      localStorage.setItem("dm_ref", urlRef);
    }
    const ref = urlRef || localStorage.getItem("dm_ref");
    if (!ref) return;
    const sid = sessionStorage.getItem("dm_sid") || (sessionStorage.setItem("dm_sid", crypto.randomUUID()), sessionStorage.getItem("dm_sid"));
    const vid = localStorage.getItem("dm_vid") || (localStorage.setItem("dm_vid", crypto.randomUUID()), localStorage.getItem("dm_vid"));
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    fetch("https://YOUR_INGEST_URL.lambda-url.us-east-1.on.aws/webhooks/visit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      keepalive: true,
      body: JSON.stringify({ ref, path: location.pathname, referrer: document.referrer, sessionId: sid, visitorId: vid, action: "visit", timezone }),
    }).catch(() => {});
  } catch {}
})();

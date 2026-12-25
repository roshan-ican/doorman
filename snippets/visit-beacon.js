// Drop-in 5-line tagged-link visit beacon for roshansahani.dev & demo pages.
// Fires a background POST ONLY when ?ref=<tag> is present in the URL.
(() => {
  const ref = new URLSearchParams(location.search).get("ref");
  if (!ref) return;
  const sid = sessionStorage.getItem("dm_sid") || (sessionStorage.setItem("dm_sid", crypto.randomUUID()), sessionStorage.getItem("dm_sid"));
  fetch("https://YOUR_INGEST_URL.lambda-url.us-east-1.on.aws/webhooks/visit", {
    method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
    body: JSON.stringify({ ref, path: location.pathname, referrer: document.referrer, sessionId: sid }),
  }).catch(() => {});
})();

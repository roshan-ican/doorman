import { randomUUID } from "node:crypto";
import { computeHmacSha256 } from "../src/lib/security.js";

function env(name: string): string {
  const val = process.env[name];
  if (!val) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return val.replace(/\/+$/, "");
}

async function main() {
  const ingestUrl = env("DOORMAN_INGEST_URL");
  const controlUrl = env("DOORMAN_CONTROL_URL");
  const webhookSecret = env("DOORMAN_WEBHOOK_SECRET");
  const controlApiKey = env("DOORMAN_CONTROL_API_KEY");

  const eventId = `live_${randomUUID().slice(0, 8)}`;
  const body = JSON.stringify({
    source: "live-verify",
    eventId,
    type: "deployment.verified",
    payload: { email: "test@example.com", ok: true },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `sha256=${computeHmacSha256(webhookSecret, body, ts)}`;

  console.log("1. Checking GET /health...");
  const health = await fetch(`${ingestUrl}/health`);
  console.log("   Status:", health.status, await health.text());

  console.log("2. Sending valid signed webhook...");
  const valid = await fetch(`${ingestUrl}/webhooks/ingest`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-doorman-signature": sig,
      "x-doorman-timestamp": ts,
    },
    body,
  });
  console.log("   Status:", valid.status, await valid.text());

  console.log("3. Replaying duplicate webhook (expect deduplicated=true, zero second alert)...");
  const replay = await fetch(`${ingestUrl}/webhooks/ingest`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-doorman-signature": sig,
      "x-doorman-timestamp": ts,
    },
    body,
  });
  console.log("   Status:", replay.status, await replay.text());

  console.log("4. Sending forged signature (expect 401)...");
  const forged = await fetch(`${ingestUrl}/webhooks/ingest`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-doorman-signature": `sha256=${"0".repeat(64)}`,
    },
    body,
  });
  console.log("   Status:", forged.status, await forged.text());

  console.log("5. Testing ?ref=test visit beacon (real, refresh debounce, LinkedInBot)...");
  const sessionId = `sess_${randomUUID().slice(0, 8)}`;
  const visitPayload = JSON.stringify({ ref: "test", path: "/", sessionId });
  const vReal = await fetch(`${ingestUrl}/webhooks/visit`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0" },
    body: visitPayload,
  });
  const vDebounce = await fetch(`${ingestUrl}/webhooks/visit`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0" },
    body: visitPayload,
  });
  const vBot = await fetch(`${ingestUrl}/webhooks/visit`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "LinkedInBot/1.0" },
    body: visitPayload,
  });
  console.log("   Real:", vReal.status, await vReal.text());
  console.log("   Refresh:", vDebounce.status, await vDebounce.text());
  console.log("   Bot:", vBot.status, await vBot.text());

  console.log("6. Verifying Control Function URL auth boundary...");
  const unauth = await fetch(`${controlUrl}/inbox`);
  const auth = await fetch(`${controlUrl}/inbox?limit=5`, {
    headers: { "x-api-key": controlApiKey },
  });
  console.log("   Unauth /inbox (expect 401):", unauth.status);
  console.log("   Auth /inbox (expect 200):", auth.status, await auth.text());

  console.log("7. Verifying tracked redirect link (/links + GET /r/verify-github?ref=live)...");
  const linkRes = await fetch(`${controlUrl}/links`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": controlApiKey },
    body: JSON.stringify({
      slug: "verify-github",
      targetUrl: "https://github.com/roshan-ican",
      label: "Verify GitHub",
    }),
  });
  console.log("   POST /links:", linkRes.status, await linkRes.text());

  const redirRes = await fetch(`${ingestUrl}/r/verify-github?ref=live`, {
    redirect: "manual",
    headers: { "user-agent": "Mozilla/5.0" },
  });
  console.log(
    "   GET /r/verify-github?ref=live (expect 302):",
    redirRes.status,
    "->",
    redirRes.headers.get("location"),
  );

  await fetch(`${controlUrl}/links/verify-github`, {
    method: "DELETE",
    headers: { "x-api-key": controlApiKey },
  });

  console.log(
    "\nLive verification complete! Check Telegram for 3 alerts (1 webhook + 1 visit + 1 redirect) and CloudWatch Logs for redacted JSON.",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

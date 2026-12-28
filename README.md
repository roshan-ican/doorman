# Doorman — AWS Webhook Reliability Gateway

**Doorman** is a lightweight, serverless **TypeScript + AWS CDK** webhook reliability gateway designed to run inside the **AWS Always Free tier ($0–$0.50/month)**.

It provides HMAC-SHA256 signature verification, strict Zod schema validation, **two-stage end-to-end idempotency**, explicit **SQS DLQ poison-message quarantine**, partial-batch retries, structured JSON logging with automatic **PII/secret redaction**, and a debounced `?ref=` tagged-link visit beacon.

---

## Architecture

```mermaid
flowchart LR
  Ext["External Webhooks\n(HMAC-SHA256)"] -->|POST /webhooks/ingest| Ingest
  Site["Web App / Portfolio\n(?ref=tag beacon)"] -->|POST /webhooks/visit| Ingest

  subgraph AWS["AWS Serverless ($0–$0.50/mo)"]
    Ingest["Ingest Lambda\n(Public Function URL\nConcurrency: 3)"]
    DDB[("DynamoDB\ndoorman-events\n(On-Demand + TTL)")]
    SQS["SQS Main Queue"]
    DLQ["SQS DLQ\n(maxReceiveCount: 3)"]
    Proc["Processor Lambda\n(ReportBatchItemFailures\nConcurrency: 3)"]
    Ctrl["Control Lambda\n(API-Key Function URL\nConcurrency: 2)"]
    Sched["Scheduler Lambda\n(EventBridge 5m / 1h\nConcurrency: 1)"]
    SSM["SSM Parameter Store\n(Standard / Free)"]
  end

  Ingest -->|"Stage 1 Claim\n(or Visit Debounce)"| DDB
  Ingest -->|Enqueue| SQS
  SQS --> Proc
  Proc -->|Poison Payload| DLQ
  SQS -.->|"After 3 Retries"| DLQ
  Proc -->|"Stage 2 Alert Guard\n+ Store Inbox"| DDB
  Proc -->|Single Alert| TG["Telegram Bot API"]
  Sched --> DDB
  Sched --> TG
  Client["Control Client"] -->|"x-api-key\nGET /inbox, POST /followups"| Ctrl
  Ctrl --> DDB
  Ingest -.-> SSM
  Proc -.-> SSM
  Ctrl -.-> SSM
  Sched -.-> SSM
```

---

## Reliability & Failure-Mode Decisions

| Failure Mode | How Doorman Handles It |
| --- | --- |
| **Forged / tampered webhook** | Constant-time HMAC-SHA256 (`crypto.timingSafeEqual`) + 5-minute replay window (`x-doorman-timestamp`) → `401 Unauthorized`. |
| **Duplicate inbound webhook replay** | **Stage 1 DynamoDB conditional claim** (`attribute_not_exists(PK)`) at the edge → `200 { deduplicated: true }`, not re-enqueued. |
| **SQS at-least-once redelivery** | **Stage 2 Processor alert guard** (`PK = ALERT#<source>#<eventId>`) prevents duplicate Telegram alerts even if SQS delivers the same message twice. |
| **Crash between DDB claim & SQS enqueue** | Trade-off intentionally documented: `claimInboundEvent` writes `status: "CLAIMED"` and updates to `"ENQUEUED"` after `SendMessage`. A rare crash in that window leaves a visible `CLAIMED` item rather than paying for a full DynamoDB Streams outbox pipeline. |
| **Poison / malformed SQS payload** | Processor never silently acks-and-drops. Invalid JSON or Zod failures are explicitly forwarded to the **SQS DLQ** with error metadata so healthy messages in the same batch are not blocked. If DLQ write fails, `batchItemFailures` falls back to SQS `maxReceiveCount: 3`. |
| **Transient downstream failure (Telegram 429/5xx)** | Alert claim is released and the message ID is returned in `batchItemFailures` (`ReportBatchItemFailures`) so only the failed item retries. |
| **Link-preview bots & page refreshes (`?ref=`)** | Known preview bots (`LinkedInBot`, `WhatsApp`, `Slackbot`, crawlers) are ignored (`200 { ignored: true }`); real visitors are debounced per `ref` + hashed session/IP in DynamoDB (no raw IPs stored). |
| **Auth boundary isolation** | Public ingestion (`/webhooks/*`) and authenticated control endpoints (`/inbox`, `/followups`, `/events/{id}/ack`) run on **separate Lambda Function URLs** with constant-time `x-api-key` validation on the control surface. |
| **PII & secret leakage in logs** | Every log line passes through a recursive JSON redactor masking emails, phone numbers, Bearer/Telegram tokens, and sensitive header keys before writing to CloudWatch (7-day retention). |

---

## Cost Shape ($0–$0.50/month)

- **No VPC, no NAT Gateway, no Route 53 hosted zone, no Secrets Manager.**
- Uses **Lambda + Function URLs** (ARM64), **DynamoDB On-Demand** with TTL, **SQS Standard**, **EventBridge**, **SSM Parameter Store Standard** (free), and **CloudWatch Logs** (7-day retention).
- **Safety guardrails built into CDK:** reserved concurrency caps (`3 / 3 / 2 / 1`) and an optional AWS Budgets `$5/mo` email alarm (`-c budgetEmail=you@example.com`).

---

## Quick Start (Local Development)

```bash
npm install
npm run typecheck
npm test
npm run demo:chaos
```

---

## Deploy to AWS (From Your Laptop)

### 1. Bootstrap CDK (once per AWS account/region)
```bash
npx cdk bootstrap
```

### 2. Store Secrets in SSM Parameter Store (Standard Tier = Free)
```bash
export AWS_REGION=us-east-1
export TELEGRAM_BOT_TOKEN="your-botfather-token"
export TELEGRAM_CHAT_ID="your-telegram-chat-id"
export DOORMAN_WEBHOOK_SECRET="$(openssl rand -hex 32)"
export DOORMAN_CONTROL_API_KEY="$(openssl rand -hex 32)"

chmod +x scripts/setup-ssm.sh
./scripts/setup-ssm.sh
```

### 3. Deploy with Billing Guardrail Enabled
```bash
npx cdk deploy \
  -c budgetEmail=you@example.com \
  -c budgetLimitUsd=5 \
  -c allowedVisitOrigins=https://roshansahani.dev
```

Note the `IngestFunctionUrl` and `ControlFunctionUrl` outputs from CDK.

### 4. Run Live End-to-End Verification
```bash
export DOORMAN_INGEST_URL="https://<ingest-id>.lambda-url.us-east-1.on.aws"
export DOORMAN_CONTROL_URL="https://<control-id>.lambda-url.us-east-1.on.aws"
npm run verify:live
```

This verifies:
1. `GET /health` → `200`
2. Valid signed webhook → `200`, stored in DynamoDB, single Telegram alert
3. Duplicate webhook replay → `200`, `deduplicated: true`, zero second alert
4. Forged signature → `401`
5. `?ref=test` visit beacon → single alert, refresh debounced, `LinkedInBot` ignored
6. Control Function URL → `401` without `x-api-key`, `200` with `x-api-key`

---

## Tagged-Link Visit Beacon (`snippets/visit-beacon.js`)

Drop this 5-line snippet into any static site or demo page (fires only when `?ref=<tag>` is present):

```html
<script>
(() => {
  const ref = new URLSearchParams(location.search).get("ref");
  if (!ref) return;
  const sid = sessionStorage.getItem("dm_sid") || (sessionStorage.setItem("dm_sid", crypto.randomUUID()), sessionStorage.getItem("dm_sid"));
  fetch("https://YOUR_INGEST_URL.lambda-url.us-east-1.on.aws/webhooks/visit", {
    method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
    body: JSON.stringify({ ref, path: location.pathname, referrer: document.referrer, sessionId: sid }),
  }).catch(() => {});
})();
</script>
```

---

## Tracked Redirect Links (`GET /r/{slug}?ref=<tag>`)

For links to third-party sites (GitHub, LinkedIn, etc.) in your resume PDF or outreach emails, register allowlisted redirect slugs via the Control URL (no open redirects allowed):

```bash
curl -X POST "$DOORMAN_CONTROL_URL/links" \
  -H "content-type: application/json" \
  -H "x-api-key: $DOORMAN_CONTROL_API_KEY" \
  -d '{"slug":"github","targetUrl":"https://github.com/roshan-ican","label":"GitHub"}'
```

Then put `https://<ingest-url>/r/github?ref=resume` (or `?ref=stripe`) in your resume. Preview bots still get a `302` redirect with zero alert; real clicks alert Telegram once per 30-minute debounce window.

---

## Control UI (`web/` — Next.js)

A lightweight, responsive Next.js cockpit built on the Doorman Telemetry System (light + dark mode, `T` shortcut) for monitoring `?ref=` lead sources, triaging the live inbox, scheduling 48h reminders, and checking SQS DLQ depth.

```bash
cd web
cp .env.example .env.local   # Set DOORMAN_CONTROL_URL + DOORMAN_CONTROL_API_KEY (or DOORMAN_TABLE_NAME)
npm install
npm run dev
```

Without `.env.local`, the UI boots in **Demo Mode** so you can preview all interactions immediately before connecting your live AWS deployment.


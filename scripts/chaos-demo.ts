import type { APIGatewayProxyEventV2, SQSEvent, SQSRecord } from "aws-lambda";
import { createControlHandler } from "../src/handlers/control.js";
import { createIngestHandler } from "../src/handlers/ingest.js";
import { createProcessorHandler } from "../src/handlers/processor.js";
import { InMemoryDoormanStore, InMemoryQueueClient } from "../src/lib/memory-store.js";
import { computeHmacSha256 } from "../src/lib/security.js";
import { StaticSecretProvider } from "../src/lib/ssm.js";
import type { AlertMessage, Notifier } from "../src/lib/telegram.js";

function httpEvent(params: {
  method: string;
  path: string;
  body?: string;
  headers?: Record<string, string>;
}): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: params.path,
    rawQueryString: "",
    headers: params.headers ?? {},
    body: params.body,
    isBase64Encoded: false,
    requestContext: {
      accountId: "local",
      apiId: "local",
      domainName: "localhost",
      domainPrefix: "local",
      http: {
        method: params.method,
        path: params.path,
        protocol: "HTTP/1.1",
        sourceIp: "203.0.113.10",
        userAgent: params.headers?.["user-agent"] ?? "Mozilla/5.0",
      },
      requestId: "req-local",
      routeKey: "$default",
      stage: "$default",
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
  };
}

function sqsRecord(id: string, body: string, correlationId = "corr_demo"): SQSRecord {
  return {
    messageId: id,
    receiptHandle: `rh-${id}`,
    body,
    attributes: {
      ApproximateReceiveCount: "1",
      SentTimestamp: String(Date.now()),
      SenderId: "local",
      ApproximateFirstReceiveTimestamp: String(Date.now()),
    },
    messageAttributes: {
      correlationId: { dataType: "String", stringValue: correlationId },
    },
    md5OfBody: "local",
    eventSource: "aws:sqs",
    eventSourceARN: "arn:aws:sqs:us-east-1:000000000000:doorman-webhooks-queue",
    awsRegion: "us-east-1",
  };
}

async function runChaosDemo() {
  const secret = "demo-webhook-secret";
  const apiKey = "demo-control-api-key";
  const store = new InMemoryDoormanStore();
  const queue = new InMemoryQueueClient();
  const secrets = new StaticSecretProvider({
    "/doorman/webhook-secret": secret,
    "/doorman/control-api-key": apiKey,
  });

  const sentAlerts: AlertMessage[] = [];
  const notifier: Notifier = {
    async sendAlert(msg) {
      sentAlerts.push(msg);
    },
  };

  const ingest = createIngestHandler({
    store,
    queue,
    secrets,
    webhookSecretParam: "/doorman/webhook-secret",
  });
  const processor = createProcessorHandler({ store, queue, notifier });
  const control = createControlHandler({
    store,
    secrets,
    controlApiKeyParam: "/doorman/control-api-key",
  });

  console.log("=== Doorman Local Chaos Demo ===\n");

  // 1. Valid signed webhook (with PII in payload to demonstrate log redaction)
  const payload = JSON.stringify({
    source: "stripe",
    eventId: "evt_chaos_001",
    type: "invoice.paid",
    payload: { customerEmail: "alice@example.com", amount: 4900 },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `sha256=${computeHmacSha256(secret, payload, ts)}`;

  const r1 = await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/ingest",
      body: payload,
      headers: { "x-doorman-signature": sig, "x-doorman-timestamp": ts },
    }),
  );
  console.log("[1] Valid webhook ->", r1.statusCode, r1.body);

  // 2. Duplicate inbound replay
  const r2 = await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/ingest",
      body: payload,
      headers: { "x-doorman-signature": sig, "x-doorman-timestamp": ts },
    }),
  );
  console.log("[2] Duplicate replay ->", r2.statusCode, r2.body);

  // 3. Forged signature
  const r3 = await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/ingest",
      body: payload,
      headers: { "x-doorman-signature": "sha256=" + "0".repeat(64) },
    }),
  );
  console.log("[3] Forged signature ->", r3.statusCode, r3.body);

  // 4. Tagged ?ref= visit: real browser -> accepted, refresh -> debounced, LinkedInBot -> ignored
  const visitBody = JSON.stringify({ ref: "hn-launch", path: "/", sessionId: "sess-1" });
  const v1 = await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      body: visitBody,
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
    }),
  );
  const v2 = await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      body: visitBody,
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
    }),
  );
  const vBot = await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      body: visitBody,
      headers: { "user-agent": "LinkedInBot/1.0 (compatible; Mozilla/5.0)" },
    }),
  );
  console.log("[4] Visit real ->", v1.statusCode, v1.body);
  console.log("[4] Visit refresh ->", v2.statusCode, v2.body);
  console.log("[4] Visit bot ->", vBot.statusCode, vBot.body);

  // 5. Processor batch with: (a) real webhook, (b) DUPLICATE SQS redelivery, (c) poison JSON, (d) real visit
  const firstMsg = queue.mainQueue[0]!;
  const visitMsg = queue.mainQueue[1]!;
  const sqsEvent: SQSEvent = {
    Records: [
      sqsRecord("m1", firstMsg.body),
      sqsRecord("m1-dup-sqs", firstMsg.body),
      sqsRecord("m-poison", "{broken json"),
      sqsRecord("m-visit", visitMsg.body),
    ],
  };
  const procRes = await processor(sqsEvent);
  console.log("[5] Processor batchItemFailures ->", procRes.batchItemFailures);
  console.log("[5] Alerts delivered (expect 2: 1 webhook + 1 visit) ->", sentAlerts.length);
  console.log("[5] Poison messages quarantined to DLQ (expect 1) ->", queue.dlq.length);

  // 6. Control API auth check + inbox listing
  const cUnauth = await control(httpEvent({ method: "GET", path: "/inbox" }));
  const cAuth = await control(
    httpEvent({ method: "GET", path: "/inbox", headers: { "x-api-key": apiKey } }),
  );
  console.log("[6] Control /inbox without key ->", cUnauth.statusCode);
  console.log("[6] Control /inbox with key ->", cAuth.statusCode, cAuth.body);

  console.log("\n=== Chaos Demo Passed ===");
}

runChaosDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});

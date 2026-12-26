import type { APIGatewayProxyEventV2, SQSRecord } from "aws-lambda";
import { createIngestHandler } from "../src/handlers/ingest.js";
import { createProcessorHandler } from "../src/handlers/processor.js";
import { StaticGeoLookup } from "../src/lib/geo.js";
import { createLogger } from "../src/lib/logger.js";
import { InMemoryDoormanStore, InMemoryQueueClient } from "../src/lib/memory-store.js";
import { StaticSecretProvider } from "../src/lib/ssm.js";
import type { AlertMessage } from "../src/lib/telegram.js";

function httpEvent(params: {
  method: string;
  path: string;
  body?: string;
  sourceIp: string;
  userAgent: string;
  queryStringParameters?: Record<string, string>;
}): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: params.path,
    rawQueryString: "",
    queryStringParameters: params.queryStringParameters,
    headers: { "user-agent": params.userAgent },
    body: params.body,
    isBase64Encoded: false,
    requestContext: {
      accountId: "demo",
      apiId: "demo",
      domainName: "demo",
      domainPrefix: "demo",
      http: {
        method: params.method,
        path: params.path,
        protocol: "HTTP/1.1",
        sourceIp: params.sourceIp,
        userAgent: params.userAgent,
      },
      requestId: "req-demo",
      routeKey: "$default",
      stage: "$default",
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
  };
}

function toSqsRecord(id: string, body: string): SQSRecord {
  return {
    messageId: id,
    receiptHandle: `rh-${id}`,
    body,
    attributes: {
      ApproximateReceiveCount: "1",
      SentTimestamp: String(Date.now()),
      SenderId: "demo",
      ApproximateFirstReceiveTimestamp: String(Date.now()),
    },
    messageAttributes: {},
    md5OfBody: "demo",
    eventSource: "aws:sqs",
    eventSourceARN: "arn:aws:sqs:us-east-1:000000000000:doorman-webhooks-queue",
    awsRegion: "us-east-1",
  };
}

async function runInsightsDemo() {
  let currentMs = Date.parse("2026-12-20T14:00:00.000Z");
  const store = new InMemoryDoormanStore(() => currentMs);
  const queue = new InMemoryQueueClient();
  const alerts: AlertMessage[] = [];

  await store.putRedirectLink({
    slug: "github",
    targetUrl: "https://github.com/roshan-ican",
    label: "GitHub",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  });

  const geo = new StaticGeoLookup({
    "198.51.100.10": {
      city: "San Francisco",
      countryCode: "US",
      org: "Stealth Fintech HQ",
      display: "🇺🇸 San Francisco, US",
      source: "ip",
    },
    "198.51.100.22": {
      city: "New York",
      countryCode: "US",
      display: "🇺🇸 New York, US",
      source: "ip",
    },
    "198.51.100.33": {
      city: "London",
      countryCode: "GB",
      display: "🇬🇧 London, GB",
      source: "ip",
    },
  });

  const ingest = createIngestHandler({
    store,
    queue,
    secrets: new StaticSecretProvider({ "/doorman/webhook-secret": "demo-secret" }),
    webhookSecretParam: "/doorman/webhook-secret",
    geo,
    loggerFactory: (base) => createLogger(base, () => {}),
    now: () => new Date(currentMs),
  });

  const processor = createProcessorHandler({
    store,
    queue,
    notifier: {
      async sendAlert(msg) {
        alerts.push(msg);
      },
    },
    loggerFactory: (base) => createLogger(base, () => {}),
  });

  const flushAndPrint = async (stepTitle: string) => {
    const pending = queue.mainQueue.splice(0, queue.mainQueue.length);
    if (pending.length === 0) return;
    const before = alerts.length;
    await processor({
      Records: pending.map((m, idx) => toSqsRecord(`demo-${currentMs}-${idx}`, m.body)),
    });
    console.log(`\n━━━ ${stepTitle} ━━━`);
    for (const msg of alerts.slice(before)) {
      console.log(msg.formattedText ?? msg.title);
    }
  };

  const macUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0";
  const iphoneUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1";

  console.log("=== Doorman Intelligent Lead Alerts Demo (roshansahani.dev) ===");

  // 1. Day 1: Fintech lead visits from LinkedIn
  await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      sourceIp: "198.51.100.10",
      userAgent: macUa,
      body: JSON.stringify({
        ref: "stealth-fintech",
        path: "/",
        referrer: "https://www.linkedin.com/in/roshan-ican/",
        sessionId: "tab-day1",
        visitorId: "vid-lead-1",
        action: "visit",
        timezone: "America/Los_Angeles",
      }),
    }),
  );
  await flushAndPrint("Day 1 (14:00) — First Visit from LinkedIn");

  // 2. Day 1 (+25s): Watches Lambda Launch-Ready demo
  currentMs += 25_000;
  await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      sourceIp: "198.51.100.10",
      userAgent: macUa,
      body: JSON.stringify({
        ref: "stealth-fintech",
        path: "/project/lambda-launch-ready-demo",
        sessionId: "tab-day1",
        visitorId: "vid-lead-1",
        action: "project_click",
        label: "Lambda Launch-Ready (Watch Demo)",
        timezone: "America/Los_Angeles",
      }),
    }),
  );
  await flushAndPrint("Day 1 (14:00:25) — Watched Payments Project Demo");

  // 3. Day 1 (+60s): Clicks Hero CV
  currentMs += 60_000;
  await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      sourceIp: "198.51.100.10",
      userAgent: macUa,
      body: JSON.stringify({
        ref: "stealth-fintech",
        path: "/resume/hero",
        sessionId: "tab-day1",
        visitorId: "vid-lead-1",
        action: "cv_click",
        label: 'Hero ("Check CV")',
        timezone: "America/Los_Angeles",
      }),
    }),
  );
  await flushAndPrint("Day 1 (14:01:25) — Clicked Hero CV");

  // 4. Day 4 (3 days later): Same person returns organically (NO ?ref=!) & clicks CV again
  currentMs += 3 * 24 * 60 * 60 * 1000;
  await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      sourceIp: "198.51.100.10",
      userAgent: macUa,
      body: JSON.stringify({
        ref: "organic",
        path: "/resume/nav",
        sessionId: "tab-day4",
        visitorId: "vid-lead-1",
        action: "cv_click",
        label: 'Navbar ("Resume")',
        timezone: "America/Los_Angeles",
      }),
    }),
  );
  await flushAndPrint("Day 4 (3 Days Later) — Same Person Returns & Clicks CV Again");

  // 5. Day 4 (+10m): Link forwarded to Hiring Manager in New York (Person #2)
  currentMs += 10 * 60 * 1000;
  await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      sourceIp: "198.51.100.22",
      userAgent: iphoneUa,
      body: JSON.stringify({
        ref: "stealth-fintech",
        path: "/",
        sessionId: "tab-hm",
        visitorId: "vid-lead-2",
        action: "visit",
        timezone: "America/New_York",
      }),
    }),
  );
  await flushAndPrint("Day 4 — Link Shared Internally with Person #2");

  // 6. Day 4 (+1h): Someone reading Resume PDF clicks /r/github?ref=resume
  currentMs += 60 * 60 * 1000;
  await ingest(
    httpEvent({
      method: "GET",
      path: "/r/github",
      sourceIp: "198.51.100.33",
      userAgent: macUa,
      queryStringParameters: { ref: "resume" },
    }),
  );
  await flushAndPrint("Resume PDF — Click on /r/github?ref=resume");

  // 7. Day 4 (+5m): Original lead clicks "Book a 15-min call"
  currentMs += 5 * 60 * 1000;
  await ingest(
    httpEvent({
      method: "POST",
      path: "/webhooks/visit",
      sourceIp: "198.51.100.10",
      userAgent: macUa,
      body: JSON.stringify({
        ref: "stealth-fintech",
        path: "/cta/book-call",
        sessionId: "tab-day4",
        visitorId: "vid-lead-1",
        action: "cta_click",
        label: "Book a 15-min call",
        timezone: "America/Los_Angeles",
      }),
    }),
  );
  await flushAndPrint("Day 4 — Clicked 'Book a 15-min call'");

  console.log("\n=== Demo Complete ===");
}

runInsightsDemo().catch((err) => {
  console.error(err);
  process.exit(1);
});

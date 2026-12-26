import type { APIGatewayProxyEventV2, SQSRecord } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { createIngestHandler } from "../src/handlers/ingest.js";
import { createProcessorHandler } from "../src/handlers/processor.js";
import { IpWhoisGeoLookup, StaticGeoLookup, geoFromTimezone } from "../src/lib/geo.js";
import { createLogger } from "../src/lib/logger.js";
import { InMemoryDoormanStore, InMemoryQueueClient } from "../src/lib/memory-store.js";
import { StaticSecretProvider } from "../src/lib/ssm.js";
import type { AlertMessage } from "../src/lib/telegram.js";

function makeHttp(params: {
  method: string;
  path: string;
  body?: string;
  sourceIp?: string;
  userAgent?: string;
  queryStringParameters?: Record<string, string>;
}): APIGatewayProxyEventV2 {
  const ua = params.userAgent ?? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0";
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: params.path,
    rawQueryString: "",
    queryStringParameters: params.queryStringParameters,
    headers: { "user-agent": ua },
    body: params.body,
    isBase64Encoded: false,
    requestContext: {
      accountId: "test",
      apiId: "test",
      domainName: "test",
      domainPrefix: "test",
      http: {
        method: params.method,
        path: params.path,
        protocol: "HTTP/1.1",
        sourceIp: params.sourceIp ?? "198.51.100.10",
        userAgent: ua,
      },
      requestId: "req-intel",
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
      SenderId: "test",
      ApproximateFirstReceiveTimestamp: String(Date.now()),
    },
    messageAttributes: {},
    md5OfBody: "md5",
    eventSource: "aws:sqs",
    eventSourceARN: "arn:aws:sqs:us-east-1:000000000000:doorman-webhooks-queue",
    awsRegion: "us-east-1",
  };
}

describe("Intelligent visitor memory, geo hints, and Hey Roshan alerts", () => {
  it("flags a hot lead with journey & location when Stripe visitor returns 3 days later and clicks CV again", async () => {
    let currentMs = Date.parse("2026-12-20T10:00:00.000Z");
    const store = new InMemoryDoormanStore(() => currentMs);
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];

    const geo = new StaticGeoLookup({
      "198.51.100.10": {
        city: "San Francisco",
        countryCode: "US",
        org: "Stripe, Inc.",
        display: "🇺🇸 San Francisco, US",
        source: "ip",
      },
    });

    const ingest = createIngestHandler({
      store,
      queue,
      secrets: new StaticSecretProvider({ "/doorman/webhook-secret": "sec" }),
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

    const drainQueue = async () => {
      const pending = queue.mainQueue.splice(0, queue.mainQueue.length);
      if (pending.length === 0) return;
      await processor({
        Records: pending.map((m, idx) => toSqsRecord(`m-${currentMs}-${idx}`, m.body)),
      });
    };

    // Day 1: Stripe visitor lands on /, watches project demo, and clicks Hero CV
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        body: JSON.stringify({
          ref: "stripe",
          path: "/",
          referrer: "https://www.linkedin.com/in/roshan",
          sessionId: "tab-1",
          visitorId: "vid-stripe-recruiter",
          timezone: "America/Los_Angeles",
        }),
      }),
    );
    currentMs += 15_000;
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        body: JSON.stringify({
          ref: "stripe",
          path: "/project/lambda-launch-ready-demo",
          action: "project_click",
          label: "Lambda Launch-Ready (Watch Demo)",
          sessionId: "tab-1",
          visitorId: "vid-stripe-recruiter",
          timezone: "America/Los_Angeles",
        }),
      }),
    );
    currentMs += 20_000;
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        body: JSON.stringify({
          ref: "stripe-resume",
          path: "/resume/hero",
          sessionId: "tab-1",
          visitorId: "vid-stripe-recruiter",
          timezone: "America/Los_Angeles",
        }),
      }),
    );
    await drainQueue();

    expect(alerts).toHaveLength(3);
    expect(alerts[0]!.formattedText).toContain("👀 Hey Roshan — your Stripe visitor just landed on /");
    expect(alerts[0]!.formattedText).toContain("🇺🇸 San Francisco, US via Stripe, Inc.");
    expect(alerts[1]!.formattedText).toContain(
      "🚀 Hey Roshan — your Stripe visitor checked out Lambda Launch-Ready (Watch Demo)",
    );
    expect(alerts[2]!.formattedText).toContain(
      '📄 Hey Roshan — your Stripe visitor clicked your CV (Hero ("Check CV"))',
    );

    // Day 4 (3 days later): same visitor comes back organically (no ?ref=stripe!) and clicks Navbar CV
    currentMs += 3 * 24 * 60 * 60 * 1000;
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        body: JSON.stringify({
          ref: "resume-click",
          path: "/resume/nav",
          sessionId: "tab-2",
          visitorId: "vid-stripe-recruiter",
          timezone: "America/Los_Angeles",
        }),
      }),
    );
    await drainQueue();

    expect(alerts).toHaveLength(4);
    expect(alerts[3]!.formattedText).toContain(
      "🔥 Hey Roshan — HOT LEAD! Stripe visitor returned (3 days later), second visit, clicked CV again",
    );
    expect(alerts[3]!.formattedText).toContain("📍 Where: 🇺🇸 San Francisco, US via Stripe, Inc.");
    expect(alerts[3]!.formattedText).toContain("🧭 Journey: Landed / → Lambda Launch-Ready (Watch Demo)");
    expect(alerts[3]!.formattedText).toContain("2 visits · 2 CV clicks");
    expect(alerts[3]!.formattedText).toContain("💡 Move:");
  });

  it("detects when a tagged company link is forwarded to a 2nd person", async () => {
    const currentMs = Date.parse("2026-12-26T12:00:00.000Z");
    const store = new InMemoryDoormanStore(() => currentMs);
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];

    const ingest = createIngestHandler({
      store,
      queue,
      secrets: new StaticSecretProvider({ "/doorman/webhook-secret": "sec" }),
      webhookSecretParam: "/doorman/webhook-secret",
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

    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        sourceIp: "198.51.100.1",
        body: JSON.stringify({ ref: "stripe", path: "/", visitorId: "vid-person-1" }),
      }),
    );
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        sourceIp: "198.51.100.2",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
        body: JSON.stringify({
          ref: "stripe",
          path: "/",
          visitorId: "vid-person-2",
          timezone: "America/New_York",
        }),
      }),
    );

    await processor({
      Records: queue.mainQueue.map((m, idx) => toSqsRecord(`fwd-${idx}`, m.body)),
    });

    expect(alerts).toHaveLength(2);
    expect(alerts[1]!.formattedText).toContain(
      "🔥 Hey Roshan — your Stripe link was shared! (Person #2)",
    );
    expect(alerts[1]!.formattedText).toContain("🇺🇸 US East (New York)");
    expect(alerts[1]!.formattedText).toContain("2 people from Stripe");
    expect(alerts[1]!.formattedText).toContain("Mobile (iPhone)");
  });

  it("correlates Resume PDF /r/{slug} clicks and high-intent CTA clicks", async () => {
    let currentMs = Date.parse("2026-12-26T10:00:00.000Z");
    const store = new InMemoryDoormanStore(() => currentMs);
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];

    await store.putRedirectLink({
      slug: "github",
      targetUrl: "https://github.com/roshan-ican",
      label: "GitHub",
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
    });

    const ingest = createIngestHandler({
      store,
      queue,
      secrets: new StaticSecretProvider({ "/doorman/webhook-secret": "sec" }),
      webhookSecretParam: "/doorman/webhook-secret",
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

    await ingest(
      makeHttp({
        method: "GET",
        path: "/r/github",
        queryStringParameters: { ref: "resume" },
      }),
    );

    currentMs += 4 * 60 * 60 * 1000;
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        body: JSON.stringify({
          ref: "stripe",
          path: "/cta/book-call",
          action: "cta_click",
          label: "Book a 15-min call",
          visitorId: "vid-founder",
          timezone: "Asia/Dubai",
        }),
      }),
    );

    await processor({
      Records: queue.mainQueue.map((m, idx) => toSqsRecord(`cta-${idx}`, m.body)),
    });

    expect(alerts).toHaveLength(2);
    expect(alerts[0]!.formattedText).toContain(
      "📄 Hey Roshan — someone clicked GitHub inside your Resume PDF!",
    );
    expect(alerts[1]!.formattedText).toContain(
      '🔥 Hey Roshan — HOT LEAD! Stripe visitor clicked "Book a 15-min call"',
    );
    expect(alerts[1]!.formattedText).toContain("🇦🇪 Dubai, AE");
  });

  it("resolves geo hints safely, strips generic ISPs, and falls back to timezone on private IPs", async () => {
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response(
        JSON.stringify({
          success: true,
          city: "London",
          region: "England",
          country: "United Kingdom",
          country_code: "GB",
          connection: { org: "Monzo Bank Ltd", isp: "Monzo" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const lookup = new IpWhoisGeoLookup(mockFetch);

    // Private/doc IP -> zero network call, uses timezone fallback
    const privateHint = await lookup.resolve({
      sourceIp: "198.51.100.5",
      timezone: "Asia/Dubai",
    });
    expect(fetchCalls).toBe(0);
    expect(privateHint?.display).toBe("🇦🇪 Dubai, AE");

    // Public IP -> resolves once, then hits in-memory cache
    const first = await lookup.resolve({ sourceIp: "8.8.8.8" });
    const second = await lookup.resolve({ sourceIp: "8.8.8.8" });
    expect(fetchCalls).toBe(1);
    expect(first?.display).toBe("🇬🇧 London, GB");
    expect(first?.org).toBe("Monzo Bank Ltd");
    expect(second?.display).toBe("🇬🇧 London, GB");

    expect(geoFromTimezone("Europe/London")?.display).toBe("🇬🇧 London, UK");
  });

  it("ignores Meta/AWS datacenter link scanners on passive visits and avoids false 'shared internally' on public social bios", async () => {
    const currentMs = Date.parse("2026-12-26T14:24:00.000Z");
    const store = new InMemoryDoormanStore(() => currentMs);
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];

    const geo = new StaticGeoLookup({
      "198.51.100.50": {
        city: "Prineville",
        countryCode: "US",
        org: "Meta Platforms, Inc.",
        rawOrg: "Meta Platforms, Inc.",
        display: "🇺🇸 Prineville, US",
        source: "ip",
      },
      "198.51.100.51": {
        city: "Boardman",
        countryCode: "US",
        org: "Amazon.com, Inc.",
        rawOrg: "Amazon.com, Inc.",
        display: "🇺🇸 Boardman, US",
        source: "ip",
      },
      "198.51.100.60": {
        city: "Dubai",
        countryCode: "AE",
        display: "🇦🇪 Dubai, AE",
        source: "ip",
      },
      "198.51.100.61": {
        city: "London",
        countryCode: "GB",
        display: "🇬🇧 London, GB",
        source: "ip",
      },
    });

    const ingest = createIngestHandler({
      store,
      queue,
      secrets: new StaticSecretProvider({ "/doorman/webhook-secret": "sec" }),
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

    // Meta & AWS link scanners -> silently ignored
    const metaScan = await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        sourceIp: "198.51.100.50",
        body: JSON.stringify({ ref: "instagram", path: "/", referrer: "https://m.facebook.com/" }),
      }),
    );
    const awsScan = await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        sourceIp: "198.51.100.51",
        body: JSON.stringify({ ref: "instagram", path: "/", referrer: "https://m.facebook.com/" }),
      }),
    );
    expect(JSON.parse(metaScan.body!)).toMatchObject({ ignored: true, reason: "datacenter_scanner" });
    expect(JSON.parse(awsScan.body!)).toMatchObject({ ignored: true, reason: "datacenter_scanner" });
    expect(queue.mainQueue).toHaveLength(0);

    // Two REAL humans clicking public Instagram bio -> both warm visits, NOT "shared internally"
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        sourceIp: "198.51.100.60",
        body: JSON.stringify({ ref: "instagram", path: "/", visitorId: "real-ig-1" }),
      }),
    );
    await ingest(
      makeHttp({
        method: "POST",
        path: "/webhooks/visit",
        sourceIp: "198.51.100.61",
        body: JSON.stringify({ ref: "instagram", path: "/", visitorId: "real-ig-2" }),
      }),
    );

    await processor({
      Records: queue.mainQueue.map((m, idx) => toSqsRecord(`ig-${idx}`, m.body)),
    });

    expect(alerts).toHaveLength(2);
    expect(alerts[1]!.formattedText).not.toContain("was shared!");
    expect(alerts[1]!.formattedText).toContain("👀 Hey Roshan — your Instagram visitor just landed on /");
  });
});

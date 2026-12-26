import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { createIngestHandler } from "../src/handlers/ingest.js";
import { createLogger } from "../src/lib/logger.js";
import { InMemoryDoormanStore, InMemoryQueueClient } from "../src/lib/memory-store.js";
import { computeHmacSha256 } from "../src/lib/security.js";
import { StaticSecretProvider } from "../src/lib/ssm.js";

function makeEvent(params: {
  method: string;
  path: string;
  body?: string;
  headers?: Record<string, string>;
  queryStringParameters?: Record<string, string>;
}): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: params.path,
    rawQueryString: "",
    queryStringParameters: params.queryStringParameters,
    headers: params.headers ?? {},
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
        sourceIp: "198.51.100.42",
        userAgent: params.headers?.["user-agent"] ?? "Mozilla/5.0",
      },
      requestId: "req-1",
      routeKey: "$default",
      stage: "$default",
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
  };
}

describe("Ingest Lambda handler", () => {
  const secret = "webhook-test-secret";

  function setup() {
    const store = new InMemoryDoormanStore();
    const queue = new InMemoryQueueClient();
    const handler = createIngestHandler({
      store,
      queue,
      secrets: new StaticSecretProvider({ "/doorman/webhook-secret": secret }),
      webhookSecretParam: "/doorman/webhook-secret",
      redirectTargets: {
        github: "https://github.com/roshan-ican",
      },
      loggerFactory: (base) => createLogger(base, () => {}),
    });
    return { store, queue, handler };
  }

  it("accepts a valid signed webhook and enqueues it once", async () => {
    const { queue, handler } = setup();
    const body = JSON.stringify({
      source: "stripe",
      eventId: "evt_100",
      type: "payment_intent.succeeded",
      payload: { amount: 2500 },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = `sha256=${computeHmacSha256(secret, body, ts)}`;

    const res = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/ingest",
        body,
        headers: { "x-doorman-signature": sig, "x-doorman-timestamp": ts },
      }),
    );

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({
      accepted: true,
      deduplicated: false,
      eventId: "evt_100",
    });
    expect(queue.mainQueue).toHaveLength(1);
  });

  it("deduplicates duplicate inbound webhook replays at Stage 1", async () => {
    const { queue, handler } = setup();
    const body = JSON.stringify({
      source: "github",
      eventId: "evt_dup_1",
      type: "issues.opened",
      payload: {},
    });
    const sig = `sha256=${computeHmacSha256(secret, body)}`;

    const first = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/ingest",
        body,
        headers: { "x-doorman-signature": sig },
      }),
    );
    const second = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/ingest",
        body,
        headers: { "x-doorman-signature": sig },
      }),
    );

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body!)).toMatchObject({ deduplicated: true });
    expect(queue.mainQueue).toHaveLength(1);
  });

  it("rejects forged or missing signatures with 401", async () => {
    const { queue, handler } = setup();
    const res = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/ingest",
        body: JSON.stringify({ source: "stripe", eventId: "e1", type: "t1" }),
        headers: { "x-doorman-signature": `sha256=${"a".repeat(64)}` },
      }),
    );

    expect(res.statusCode).toBe(401);
    expect(queue.mainQueue).toHaveLength(0);
  });

  it("rejects schema-invalid webhook payloads with 400", async () => {
    const { queue, handler } = setup();
    const body = JSON.stringify({ source: "bad source with spaces", eventId: "" });
    const sig = `sha256=${computeHmacSha256(secret, body)}`;

    const res = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/ingest",
        body,
        headers: { "x-doorman-signature": sig },
      }),
    );

    expect(res.statusCode).toBe(400);
    expect(queue.mainQueue).toHaveLength(0);
  });

  it("handles ?ref= visit beacon: alerts once, debounces refresh, ignores preview bots", async () => {
    const { queue, handler } = setup();
    const body = JSON.stringify({ ref: "resume-pdf", path: "/projects", sessionId: "s-abc" });

    const real = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/visit",
        body,
        headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/128.0" },
      }),
    );
    const refresh = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/visit",
        body,
        headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/128.0" },
      }),
    );
    const bot = await handler(
      makeEvent({
        method: "POST",
        path: "/webhooks/visit",
        body,
        headers: { "user-agent": "WhatsApp/2.24.1" },
      }),
    );

    expect(real.statusCode).toBe(200);
    expect(JSON.parse(real.body!)).toMatchObject({ accepted: true, debounced: false });

    expect(refresh.statusCode).toBe(200);
    expect(JSON.parse(refresh.body!)).toMatchObject({ accepted: true, debounced: true });

    expect(bot.statusCode).toBe(200);
    expect(JSON.parse(bot.body!)).toMatchObject({ ignored: true, reason: "bot" });

    expect(queue.mainQueue).toHaveLength(1);
  });

  it("redirects /r/{slug}?ref=... with 302, alerts once, debounces repeats, and ignores bots", async () => {
    const { store, queue, handler } = setup();
    await store.putRedirectLink({
      slug: "linkedin",
      targetUrl: "https://www.linkedin.com/in/roshan",
      label: "LinkedIn Profile",
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
    });

    // Dynamic link from store
    const real = await handler(
      makeEvent({
        method: "GET",
        path: "/r/linkedin",
        queryStringParameters: { ref: "resume-stripe" },
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1" },
      }),
    );
    expect(real.statusCode).toBe(302);
    expect(real.headers?.location).toBe("https://www.linkedin.com/in/roshan");
    expect(queue.mainQueue).toHaveLength(1);
    expect(JSON.parse(queue.mainQueue[0]!.body)).toMatchObject({
      source: "redirect-link",
      type: "redirect.click",
      payload: {
        slug: "linkedin",
        ref: "resume-stripe",
        targetUrl: "https://www.linkedin.com/in/roshan",
        label: "LinkedIn Profile",
      },
    });

    // Repeat click from same visitor within debounce window -> still 302, no second alert
    const repeat = await handler(
      makeEvent({
        method: "GET",
        path: "/r/linkedin",
        queryStringParameters: { ref: "resume-stripe" },
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1" },
      }),
    );
    expect(repeat.statusCode).toBe(302);
    expect(queue.mainQueue).toHaveLength(1);

    // Preview bot -> still 302 so link previews work, zero alert
    const bot = await handler(
      makeEvent({
        method: "GET",
        path: "/r/github",
        queryStringParameters: { ref: "resume" },
        headers: { "user-agent": "LinkedInBot/1.0" },
      }),
    );
    expect(bot.statusCode).toBe(302);
    expect(bot.headers?.location).toBe("https://github.com/roshan-ican");
    expect(queue.mainQueue).toHaveLength(1);

    // Unknown slug -> 404 (no open redirect)
    const unknown = await handler(
      makeEvent({
        method: "GET",
        path: "/r/unknown-slug",
        queryStringParameters: { ref: "resume" },
      }),
    );
    expect(unknown.statusCode).toBe(404);
  });
});

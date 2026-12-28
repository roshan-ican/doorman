import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { createControlHandler } from "../src/handlers/control.js";
import { createSchedulerHandler } from "../src/handlers/scheduler.js";
import { createLogger } from "../src/lib/logger.js";
import { InMemoryDoormanStore } from "../src/lib/memory-store.js";
import { StaticSecretProvider } from "../src/lib/ssm.js";
import type { AlertMessage, Notifier } from "../src/lib/telegram.js";

function ctrlEvent(params: {
  method: string;
  path: string;
  body?: string;
  apiKey?: string;
}): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: params.path,
    rawQueryString: "",
    headers: params.apiKey ? { "x-api-key": params.apiKey } : {},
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
        sourceIp: "127.0.0.1",
        userAgent: "vitest",
      },
      requestId: "req-ctrl",
      routeKey: "$default",
      stage: "$default",
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
  };
}

describe("Control Lambda handler", () => {
  const apiKey = "super-secret-control-key";

  it("enforces API-key authentication boundary on all control routes", async () => {
    const store = new InMemoryDoormanStore();
    const handler = createControlHandler({
      store,
      secrets: new StaticSecretProvider({ "/doorman/control-api-key": apiKey }),
      controlApiKeyParam: "/doorman/control-api-key",
      loggerFactory: (base) => createLogger(base, () => {}),
    });

    const missing = await handler(ctrlEvent({ method: "GET", path: "/inbox" }));
    const wrong = await handler(ctrlEvent({ method: "GET", path: "/inbox", apiKey: "wrong" }));
    const valid = await handler(ctrlEvent({ method: "GET", path: "/inbox", apiKey }));

    expect(missing.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(valid.statusCode).toBe(200);
  });

  it("lists inbox events, acknowledges events, and creates 48h follow-ups", async () => {
    const store = new InMemoryDoormanStore();
    await store.putInboxEvent({
      eventId: "evt_inbox_1",
      source: "stripe",
      type: "invoice.paid",
      correlationId: "corr_1",
      receivedAt: "2026-12-25T10:00:00.000Z",
      payload: {},
      status: "UNREAD",
    });

    const fixedNow = new Date("2026-12-25T12:00:00.000Z");
    const handler = createControlHandler({
      store,
      secrets: new StaticSecretProvider({ "/doorman/control-api-key": apiKey }),
      controlApiKeyParam: "/doorman/control-api-key",
      loggerFactory: (base) => createLogger(base, () => {}),
      now: () => fixedNow,
    });

    const ackRes = await handler(
      ctrlEvent({
        method: "POST",
        path: "/events/evt_inbox_1/ack",
        body: JSON.stringify({ note: "handled" }),
        apiKey,
      }),
    );
    expect(ackRes.statusCode).toBe(200);

    const inboxRes = await handler(ctrlEvent({ method: "GET", path: "/inbox", apiKey }));
    const inboxBody = JSON.parse(inboxRes.body!) as { items: Array<{ status: string }> };
    expect(inboxBody.items[0]!.status).toBe("ACKED");

    const fupRes = await handler(
      ctrlEvent({
        method: "POST",
        path: "/followups",
        body: JSON.stringify({ leadId: "lead_42", note: "Send architecture summary" }),
        apiKey,
      }),
    );
    expect(fupRes.statusCode).toBe(201);
    const fupBody = JSON.parse(fupRes.body!) as { followup: { dueAt: string } };
    expect(fupBody.followup.dueAt).toBe("2026-12-27T12:00:00.000Z");

    const listFupRes = await handler(ctrlEvent({ method: "GET", path: "/followups", apiKey }));
    expect(listFupRes.statusCode).toBe(200);
    expect(JSON.parse(listFupRes.body!)).toMatchObject({ count: 1, pendingCount: 1 });

    const statsRes = await handler(ctrlEvent({ method: "GET", path: "/stats", apiKey }));
    expect(statsRes.statusCode).toBe(200);
    const statsBody = JSON.parse(statsRes.body!) as {
      stats: { totalEvents: number; ackedCount: number; pendingFollowups: number; healthStatus: string };
    };
    expect(statsBody.stats).toMatchObject({
      totalEvents: 1,
      ackedCount: 1,
      pendingFollowups: 1,
      healthStatus: "healthy",
    });
  });

  it("manages tracked redirect links (create, list, delete) and rejects non-http URLs", async () => {
    const store = new InMemoryDoormanStore();
    const handler = createControlHandler({
      store,
      secrets: new StaticSecretProvider({ "/doorman/control-api-key": apiKey }),
      controlApiKeyParam: "/doorman/control-api-key",
      loggerFactory: (base) => createLogger(base, () => {}),
    });

    const bad = await handler(
      ctrlEvent({
        method: "POST",
        path: "/links",
        body: JSON.stringify({ slug: "evil", targetUrl: "javascript:alert(1)" }),
        apiKey,
      }),
    );
    expect(bad.statusCode).toBe(400);

    const created = await handler(
      ctrlEvent({
        method: "POST",
        path: "/links",
        body: JSON.stringify({
          slug: "github",
          targetUrl: "https://github.com/roshan-ican",
          label: "GitHub",
        }),
        apiKey,
      }),
    );
    expect(created.statusCode).toBe(201);

    const listed = await handler(ctrlEvent({ method: "GET", path: "/links", apiKey }));
    expect(listed.statusCode).toBe(200);
    expect(JSON.parse(listed.body!)).toMatchObject({
      count: 1,
      items: [{ slug: "github", targetUrl: "https://github.com/roshan-ican", label: "GitHub" }],
    });

    const deleted = await handler(ctrlEvent({ method: "DELETE", path: "/links/github", apiKey }));
    expect(deleted.statusCode).toBe(200);

    const deletedAgain = await handler(
      ctrlEvent({ method: "DELETE", path: "/links/github", apiKey }),
    );
    expect(deletedAgain.statusCode).toBe(404);
  });
});

describe("Scheduler Lambda handler", () => {
  it("alerts once for due follow-ups and skips already-alerted items", async () => {
    const store = new InMemoryDoormanStore();
    await store.createFollowup({
      followupId: "fup_1",
      leadId: "lead_99",
      note: "Check in after 48h",
      dueAt: "2026-12-25T10:00:00.000Z",
      createdAt: "2026-12-23T10:00:00.000Z",
      status: "PENDING",
    });

    const alerts: AlertMessage[] = [];
    const notifier: Notifier = {
      async sendAlert(msg) {
        alerts.push(msg);
      },
    };

    const handler = createSchedulerHandler({
      store,
      notifier,
      loggerFactory: (base) => createLogger(base, () => {}),
      now: () => new Date("2026-12-25T12:00:00.000Z"),
    });

    const first = await handler({ mode: "followups" });
    const second = await handler({ mode: "followups" });

    expect(first.alerted).toBe(1);
    expect(second.alerted).toBe(0);
    expect(alerts).toHaveLength(1);
  });
});

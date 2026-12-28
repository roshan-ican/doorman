import { randomUUID } from "node:crypto";
import { GetQueueAttributesCommand, SQSClient } from "@aws-sdk/client-sqs";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { getHeader, getRawBody, jsonResponse } from "../lib/http.js";
import { createLogger, type Logger } from "../lib/logger.js";
import { AckEventSchema, CreateFollowupSchema, CreateRedirectLinkSchema } from "../lib/schemas.js";
import { verifyApiKey } from "../lib/security.js";
import { SsmSecretProvider, type SecretProvider } from "../lib/ssm.js";
import { DynamoDoormanStore, type DoormanStore, type InboxEventRecord } from "../lib/store.js";

const DEFAULT_FOLLOWUP_HOURS = 48;

export interface QueueDepthProvider {
  getDepths(): Promise<{ mainQueueDepth: number; dlqDepth: number }>;
}

class SqsQueueDepthProvider implements QueueDepthProvider {
  private readonly client: SQSClient;

  constructor(
    private readonly queueUrl?: string,
    private readonly dlqUrl?: string,
    client?: SQSClient,
  ) {
    this.client = client ?? new SQSClient({});
  }

  async getDepths(): Promise<{ mainQueueDepth: number; dlqDepth: number }> {
    const readCount = async (url?: string): Promise<number> => {
      if (!url) return 0;
      try {
        const res = await this.client.send(
          new GetQueueAttributesCommand({
            QueueUrl: url,
            AttributeNames: ["ApproximateNumberOfMessages"],
          }),
        );
        return Number(res.Attributes?.ApproximateNumberOfMessages ?? 0);
      } catch {
        return 0;
      }
    };

    const [mainQueueDepth, dlqDepth] = await Promise.all([
      readCount(this.queueUrl),
      readCount(this.dlqUrl),
    ]);
    return { mainQueueDepth, dlqDepth };
  }
}

export interface ControlDependencies {
  store: DoormanStore;
  secrets: SecretProvider;
  controlApiKeyParam: string;
  queueDepths?: QueueDepthProvider;
  loggerFactory?: (base: Record<string, unknown>) => Logger;
  now?: () => Date;
}

export function aggregateStats(
  events: InboxEventRecord[],
  pendingFollowups: number,
  depths: { mainQueueDepth: number; dlqDepth: number },
  now: Date,
) {
  const unreadCount = events.filter((e) => e.status === "UNREAD").length;
  const ackedEvents = events.filter((e) => e.status === "ACKED");

  // Average ack latency in seconds
  const ackDurationsSec = ackedEvents
    .map((e) => {
      if (!e.ackedAt) return null;
      const diff = (new Date(e.ackedAt).getTime() - new Date(e.receivedAt).getTime()) / 1000;
      return Number.isFinite(diff) && diff >= 0 ? diff : null;
    })
    .filter((v): v is number => v !== null);

  const avgAckSeconds =
    ackDurationsSec.length > 0
      ? Math.round(ackDurationsSec.reduce((a, b) => a + b, 0) / ackDurationsSec.length)
      : 0;

  // Group by ?ref= tag (or source for webhooks)
  const sourceMap = new Map<
    string,
    { key: string; source: string; clicks: number; unread: number; acked: number; hot: number }
  >();

  let hotLeadsWaiting = 0;

  for (const ev of events) {
    const refVal = typeof ev.payload.ref === "string" && ev.payload.ref ? `?ref=${ev.payload.ref}` : ev.source;
    const isHot =
      ev.type === "tagged_link.visit" ||
      String(ev.payload.path ?? "").toLowerCase().includes("resume") ||
      String(ev.payload.path ?? "").toLowerCase().includes("cv") ||
      Boolean(ev.payload.repeat);

    if (ev.status === "UNREAD" && isHot) {
      hotLeadsWaiting += 1;
    }

    const entry = sourceMap.get(refVal) ?? {
      key: refVal,
      source: ev.source,
      clicks: 0,
      unread: 0,
      acked: 0,
      hot: 0,
    };
    entry.clicks += 1;
    if (ev.status === "UNREAD") entry.unread += 1;
    else entry.acked += 1;
    if (isHot) entry.hot += 1;
    sourceMap.set(refVal, entry);
  }

  const topSources = Array.from(sourceMap.values()).sort((a, b) => b.clicks - a.clicks).slice(0, 10);

  // Last 7 days daily buckets
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const dailySeries: Array<{
    date: string;
    label: string;
    visits: number;
    webhooks: number;
    total: number;
  }> = [];

  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000);
    const dateKey = d.toISOString().slice(0, 10);
    dailySeries.push({
      date: dateKey,
      label: dayNames[d.getUTCDay()] ?? "",
      visits: 0,
      webhooks: 0,
      total: 0,
    });
  }

  const dayIndex = new Map(dailySeries.map((b) => [b.date, b]));
  for (const ev of events) {
    const bucket = dayIndex.get(ev.receivedAt.slice(0, 10));
    if (!bucket) continue;
    if (ev.type === "tagged_link.visit") bucket.visits += 1;
    else bucket.webhooks += 1;
    bucket.total += 1;
  }

  return {
    totalEvents: events.length,
    unreadCount,
    ackedCount: ackedEvents.length,
    hotLeadsWaiting,
    avgAckSeconds,
    pendingFollowups,
    topSources,
    dailySeries,
    dlqDepth: depths.dlqDepth,
    mainQueueDepth: depths.mainQueueDepth,
    healthStatus: depths.dlqDepth === 0 ? "healthy" : "degraded",
    generatedAt: now.toISOString(),
  };
}

export function createControlHandler(deps: ControlDependencies) {
  const makeLogger = deps.loggerFactory ?? ((base) => createLogger(base));
  const now = deps.now ?? (() => new Date());

  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId =
      getHeader(event.headers, "x-correlation-id") ?? `ctrl_${randomUUID().slice(0, 12)}`;
    const method = event.requestContext.http.method.toUpperCase();
    const path = event.rawPath || event.requestContext.http.path || "/";
    const log = makeLogger({ component: "control", correlationId, method, path });

    let expectedKey: string;
    try {
      expectedKey = await deps.secrets.getSecret(deps.controlApiKeyParam);
    } catch (err) {
      log.error("Failed to load control API key from SSM", { err });
      return jsonResponse(500, { error: "configuration_error", correlationId });
    }

    const providedKey = getHeader(event.headers, "x-api-key");
    if (!verifyApiKey(providedKey, expectedKey)) {
      log.warn("Rejected unauthenticated control request");
      return jsonResponse(401, { error: "unauthorized", correlationId });
    }

    if (method === "GET" && path === "/stats") {
      const [events, followups, depths] = await Promise.all([
        deps.store.listInboxEvents(200),
        deps.store.listFollowups(100),
        deps.queueDepths
          ? deps.queueDepths.getDepths()
          : Promise.resolve({ mainQueueDepth: 0, dlqDepth: 0 }),
      ]);
      const pendingFollowups = followups.filter((f) => f.status === "PENDING").length;
      const stats = aggregateStats(events, pendingFollowups, depths, now());
      log.info("Computed gateway stats", { totalEvents: stats.totalEvents, dlqDepth: stats.dlqDepth });
      return jsonResponse(200, { stats, correlationId });
    }

    if (method === "GET" && path === "/inbox") {
      const limitParam = Number(event.queryStringParameters?.limit ?? 50);
      const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 50;
      const items = await deps.store.listInboxEvents(limit);
      log.info("Listed inbox events", { count: items.length });
      return jsonResponse(200, { items, count: items.length, correlationId });
    }

    if (method === "GET" && path === "/followups") {
      const items = await deps.store.listFollowups(50);
      const pendingCount = items.filter((f) => f.status === "PENDING").length;
      log.info("Listed follow-ups", { count: items.length, pendingCount });
      return jsonResponse(200, { items, count: items.length, pendingCount, correlationId });
    }

    if (method === "POST" && path === "/followups") {
      let raw: unknown;
      try {
        raw = JSON.parse(getRawBody(event));
      } catch {
        return jsonResponse(400, { error: "invalid_json", correlationId });
      }
      const parsed = CreateFollowupSchema.safeParse(raw);
      if (!parsed.success) {
        return jsonResponse(400, {
          error: "validation_failed",
          issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          correlationId,
        });
      }

      const current = now();
      const dueAt =
        parsed.data.dueAt ??
        new Date(current.getTime() + DEFAULT_FOLLOWUP_HOURS * 60 * 60 * 1000).toISOString();
      const followupId = `fup_${randomUUID().slice(0, 12)}`;

      const record = {
        followupId,
        leadId: parsed.data.leadId,
        note: parsed.data.note,
        dueAt,
        createdAt: current.toISOString(),
        status: "PENDING" as const,
      };
      await deps.store.createFollowup(record);
      log.info("Created follow-up reminder", { followupId, leadId: record.leadId, dueAt });
      return jsonResponse(201, { followup: record, correlationId });
    }

    const ackMatch = path.match(/^\/events\/([^/]+)\/ack$/);
    if (method === "POST" && ackMatch?.[1]) {
      const eventId = decodeURIComponent(ackMatch[1]);
      let note: string | undefined;
      const rawBody = getRawBody(event);
      if (rawBody.trim() !== "") {
        try {
          const parsed = AckEventSchema.safeParse(JSON.parse(rawBody));
          if (!parsed.success) {
            return jsonResponse(400, { error: "validation_failed", correlationId });
          }
          note = parsed.data.note;
        } catch {
          return jsonResponse(400, { error: "invalid_json", correlationId });
        }
      }

      const updated = await deps.store.ackEvent(eventId, note);
      if (!updated) {
        return jsonResponse(404, { error: "event_not_found", eventId, correlationId });
      }
      log.info("Acknowledged inbox event", { eventId });
      return jsonResponse(200, { acked: true, eventId, correlationId });
    }

    if (method === "GET" && path === "/links") {
      const items = await deps.store.listRedirectLinks(100);
      log.info("Listed redirect links", { count: items.length });
      return jsonResponse(200, { items, count: items.length, correlationId });
    }

    if (method === "POST" && path === "/links") {
      let raw: unknown;
      try {
        raw = JSON.parse(getRawBody(event));
      } catch {
        return jsonResponse(400, { error: "invalid_json", correlationId });
      }
      const parsed = CreateRedirectLinkSchema.safeParse(raw);
      if (!parsed.success) {
        return jsonResponse(400, {
          error: "validation_failed",
          issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
          correlationId,
        });
      }

      const existing = await deps.store.getRedirectLink(parsed.data.slug);
      const nowIso = now().toISOString();
      const record = {
        slug: parsed.data.slug,
        targetUrl: parsed.data.targetUrl,
        label: parsed.data.label,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      await deps.store.putRedirectLink(record);
      log.info("Saved tracked redirect link", { slug: record.slug, targetUrl: record.targetUrl });
      return jsonResponse(existing ? 200 : 201, { link: record, correlationId });
    }

    const deleteLinkMatch = path.match(/^\/links\/([^/]+)$/);
    if (method === "DELETE" && deleteLinkMatch?.[1]) {
      const slug = decodeURIComponent(deleteLinkMatch[1]);
      const deleted = await deps.store.deleteRedirectLink(slug);
      if (!deleted) {
        return jsonResponse(404, { error: "link_not_found", slug, correlationId });
      }
      log.info("Deleted tracked redirect link", { slug });
      return jsonResponse(200, { deleted: true, slug, correlationId });
    }

    return jsonResponse(404, { error: "not_found", correlationId });
  };
}

let cachedHandler: ReturnType<typeof createControlHandler> | undefined;

export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> => {
  if (!cachedHandler) {
    cachedHandler = createControlHandler({
      store: new DynamoDoormanStore(process.env.TABLE_NAME ?? ""),
      secrets: new SsmSecretProvider(),
      controlApiKeyParam: process.env.CONTROL_API_KEY_PARAM ?? "/doorman/control-api-key",
      queueDepths: new SqsQueueDepthProvider(process.env.QUEUE_URL, process.env.DLQ_URL),
    });
  }
  return cachedHandler(event);
};

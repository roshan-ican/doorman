import { randomUUID } from "node:crypto";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { isPreviewBot } from "../lib/bot-filter.js";
import { getHeader, getRawBody, jsonResponse } from "../lib/http.js";
import { createLogger, type Logger } from "../lib/logger.js";
import { SqsQueueClient, type QueueClient } from "../lib/queue.js";
import { VisitBeaconSchema, WebhookIngestSchema, type QueueEnvelope } from "../lib/schemas.js";
import { hashVisitorKey, verifyHmacSignature } from "../lib/security.js";
import { SsmSecretProvider, type SecretProvider } from "../lib/ssm.js";
import { DynamoDoormanStore, type DoormanStore } from "../lib/store.js";

const IDEMPOTENCY_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const DEFAULT_VISIT_DEBOUNCE_SECONDS = 30 * 60; // 30 minutes

export interface IngestDependencies {
  store: DoormanStore;
  queue: QueueClient;
  secrets: SecretProvider;
  webhookSecretParam: string;
  visitDebounceSeconds?: number;
  loggerFactory?: (base: Record<string, unknown>) => Logger;
  now?: () => Date;
}

export function createIngestHandler(deps: IngestDependencies) {
  const makeLogger = deps.loggerFactory ?? ((base) => createLogger(base));
  const now = deps.now ?? (() => new Date());
  const visitDebounceSeconds = deps.visitDebounceSeconds ?? DEFAULT_VISIT_DEBOUNCE_SECONDS;

  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const correlationId =
      getHeader(event.headers, "x-correlation-id") ?? `corr_${randomUUID().slice(0, 12)}`;
    const method = event.requestContext.http.method.toUpperCase();
    const path = event.rawPath || event.requestContext.http.path || "/";
    const log = makeLogger({ component: "ingest", correlationId, method, path });

    if (method === "OPTIONS") {
      return jsonResponse(204, {});
    }

    if (method === "GET" && path === "/health") {
      return jsonResponse(200, { ok: true, service: "doorman", correlationId });
    }

    if (method === "POST" && path === "/webhooks/ingest") {
      return handleSignedWebhook(event, correlationId, log, deps, now);
    }

    if (method === "POST" && path === "/webhooks/visit") {
      return handleVisitBeacon(event, correlationId, log, deps, visitDebounceSeconds, now);
    }

    log.warn("Route not found");
    return jsonResponse(404, { error: "not_found", correlationId });
  };
}

async function handleSignedWebhook(
  event: APIGatewayProxyEventV2,
  correlationId: string,
  log: Logger,
  deps: IngestDependencies,
  now: () => Date,
): Promise<APIGatewayProxyStructuredResultV2> {
  const rawBody = getRawBody(event);
  const signatureHeader =
    getHeader(event.headers, "x-doorman-signature") ?? getHeader(event.headers, "x-signature");
  const timestampHeader = getHeader(event.headers, "x-doorman-timestamp");

  let secret: string;
  try {
    secret = await deps.secrets.getSecret(deps.webhookSecretParam);
  } catch (err) {
    log.error("Failed to load webhook signing secret", { err });
    return jsonResponse(500, { error: "configuration_error", correlationId });
  }

  const verification = verifyHmacSignature({
    secret,
    rawBody,
    signatureHeader,
    timestampHeader,
    nowMs: now().getTime(),
  });

  if (!verification.valid) {
    log.warn("Rejected webhook due to invalid signature", { reason: verification.reason });
    return jsonResponse(401, {
      error: "unauthorized",
      reason: verification.reason,
      correlationId,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    log.warn("Rejected webhook due to malformed JSON");
    return jsonResponse(400, { error: "invalid_json", correlationId });
  }

  const parsed = WebhookIngestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    log.warn("Rejected webhook due to schema validation failure", {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
    return jsonResponse(400, {
      error: "validation_failed",
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      correlationId,
    });
  }

  const input = parsed.data;
  const claimed = await deps.store.claimInboundEvent(
    input.source,
    input.eventId,
    IDEMPOTENCY_TTL_SECONDS,
  );

  if (!claimed) {
    log.info("Duplicate inbound webhook deduplicated at edge", {
      source: input.source,
      eventId: input.eventId,
    });
    return jsonResponse(200, {
      accepted: true,
      deduplicated: true,
      eventId: input.eventId,
      correlationId,
    });
  }

  const envelope: QueueEnvelope = {
    correlationId,
    source: input.source,
    eventId: input.eventId,
    type: input.type,
    receivedAt: now().toISOString(),
    payload: input.payload,
  };

  /**
   * Crash-window trade-off (documented in README):
   * Between `claimInboundEvent` (DynamoDB) and `queue.enqueue` (SQS), a process crash
   * would leave a CLAIMED record without an SQS message. We mark status=ENQUEUED
   * immediately after enqueue succeeds so any stuck CLAIMED records are visible.
   */
  await deps.queue.enqueue(JSON.stringify(envelope), { correlationId });
  await deps.store.markEnqueued(input.source, input.eventId);

  log.info("Webhook verified, claimed, and enqueued", {
    source: input.source,
    eventId: input.eventId,
    type: input.type,
  });

  return jsonResponse(200, {
    accepted: true,
    deduplicated: false,
    eventId: input.eventId,
    correlationId,
  });
}

async function handleVisitBeacon(
  event: APIGatewayProxyEventV2,
  correlationId: string,
  log: Logger,
  deps: IngestDependencies,
  debounceSeconds: number,
  now: () => Date,
): Promise<APIGatewayProxyStructuredResultV2> {
  const userAgent =
    getHeader(event.headers, "user-agent") ?? event.requestContext.http.userAgent ?? "";

  if (isPreviewBot(userAgent)) {
    log.info("Ignored link-preview bot or crawler visit", { userAgent });
    return jsonResponse(200, { accepted: false, ignored: true, reason: "bot", correlationId });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(getRawBody(event));
  } catch {
    return jsonResponse(400, { error: "invalid_json", correlationId });
  }

  const parsed = VisitBeaconSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return jsonResponse(400, {
      error: "validation_failed",
      issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      correlationId,
    });
  }

  const visit = parsed.data;
  const visitorKey = hashVisitorKey({
    sessionId: visit.sessionId,
    sourceIp: event.requestContext.http.sourceIp,
    userAgent,
  });

  const isFresh = await deps.store.debounceVisit(visit.ref, visitorKey, debounceSeconds);
  if (!isFresh) {
    log.info("Debounced repeated tagged-link visit", { ref: visit.ref, path: visit.path });
    return jsonResponse(200, {
      accepted: true,
      debounced: true,
      ref: visit.ref,
      correlationId,
    });
  }

  const eventId = `visit_${visit.ref}_${visitorKey}_${Math.floor(now().getTime() / (debounceSeconds * 1000))}`;
  const envelope: QueueEnvelope = {
    correlationId,
    source: "visit-beacon",
    eventId,
    type: "tagged_link.visit",
    receivedAt: now().toISOString(),
    payload: {
      ref: visit.ref,
      path: visit.path,
      referrer: visit.referrer,
    },
  };

  await deps.queue.enqueue(JSON.stringify(envelope), { correlationId });
  log.info("Enqueued tagged-link visit alert", { ref: visit.ref, path: visit.path, eventId });

  return jsonResponse(200, {
    accepted: true,
    debounced: false,
    ref: visit.ref,
    eventId,
    correlationId,
  });
}

let cachedHandler: ReturnType<typeof createIngestHandler> | undefined;

export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> => {
  if (!cachedHandler) {
    cachedHandler = createIngestHandler({
      store: new DynamoDoormanStore(process.env.TABLE_NAME ?? ""),
      queue: new SqsQueueClient(process.env.QUEUE_URL ?? "", process.env.DLQ_URL ?? ""),
      secrets: new SsmSecretProvider(),
      webhookSecretParam: process.env.WEBHOOK_SECRET_PARAM ?? "/doorman/webhook-secret",
      visitDebounceSeconds: Number(process.env.VISIT_DEBOUNCE_SECONDS ?? DEFAULT_VISIT_DEBOUNCE_SECONDS),
    });
  }
  return cachedHandler(event);
};

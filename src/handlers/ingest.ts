import { randomUUID } from "node:crypto";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { isDatacenterScannerOrg, isPreviewBot } from "../lib/bot-filter.js";
import { IpWhoisGeoLookup, type GeoLookup } from "../lib/geo.js";
import { getHeader, getRawBody, jsonResponse } from "../lib/http.js";
import { isNamedRef, normalizeVisitInput, parseDeviceInfo } from "../lib/intelligence.js";
import { createLogger, type Logger } from "../lib/logger.js";
import { SqsQueueClient, type QueueClient } from "../lib/queue.js";
import {
  RedirectRefSchema,
  RedirectSlugSchema,
  VisitBeaconSchema,
  WebhookIngestSchema,
  type QueueEnvelope,
} from "../lib/schemas.js";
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
  redirectTargets?: Record<string, string>;
  geo?: GeoLookup;
  loggerFactory?: (base: Record<string, unknown>) => Logger;
  now?: () => Date;
}

export function createIngestHandler(deps: IngestDependencies) {
  const makeLogger = deps.loggerFactory ?? ((base) => createLogger(base));
  const now = deps.now ?? (() => new Date());
  const visitDebounceSeconds = deps.visitDebounceSeconds ?? DEFAULT_VISIT_DEBOUNCE_SECONDS;
  const geo = deps.geo ?? new IpWhoisGeoLookup();
  const resolvedDeps: IngestDependencies = { ...deps, geo };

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
      return handleSignedWebhook(event, correlationId, log, resolvedDeps, now);
    }

    if (method === "POST" && path === "/webhooks/visit") {
      return handleVisitBeacon(event, correlationId, log, resolvedDeps, visitDebounceSeconds, now);
    }

    const redirectMatch = path.match(/^\/r\/([^/]+)$/);
    if (method === "GET" && redirectMatch?.[1]) {
      return handleTrackedRedirect(
        event,
        decodeURIComponent(redirectMatch[1]),
        correlationId,
        log,
        resolvedDeps,
        visitDebounceSeconds,
        now,
      );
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
  const normalized = normalizeVisitInput({
    ref: visit.ref,
    path: visit.path,
    action: visit.action,
    label: visit.label,
  });

  const visitorKey = hashVisitorKey({
    visitorId: visit.visitorId,
    sessionId: visit.sessionId,
    sourceIp: event.requestContext.http.sourceIp,
    userAgent,
  });

  let resolvedRef = normalized.baseRef;
  if (!normalized.isNamedRef) {
    const knownRef = await deps.store.resolveVisitorKnownRef(visitorKey);
    if (knownRef) {
      resolvedRef = knownRef;
    }
  }

  const debounceKey = `${resolvedRef}:${normalized.action}:${visit.path}`;
  const isFresh = await deps.store.debounceVisit(debounceKey, visitorKey, debounceSeconds);
  if (!isFresh) {
    log.info("Debounced repeated tagged-link visit", {
      ref: resolvedRef,
      action: normalized.action,
      path: visit.path,
    });
    return jsonResponse(200, {
      accepted: true,
      debounced: true,
      ref: resolvedRef,
      action: normalized.action,
      correlationId,
    });
  }

  const receivedAt = now().toISOString();
  const geoHint = await (deps.geo ?? new IpWhoisGeoLookup()).resolve({
    sourceIp: event.requestContext.http.sourceIp,
    timezone: visit.timezone,
  });

  // Ignore headless link-safety scanners (Meta, AWS, ByteDance, etc.) on passive page visits
  const networkOrg = geoHint?.rawOrg ?? geoHint?.org;
  if (normalized.action === "visit" && isDatacenterScannerOrg(networkOrg)) {
    log.info("Ignored datacenter/link-scanner passive visit", {
      ref: resolvedRef,
      org: networkOrg,
      location: geoHint?.display,
    });
    return jsonResponse(200, {
      accepted: false,
      ignored: true,
      reason: "datacenter_scanner",
      correlationId,
    });
  }

  const profile = await deps.store.recordVisitorActivity({
    ref: resolvedRef,
    visitorKey,
    kind: normalized.action,
    nowIso: receivedAt,
    sessionId: visit.sessionId,
    journeyStep: normalized.journeyStep,
    locationDisplay: geoHint?.display,
    sessionGapSeconds: debounceSeconds,
  });

  const pathSlug =
    visit.path
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 24) || "root";
  const eventId = `visit_${resolvedRef}_${normalized.action}_${pathSlug}_${visitorKey}_${Math.floor(now().getTime() / (debounceSeconds * 1000))}`;
  const envelope: QueueEnvelope = {
    correlationId,
    source: "visit-beacon",
    eventId,
    type: "tagged_link.visit",
    receivedAt,
    payload: {
      ref: resolvedRef,
      rawRef: visit.ref,
      path: visit.path,
      action: normalized.action,
      label: normalized.label,
      referrer: visit.referrer,
      device: parseDeviceInfo(userAgent),
      ...(visit.timezone ? { timezone: visit.timezone } : {}),
      ...(geoHint?.display ? { location: geoHint.display } : {}),
      ...(geoHint?.org ? { org: geoHint.org } : {}),
      ...(geoHint?.rawOrg ? { network: geoHint.rawOrg } : {}),
      ...(geoHint?.domain ? { networkDomain: geoHint.domain } : {}),
      ...(geoHint?.networkType ? { networkType: geoHint.networkType } : {}),
      ...(geoHint?.ipTimezone ? { ipTimezone: geoHint.ipTimezone } : {}),
      ...(geoHint?.vpnDetected ? { vpnDetected: true } : {}),
      ...(geoHint?.vpnReason ? { vpnReason: geoHint.vpnReason } : {}),
      ...(geoHint?.likelyLocation ? { likelyLocation: geoHint.likelyLocation } : {}),
      profile,
    },
  };

  await deps.queue.enqueue(JSON.stringify(envelope), { correlationId });
  log.info("Enqueued intelligent visit alert", {
    ref: resolvedRef,
    action: normalized.action,
    path: visit.path,
    visitCount: profile.visitCount,
    cvClickCount: profile.cvClickCount,
    eventId,
  });

  return jsonResponse(200, {
    accepted: true,
    debounced: false,
    ref: resolvedRef,
    action: normalized.action,
    visitCount: profile.visitCount,
    eventId,
    correlationId,
  });
}

async function handleTrackedRedirect(
  event: APIGatewayProxyEventV2,
  rawSlug: string,
  correlationId: string,
  log: Logger,
  deps: IngestDependencies,
  debounceSeconds: number,
  now: () => Date,
): Promise<APIGatewayProxyStructuredResultV2> {
  const slugParsed = RedirectSlugSchema.safeParse(rawSlug);
  if (!slugParsed.success) {
    return jsonResponse(404, { error: "link_not_found", correlationId });
  }
  const slug = slugParsed.data;

  const storedLink = await deps.store.getRedirectLink(slug);
  const targetUrl = storedLink?.targetUrl ?? deps.redirectTargets?.[slug];
  if (!targetUrl) {
    log.warn("Unknown redirect slug requested", { slug });
    return jsonResponse(404, { error: "link_not_found", slug, correlationId });
  }

  const rawRef = event.queryStringParameters?.ref;
  const refParsed = rawRef ? RedirectRefSchema.safeParse(rawRef) : undefined;
  const ref = refParsed?.success ? refParsed.data : "direct";

  const userAgent =
    getHeader(event.headers, "user-agent") ?? event.requestContext.http.userAgent ?? "";
  const referrer = getHeader(event.headers, "referer") ?? "";

  if (isPreviewBot(userAgent)) {
    log.info("Redirected preview bot without alerting", { slug, ref, userAgent });
  } else {
    try {
      const visitorKey = hashVisitorKey({
        sourceIp: event.requestContext.http.sourceIp,
        userAgent,
      });

      let resolvedRef = ref;
      if (!isNamedRef(resolvedRef)) {
        const knownRef = await deps.store.resolveVisitorKnownRef(visitorKey);
        if (knownRef) {
          resolvedRef = knownRef;
        }
      }

      const isFresh = await deps.store.debounceVisit(
        `r:${slug}:${resolvedRef}`,
        visitorKey,
        debounceSeconds,
      );

      if (isFresh) {
        const receivedAt = now().toISOString();
        const geoHint = await (deps.geo ?? new IpWhoisGeoLookup()).resolve({
          sourceIp: event.requestContext.http.sourceIp,
        });
        const networkOrg = geoHint?.rawOrg ?? geoHint?.org;
        if (isDatacenterScannerOrg(networkOrg)) {
          log.info("Redirected datacenter/link-scanner without alerting", {
            slug,
            ref: resolvedRef,
            org: networkOrg,
          });
        } else {
          const linkLabel = storedLink?.label ?? slug;
          const profile = await deps.store.recordVisitorActivity({
            ref: resolvedRef,
            visitorKey,
            kind: "redirect",
            nowIso: receivedAt,
            linkSlug: linkLabel,
            journeyStep: `Opened ${linkLabel} (/r/${slug})`,
            locationDisplay: geoHint?.display,
            sessionGapSeconds: debounceSeconds,
          });
          const eventId = `redir_${slug}_${resolvedRef}_${visitorKey}_${Math.floor(now().getTime() / (debounceSeconds * 1000))}`;
          const envelope: QueueEnvelope = {
            correlationId,
            source: "redirect-link",
            eventId,
            type: "redirect.click",
            receivedAt,
            payload: {
              slug,
              ref: resolvedRef,
              targetUrl,
              ...(storedLink?.label ? { label: storedLink.label } : {}),
              ...(referrer ? { referrer } : {}),
              device: parseDeviceInfo(userAgent),
              ...(geoHint?.display ? { location: geoHint.display } : {}),
              ...(geoHint?.org ? { org: geoHint.org } : {}),
              profile,
            },
          };
          await deps.queue.enqueue(JSON.stringify(envelope), { correlationId });
          log.info("Enqueued tracked redirect click", {
            slug,
            ref: resolvedRef,
            visitCount: profile.visitCount,
            eventId,
          });
        }
      } else {
        log.info("Debounced repeated redirect click", { slug, ref: resolvedRef });
      }
    } catch (err) {
      // Fail-open on tracking errors so resume/portfolio visitors still reach the destination
      log.error("Failed to record redirect click; proceeding with 302", { slug, ref, err });
    }
  }

  return {
    statusCode: 302,
    headers: {
      location: targetUrl,
      "cache-control": "no-store, no-cache, must-revalidate",
    },
    body: "",
  };
}

function parseRedirectTargetsEnv(raw?: string): Record<string, string> {
  if (!raw || raw.trim() === "") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === "string" && (val.startsWith("https://") || val.startsWith("http://"))) {
        result[key] = val;
      }
    }
    return result;
  } catch {
    return {};
  }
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
      redirectTargets: parseRedirectTargetsEnv(process.env.REDIRECT_TARGETS_JSON),
    });
  }
  return cachedHandler(event);
};

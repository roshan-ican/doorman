import { randomUUID } from "node:crypto";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { getHeader, getRawBody, jsonResponse } from "../lib/http.js";
import { createLogger, type Logger } from "../lib/logger.js";
import { AckEventSchema, CreateFollowupSchema, CreateRedirectLinkSchema } from "../lib/schemas.js";
import { verifyApiKey } from "../lib/security.js";
import { SsmSecretProvider, type SecretProvider } from "../lib/ssm.js";
import { DynamoDoormanStore, type DoormanStore } from "../lib/store.js";

const DEFAULT_FOLLOWUP_HOURS = 48;

export interface ControlDependencies {
  store: DoormanStore;
  secrets: SecretProvider;
  controlApiKeyParam: string;
  loggerFactory?: (base: Record<string, unknown>) => Logger;
  now?: () => Date;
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

    if (method === "GET" && path === "/inbox") {
      const limitParam = Number(event.queryStringParameters?.limit ?? 50);
      const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 50;
      const items = await deps.store.listInboxEvents(limit);
      log.info("Listed inbox events", { count: items.length });
      return jsonResponse(200, { items, count: items.length, correlationId });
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
    });
  }
  return cachedHandler(event);
};

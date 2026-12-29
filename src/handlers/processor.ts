import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent, SQSRecord } from "aws-lambda";
import {
  buildRedirectAlert,
  buildVisitAlert,
  normalizeVisitInput,
  type VisitAction,
  type VisitorProfileSnapshot,
} from "../lib/intelligence.js";
import { createLogger, type Logger } from "../lib/logger.js";
import { SqsQueueClient, type QueueClient } from "../lib/queue.js";
import { QueueEnvelopeSchema, type QueueEnvelope } from "../lib/schemas.js";
import { SsmSecretProvider } from "../lib/ssm.js";
import { DynamoDoormanStore, type DoormanStore } from "../lib/store.js";
import { TelegramNotifier, type Notifier } from "../lib/telegram.js";

const ALERT_GUARD_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface ProcessorDependencies {
  store: DoormanStore;
  queue: QueueClient;
  notifier: Notifier;
  loggerFactory?: (base: Record<string, unknown>) => Logger;
}

export function createProcessorHandler(deps: ProcessorDependencies) {
  const makeLogger = deps.loggerFactory ?? ((base) => createLogger(base));

  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const batchItemFailures: SQSBatchItemFailure[] = [];

    for (const record of event.Records) {
      const correlationId =
        record.messageAttributes?.correlationId?.stringValue ?? `sqs_${record.messageId}`;
      const log = makeLogger({
        component: "processor",
        correlationId,
        sqsMessageId: record.messageId,
      });

      const parsed = parseEnvelope(record);
      if (!parsed.ok) {
        /**
         * Poison-message handling:
         * Never silently ack-and-drop malformed payloads. Explicitly forward to the DLQ
         * with structured failure metadata so healthy messages in the batch are not blocked.
         * If forwarding to DLQ itself fails, report as batchItemFailure so SQS redrives it.
         */
        try {
          await deps.queue.sendToDlq(
            JSON.stringify({
              error: parsed.reason,
              originalMessageId: record.messageId,
              correlationId,
              rawBody: record.body,
              quarantinedAt: new Date().toISOString(),
            }),
            {
              correlationId,
              reason: parsed.reason,
              originalMessageId: record.messageId,
            },
          );
          log.warn("Poison message quarantined to DLQ", { reason: parsed.reason });
        } catch (dlqErr) {
          log.error("Failed to forward poison message to DLQ; requesting SQS retry", {
            err: dlqErr,
          });
          batchItemFailures.push({ itemIdentifier: record.messageId });
        }
        continue;
      }

      const envelope = parsed.envelope;
      const itemLog = log.child({
        correlationId: envelope.correlationId,
        source: envelope.source,
        eventId: envelope.eventId,
        type: envelope.type,
      });

      try {
        await deps.store.putInboxEvent({
          eventId: envelope.eventId,
          source: envelope.source,
          type: envelope.type,
          correlationId: envelope.correlationId,
          receivedAt: envelope.receivedAt,
          payload: envelope.payload,
          status: "UNREAD",
        });

        // Stage 2 (Processor) idempotency guard: guarantees SQS at-least-once
        // redeliveries or partial-batch retries never double-alert Telegram.
        const wonAlertClaim = await deps.store.claimAlertOnce(
          envelope.source,
          envelope.eventId,
          ALERT_GUARD_TTL_SECONDS,
        );

        if (!wonAlertClaim) {
          itemLog.info("Alert already delivered for event; skipping duplicate SQS delivery");
          continue;
        }

        try {
          const alertContent = formatAlertContent(envelope);
          await deps.notifier.sendAlert({
            title: alertContent.title,
            source: envelope.source,
            eventId: envelope.eventId,
            type: envelope.type,
            correlationId: envelope.correlationId,
            summary: alertContent.summary,
            formattedText: alertContent.formattedText,
          });
          itemLog.info("Event stored and single alert delivered");
        } catch (notifyErr) {
          // Release alert claim so SQS retry can re-attempt delivery
          await deps.store.releaseAlertClaim(envelope.source, envelope.eventId);
          throw notifyErr;
        }
      } catch (err) {
        itemLog.error("Transient failure processing SQS record; returning batchItemFailure", {
          err,
        });
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }

    return { batchItemFailures };
  };
}

function parseEnvelope(
  record: SQSRecord,
): { ok: true; envelope: QueueEnvelope } | { ok: false; reason: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(record.body);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  const parsed = QueueEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reason: `schema_validation_failed:${parsed.error.issues.map((i) => i.path.join(".")).join(",")}`,
    };
  }

  return { ok: true, envelope: parsed.data };
}

function formatAlertContent(envelope: QueueEnvelope): {
  title: string;
  summary: string;
  formattedText?: string;
} {
  if (envelope.type === "tagged_link.visit") {
    const rawRef = String(envelope.payload.ref ?? "unknown");
    const path = String(envelope.payload.path ?? "/");
    const rawAction = envelope.payload.action as VisitAction | undefined;
    const rawLabel = envelope.payload.label ? String(envelope.payload.label) : undefined;
    const normalized = normalizeVisitInput({
      ref: rawRef,
      path,
      action: rawAction,
      label: rawLabel,
    });
    const profile = envelope.payload.profile as Partial<VisitorProfileSnapshot> | undefined;
    const scored = buildVisitAlert({
      baseRef: normalized.baseRef,
      path,
      action: normalized.action,
      label: normalized.label,
      referrer: envelope.payload.referrer ? String(envelope.payload.referrer) : undefined,
      device: envelope.payload.device ? String(envelope.payload.device) : undefined,
      timezone: envelope.payload.timezone ? String(envelope.payload.timezone) : undefined,
      location: envelope.payload.location ? String(envelope.payload.location) : undefined,
      org: envelope.payload.org ? String(envelope.payload.org) : undefined,
      vpnDetected: Boolean(envelope.payload.vpnDetected),
      likelyLocation: envelope.payload.likelyLocation
        ? String(envelope.payload.likelyLocation)
        : undefined,
      receivedAt: envelope.receivedAt,
      profile,
    });
    return {
      title: scored.title,
      summary: scored.summary,
      formattedText: scored.formattedText,
    };
  }

  if (envelope.type === "redirect.click") {
    const slug = String(envelope.payload.slug ?? "unknown");
    const ref = String(envelope.payload.ref ?? "direct");
    const targetUrl = String(envelope.payload.targetUrl ?? "");
    const label = envelope.payload.label ? String(envelope.payload.label) : undefined;
    const referrer = envelope.payload.referrer ? String(envelope.payload.referrer) : undefined;
    const device = envelope.payload.device ? String(envelope.payload.device) : undefined;
    const location = envelope.payload.location ? String(envelope.payload.location) : undefined;
    const org = envelope.payload.org ? String(envelope.payload.org) : undefined;
    const profile = envelope.payload.profile as Partial<VisitorProfileSnapshot> | undefined;
    const scored = buildRedirectAlert({
      slug,
      ref,
      targetUrl,
      label,
      referrer,
      device,
      location,
      org,
      receivedAt: envelope.receivedAt,
      profile,
    });
    return {
      title: scored.title,
      summary: scored.summary,
      formattedText: scored.formattedText,
    };
  }

  const keys = Object.keys(envelope.payload).slice(0, 6);
  return {
    title: `Webhook Received (${envelope.source})`,
    summary: keys.length === 0 ? "No payload fields." : `Fields: ${keys.join(", ")}`,
  };
}

let cachedHandler: ReturnType<typeof createProcessorHandler> | undefined;

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  if (!cachedHandler) {
    const secrets = new SsmSecretProvider();
    const botTokenParam = process.env.TELEGRAM_BOT_TOKEN_PARAM ?? "/doorman/telegram-bot-token";
    const chatIdParam = process.env.TELEGRAM_CHAT_ID_PARAM ?? "/doorman/telegram-chat-id";

    cachedHandler = createProcessorHandler({
      store: new DynamoDoormanStore(process.env.TABLE_NAME ?? ""),
      queue: new SqsQueueClient(process.env.QUEUE_URL ?? "", process.env.DLQ_URL ?? ""),
      notifier: new TelegramNotifier(async () => ({
        botToken: await secrets.getSecret(botTokenParam),
        chatId: await secrets.getSecret(chatIdParam),
      })),
    });
  }
  return cachedHandler(event);
};

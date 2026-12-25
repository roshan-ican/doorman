import { randomUUID } from "node:crypto";
import { createLogger, type Logger } from "../lib/logger.js";
import { SsmSecretProvider } from "../lib/ssm.js";
import { DynamoDoormanStore, type DoormanStore } from "../lib/store.js";
import { TelegramNotifier, type Notifier } from "../lib/telegram.js";

export interface SchedulerEvent {
  mode?: "health" | "followups";
}

export interface SchedulerDependencies {
  store: DoormanStore;
  notifier: Notifier;
  healthCheckUrl?: string;
  fetchImpl?: typeof fetch;
  loggerFactory?: (base: Record<string, unknown>) => Logger;
  now?: () => Date;
}

export function createSchedulerHandler(deps: SchedulerDependencies) {
  const makeLogger = deps.loggerFactory ?? ((base) => createLogger(base));
  const now = deps.now ?? (() => new Date());
  const fetchImpl = deps.fetchImpl ?? fetch;

  return async (event: SchedulerEvent): Promise<{ mode: string; alerted: number; healthy?: boolean }> => {
    const correlationId = `sched_${randomUUID().slice(0, 12)}`;
    const mode = event.mode ?? "followups";
    const log = makeLogger({ component: "scheduler", correlationId, mode });

    if (mode === "health") {
      if (!deps.healthCheckUrl) {
        log.info("Health check heartbeat (no external URL configured)");
        return { mode, alerted: 0, healthy: true };
      }

      try {
        const res = await fetchImpl(deps.healthCheckUrl, { method: "GET" });
        if (!res.ok) {
          await deps.notifier.sendAlert({
            title: "Health Check Failed",
            source: "scheduler",
            eventId: `health_${Math.floor(now().getTime() / 60000)}`,
            type: "health.degraded",
            correlationId,
            summary: `Target returned HTTP ${res.status}`,
          });
          log.warn("Health check failed", { status: res.status });
          return { mode, alerted: 1, healthy: false };
        }
        log.info("Health check passed", { status: res.status });
        return { mode, alerted: 0, healthy: true };
      } catch (err) {
        log.error("Health check threw network error", { err });
        await deps.notifier.sendAlert({
          title: "Health Check Unreachable",
          source: "scheduler",
          eventId: `health_${Math.floor(now().getTime() / 60000)}`,
          type: "health.unreachable",
          correlationId,
          summary: "Endpoint did not respond to 5-minute health ping.",
        });
        return { mode, alerted: 1, healthy: false };
      }
    }

    const due = await deps.store.listDueFollowups(now().toISOString(), 25);
    let alerted = 0;

    for (const item of due) {
      const claimed = await deps.store.markFollowupAlerted(item.followupId);
      if (!claimed) continue;

      await deps.notifier.sendAlert({
        title: `Follow-up Due (${item.leadId})`,
        source: "scheduler",
        eventId: item.followupId,
        type: "followup.due",
        correlationId,
        summary: `${item.note}\nDue: ${item.dueAt}`,
      });
      alerted += 1;
    }

    log.info("Processed due follow-ups", { checked: due.length, alerted });
    return { mode, alerted };
  };
}

let cachedHandler: ReturnType<typeof createSchedulerHandler> | undefined;

export const handler = async (event: SchedulerEvent) => {
  if (!cachedHandler) {
    const secrets = new SsmSecretProvider();
    const botTokenParam = process.env.TELEGRAM_BOT_TOKEN_PARAM ?? "/doorman/telegram-bot-token";
    const chatIdParam = process.env.TELEGRAM_CHAT_ID_PARAM ?? "/doorman/telegram-chat-id";

    cachedHandler = createSchedulerHandler({
      store: new DynamoDoormanStore(process.env.TABLE_NAME ?? ""),
      notifier: new TelegramNotifier(async () => ({
        botToken: await secrets.getSecret(botTokenParam),
        chatId: await secrets.getSecret(chatIdParam),
      })),
      healthCheckUrl: process.env.HEALTH_CHECK_URL,
    });
  }
  return cachedHandler(event);
};

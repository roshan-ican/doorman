import type { SQSEvent, SQSRecord } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { createProcessorHandler } from "../src/handlers/processor.js";
import { createLogger } from "../src/lib/logger.js";
import { InMemoryDoormanStore, InMemoryQueueClient } from "../src/lib/memory-store.js";
import { TransientNotificationError, type AlertMessage, type Notifier } from "../src/lib/telegram.js";

function sqsRecord(id: string, body: string): SQSRecord {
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

function validEnvelope(eventId: string) {
  return JSON.stringify({
    correlationId: `corr_${eventId}`,
    source: "stripe",
    eventId,
    type: "invoice.paid",
    receivedAt: new Date().toISOString(),
    payload: { amount: 1000 },
  });
}

describe("Processor Lambda handler", () => {
  it("prevents duplicate alerts on SQS at-least-once redelivery (Stage 2 guard)", async () => {
    const store = new InMemoryDoormanStore();
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];
    const notifier: Notifier = {
      async sendAlert(msg) {
        alerts.push(msg);
      },
    };

    const handler = createProcessorHandler({
      store,
      queue,
      notifier,
      loggerFactory: (base) => createLogger(base, () => {}),
    });

    const body = validEnvelope("evt_sqs_dup");
    const event: SQSEvent = {
      Records: [sqsRecord("m1", body), sqsRecord("m2-redelivery", body)],
    };

    const res = await handler(event);
    expect(res.batchItemFailures).toEqual([]);
    expect(alerts).toHaveLength(1);
    expect(await store.listInboxEvents()).toHaveLength(1);
  });

  it("routes poison payloads to DLQ without blocking healthy messages in the same batch", async () => {
    const store = new InMemoryDoormanStore();
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];
    const notifier: Notifier = {
      async sendAlert(msg) {
        alerts.push(msg);
      },
    };

    const handler = createProcessorHandler({
      store,
      queue,
      notifier,
      loggerFactory: (base) => createLogger(base, () => {}),
    });

    const event: SQSEvent = {
      Records: [
        sqsRecord("m-bad-json", "{not valid json"),
        sqsRecord("m-bad-schema", JSON.stringify({ missing: "fields" })),
        sqsRecord("m-good", validEnvelope("evt_healthy")),
      ],
    };

    const res = await handler(event);
    expect(res.batchItemFailures).toEqual([]);
    expect(queue.dlq).toHaveLength(2);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.eventId).toBe("evt_healthy");
  });

  it("returns batchItemFailures on transient notifier error and releases alert claim for retry", async () => {
    const store = new InMemoryDoormanStore();
    const queue = new InMemoryQueueClient();
    let attempts = 0;
    const alerts: AlertMessage[] = [];

    const notifier: Notifier = {
      async sendAlert(msg) {
        attempts += 1;
        if (attempts === 1) {
          throw new TransientNotificationError("Telegram 429 rate limited", 429);
        }
        alerts.push(msg);
      },
    };

    const handler = createProcessorHandler({
      store,
      queue,
      notifier,
      loggerFactory: (base) => createLogger(base, () => {}),
    });

    const body = validEnvelope("evt_retry_ok");

    const firstAttempt = await handler({ Records: [sqsRecord("m-retry", body)] });
    expect(firstAttempt.batchItemFailures).toEqual([{ itemIdentifier: "m-retry" }]);
    expect(alerts).toHaveLength(0);

    // SQS retries the same message -> succeeds on second attempt because alert claim was released
    const secondAttempt = await handler({ Records: [sqsRecord("m-retry", body)] });
    expect(secondAttempt.batchItemFailures).toEqual([]);
    expect(alerts).toHaveLength(1);
  });

  it("formats redirect.click events into clear Telegram alerts", async () => {
    const store = new InMemoryDoormanStore();
    const queue = new InMemoryQueueClient();
    const alerts: AlertMessage[] = [];
    const handler = createProcessorHandler({
      store,
      queue,
      notifier: {
        async sendAlert(msg) {
          alerts.push(msg);
        },
      },
      loggerFactory: (base) => createLogger(base, () => {}),
    });

    const body = JSON.stringify({
      correlationId: "corr_redir",
      source: "redirect-link",
      eventId: "redir_github_resume_abc_1",
      type: "redirect.click",
      receivedAt: new Date().toISOString(),
      payload: {
        slug: "github",
        ref: "resume",
        targetUrl: "https://github.com/roshan-ican",
        label: "GitHub",
      },
    });

    const res = await handler({ Records: [sqsRecord("m-redir", body)] });
    expect(res.batchItemFailures).toEqual([]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.title).toContain("Hey Roshan");
    expect(alerts[0]!.title).toContain("GitHub");
    expect(alerts[0]!.summary).toContain("https://github.com/roshan-ican");
    expect(alerts[0]!.summary).toContain("/r/github?ref=resume");
  });
});

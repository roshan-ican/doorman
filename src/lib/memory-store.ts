import { randomUUID } from "node:crypto";
import type { QueueClient, QueueMessageAttributes } from "./queue.js";
import type { DoormanStore, FollowupRecord, InboxEventRecord } from "./store.js";

/**
 * Deterministic in-memory store for fast unit tests and the local chaos demo
 * (zero AWS credentials or network calls required).
 */
export class InMemoryDoormanStore implements DoormanStore {
  readonly inboundClaims = new Map<string, { status: string; expiresAt: number }>();
  readonly alertClaims = new Map<string, number>();
  readonly visitDebounces = new Map<string, number>();
  readonly inbox = new Map<string, InboxEventRecord>();
  readonly followups = new Map<string, FollowupRecord>();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  async claimInboundEvent(source: string, eventId: string, ttlSeconds: number): Promise<boolean> {
    const key = `${source}#${eventId}`;
    const existing = this.inboundClaims.get(key);
    if (existing && existing.expiresAt > this.nowMs()) {
      return false;
    }
    this.inboundClaims.set(key, {
      status: "CLAIMED",
      expiresAt: this.nowMs() + ttlSeconds * 1000,
    });
    return true;
  }

  async markEnqueued(source: string, eventId: string): Promise<void> {
    const key = `${source}#${eventId}`;
    const existing = this.inboundClaims.get(key);
    if (existing) {
      existing.status = "ENQUEUED";
    }
  }

  async claimAlertOnce(source: string, eventId: string, ttlSeconds: number): Promise<boolean> {
    const key = `${source}#${eventId}`;
    const exp = this.alertClaims.get(key);
    if (exp && exp > this.nowMs()) {
      return false;
    }
    this.alertClaims.set(key, this.nowMs() + ttlSeconds * 1000);
    return true;
  }

  async releaseAlertClaim(source: string, eventId: string): Promise<void> {
    this.alertClaims.delete(`${source}#${eventId}`);
  }

  async debounceVisit(ref: string, visitorKey: string, ttlSeconds: number): Promise<boolean> {
    const key = `${ref}#${visitorKey}`;
    const exp = this.visitDebounces.get(key);
    if (exp && exp > this.nowMs()) {
      return false;
    }
    this.visitDebounces.set(key, this.nowMs() + ttlSeconds * 1000);
    return true;
  }

  async putInboxEvent(event: InboxEventRecord): Promise<void> {
    if (!this.inbox.has(event.eventId)) {
      this.inbox.set(event.eventId, { ...event });
    }
  }

  async listInboxEvents(limit = 50): Promise<InboxEventRecord[]> {
    return Array.from(this.inbox.values())
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, limit);
  }

  async ackEvent(eventId: string, note?: string): Promise<boolean> {
    const existing = this.inbox.get(eventId);
    if (!existing) return false;
    existing.status = "ACKED";
    existing.ackedAt = new Date(this.nowMs()).toISOString();
    if (note) existing.ackNote = note;
    return true;
  }

  async createFollowup(followup: FollowupRecord): Promise<void> {
    this.followups.set(followup.followupId, { ...followup });
  }

  async listDueFollowups(nowIso: string, limit = 25): Promise<FollowupRecord[]> {
    return Array.from(this.followups.values())
      .filter((f) => f.status === "PENDING" && f.dueAt <= nowIso)
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .slice(0, limit);
  }

  async markFollowupAlerted(followupId: string): Promise<boolean> {
    const existing = this.followups.get(followupId);
    if (!existing || existing.status !== "PENDING") return false;
    existing.status = "ALERTED";
    existing.alertedAt = new Date(this.nowMs()).toISOString();
    return true;
  }
}

export interface QueuedMessage {
  messageId: string;
  body: string;
  attributes?: QueueMessageAttributes;
}

export class InMemoryQueueClient implements QueueClient {
  readonly mainQueue: QueuedMessage[] = [];
  readonly dlq: QueuedMessage[] = [];

  async enqueue(body: string, attributes?: QueueMessageAttributes): Promise<string> {
    const messageId = `msg-${randomUUID().slice(0, 8)}`;
    this.mainQueue.push({ messageId, body, attributes });
    return messageId;
  }

  async sendToDlq(body: string, attributes?: QueueMessageAttributes): Promise<string> {
    const messageId = `dlq-${randomUUID().slice(0, 8)}`;
    this.dlq.push({ messageId, body, attributes });
    return messageId;
  }
}

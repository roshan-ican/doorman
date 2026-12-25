import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

export interface InboxEventRecord {
  eventId: string;
  source: string;
  type: string;
  correlationId: string;
  receivedAt: string;
  payload: Record<string, unknown>;
  status: "UNREAD" | "ACKED";
  ackedAt?: string;
  ackNote?: string;
}

export interface FollowupRecord {
  followupId: string;
  leadId: string;
  note: string;
  dueAt: string;
  createdAt: string;
  status: "PENDING" | "ALERTED";
  alertedAt?: string;
}

export interface DoormanStore {
  /**
   * Stage 1 (Ingest) idempotency claim.
   * Returns true if newly claimed, false if duplicate.
   */
  claimInboundEvent(source: string, eventId: string, ttlSeconds: number): Promise<boolean>;

  /** Marks a Stage 1 claim as successfully enqueued to SQS. */
  markEnqueued(source: string, eventId: string): Promise<void>;

  /**
   * Stage 2 (Processor) alert idempotency guard.
   * Prevents duplicate SQS deliveries or retries from double-alerting.
   * Returns true if this invocation won the right to alert, false if already alerted.
   */
  claimAlertOnce(source: string, eventId: string, ttlSeconds: number): Promise<boolean>;

  /**
   * Releases the Stage 2 alert claim if sending the alert failed with a transient error,
   * so the SQS retry can attempt delivery again.
   */
  releaseAlertClaim(source: string, eventId: string): Promise<void>;

  /**
   * Debounces repeated `?ref=` visits from the same visitor/session within ttlSeconds.
   * Returns true if fresh visit (should alert), false if debounced.
   */
  debounceVisit(ref: string, visitorKey: string, ttlSeconds: number): Promise<boolean>;

  putInboxEvent(event: InboxEventRecord): Promise<void>;
  listInboxEvents(limit?: number): Promise<InboxEventRecord[]>;
  ackEvent(eventId: string, note?: string): Promise<boolean>;

  createFollowup(followup: FollowupRecord): Promise<void>;
  listDueFollowups(nowIso: string, limit?: number): Promise<FollowupRecord[]>;
  markFollowupAlerted(followupId: string): Promise<boolean>;
}

function isConditionalCheckError(err: unknown): boolean {
  return (
    err instanceof ConditionalCheckFailedException ||
    (typeof err === "object" &&
      err !== null &&
      "name" in err &&
      (err as { name: string }).name === "ConditionalCheckFailedException")
  );
}

export class DynamoDoormanStore implements DoormanStore {
  private readonly doc: DynamoDBDocumentClient;

  constructor(
    private readonly tableName: string,
    client?: DynamoDBClient,
  ) {
    this.doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  async claimInboundEvent(source: string, eventId: string, ttlSeconds: number): Promise<boolean> {
    const nowSec = Math.floor(Date.now() / 1000);
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: `IDEMP#${source}#${eventId}`,
            SK: "CLAIM",
            status: "CLAIMED",
            claimedAt: new Date().toISOString(),
            ttl: nowSec + ttlSeconds,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckError(err)) return false;
      throw err;
    }
  }

  async markEnqueued(source: string, eventId: string): Promise<void> {
    await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: `IDEMP#${source}#${eventId}`, SK: "CLAIM" },
        UpdateExpression: "SET #status = :enqueued, enqueuedAt = :now",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":enqueued": "ENQUEUED",
          ":now": new Date().toISOString(),
        },
      }),
    );
  }

  async claimAlertOnce(source: string, eventId: string, ttlSeconds: number): Promise<boolean> {
    const nowSec = Math.floor(Date.now() / 1000);
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: `ALERT#${source}#${eventId}`,
            SK: "SENT",
            alertedAt: new Date().toISOString(),
            ttl: nowSec + ttlSeconds,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckError(err)) return false;
      throw err;
    }
  }

  async releaseAlertClaim(source: string, eventId: string): Promise<void> {
    // Overwrite with an expired TTL or delete? Better: delete via Update/Delete.
    // Using UpdateCommand with a short TTL isn't immediate, so we remove the item via conditional delete.
    const { DeleteCommand } = await import("@aws-sdk/lib-dynamodb");
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `ALERT#${source}#${eventId}`, SK: "SENT" },
      }),
    );
  }

  async debounceVisit(ref: string, visitorKey: string, ttlSeconds: number): Promise<boolean> {
    const nowSec = Math.floor(Date.now() / 1000);
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: `VISIT#${ref}#${visitorKey}`,
            SK: "DEBOUNCE",
            seenAt: new Date().toISOString(),
            ttl: nowSec + ttlSeconds,
          },
          ConditionExpression: "attribute_not_exists(PK) OR #ttl < :nowSec",
          ExpressionAttributeNames: { "#ttl": "ttl" },
          ExpressionAttributeValues: { ":nowSec": nowSec },
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckError(err)) return false;
      throw err;
    }
  }

  async putInboxEvent(event: InboxEventRecord): Promise<void> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: `EVENT#${event.eventId}`,
            SK: "META",
            GSI1PK: "INBOX",
            GSI1SK: `${event.receivedAt}#${event.eventId}`,
            ...event,
          },
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
    } catch (err) {
      // Idempotent write: if SQS redelivers, keep existing record intact
      if (isConditionalCheckError(err)) return;
      throw err;
    }
  }

  async listInboxEvents(limit = 50): Promise<InboxEventRecord[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": "INBOX" },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (res.Items ?? []).map((item) => ({
      eventId: String(item.eventId),
      source: String(item.source),
      type: String(item.type),
      correlationId: String(item.correlationId),
      receivedAt: String(item.receivedAt),
      payload: (item.payload as Record<string, unknown>) ?? {},
      status: item.status === "ACKED" ? "ACKED" : "UNREAD",
      ackedAt: item.ackedAt ? String(item.ackedAt) : undefined,
      ackNote: item.ackNote ? String(item.ackNote) : undefined,
    }));
  }

  async ackEvent(eventId: string, note?: string): Promise<boolean> {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: `EVENT#${eventId}`, SK: "META" },
          UpdateExpression: note
            ? "SET #status = :acked, ackedAt = :now, ackNote = :note"
            : "SET #status = :acked, ackedAt = :now",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: note
            ? { ":acked": "ACKED", ":now": new Date().toISOString(), ":note": note }
            : { ":acked": "ACKED", ":now": new Date().toISOString() },
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckError(err)) return false;
      throw err;
    }
  }

  async createFollowup(followup: FollowupRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `FOLLOWUP#${followup.followupId}`,
          SK: "META",
          GSI1PK: "FOLLOWUP#PENDING",
          GSI1SK: `${followup.dueAt}#${followup.followupId}`,
          ...followup,
        },
      }),
    );
  }

  async listDueFollowups(nowIso: string, limit = 25): Promise<FollowupRecord[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND GSI1SK <= :cutoff",
        ExpressionAttributeValues: {
          ":pk": "FOLLOWUP#PENDING",
          ":cutoff": `${nowIso}#\uffff`,
        },
        Limit: limit,
      }),
    );
    return (res.Items ?? []).map((item) => ({
      followupId: String(item.followupId),
      leadId: String(item.leadId),
      note: String(item.note),
      dueAt: String(item.dueAt),
      createdAt: String(item.createdAt),
      status: item.status === "ALERTED" ? "ALERTED" : "PENDING",
      alertedAt: item.alertedAt ? String(item.alertedAt) : undefined,
    }));
  }

  async markFollowupAlerted(followupId: string): Promise<boolean> {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: `FOLLOWUP#${followupId}`, SK: "META" },
          UpdateExpression: "SET #status = :alerted, alertedAt = :now, GSI1PK = :donePk",
          ConditionExpression: "#status = :pending",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":alerted": "ALERTED",
            ":pending": "PENDING",
            ":now": new Date().toISOString(),
            ":donePk": "FOLLOWUP#ALERTED",
          },
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckError(err)) return false;
      throw err;
    }
  }
}

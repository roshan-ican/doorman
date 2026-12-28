import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { isNamedRef, type VisitAction, type VisitorProfileSnapshot } from "./intelligence.js";

const DEFAULT_PROFILE_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days
const DEFAULT_SESSION_GAP_SECONDS = 30 * 60; // 30 minutes

export interface RecordVisitorActivityInput {
  ref: string;
  visitorKey: string;
  kind: VisitAction | "redirect";
  nowIso: string;
  sessionId?: string;
  linkSlug?: string;
  journeyStep?: string;
  locationDisplay?: string;
  sessionGapSeconds?: number;
  ttlSeconds?: number;
}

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

export interface RedirectLinkRecord {
  slug: string;
  targetUrl: string;
  label?: string;
  createdAt: string;
  updatedAt: string;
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

  /** Looks up the last named `?ref=` seen for this visitor (within 90 days). */
  resolveVisitorKnownRef(visitorKey: string): Promise<string | undefined>;

  /**
   * Updates 90-day visitor profile memory and company/ref unique-visitor stats,
   * returning the enriched profile snapshot (visitCount, cvClickCount, previousSeenAt, etc.).
   */
  recordVisitorActivity(input: RecordVisitorActivityInput): Promise<VisitorProfileSnapshot>;

  putInboxEvent(event: InboxEventRecord): Promise<void>;
  listInboxEvents(limit?: number): Promise<InboxEventRecord[]>;
  ackEvent(eventId: string, note?: string): Promise<boolean>;

  createFollowup(followup: FollowupRecord): Promise<void>;
  listFollowups(limit?: number): Promise<FollowupRecord[]>;
  listDueFollowups(nowIso: string, limit?: number): Promise<FollowupRecord[]>;
  markFollowupAlerted(followupId: string): Promise<boolean>;

  putRedirectLink(link: RedirectLinkRecord): Promise<void>;
  getRedirectLink(slug: string): Promise<RedirectLinkRecord | undefined>;
  listRedirectLinks(limit?: number): Promise<RedirectLinkRecord[]>;
  deleteRedirectLink(slug: string): Promise<boolean>;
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

  async resolveVisitorKnownRef(visitorKey: string): Promise<string | undefined> {
    const nowSec = Math.floor(Date.now() / 1000);
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `VISITOR#${visitorKey}`, SK: "LAST_REF" },
      }),
    );
    if (!res.Item) return undefined;
    if (typeof res.Item.ttl === "number" && res.Item.ttl < nowSec) return undefined;
    return res.Item.knownRef ? String(res.Item.knownRef) : undefined;
  }

  async recordVisitorActivity(input: RecordVisitorActivityInput): Promise<VisitorProfileSnapshot> {
    const ttlSeconds = input.ttlSeconds ?? DEFAULT_PROFILE_TTL_SECONDS;
    const sessionGapSeconds = input.sessionGapSeconds ?? DEFAULT_SESSION_GAP_SECONDS;
    const nowMs = Date.parse(input.nowIso);
    const nowSec = Math.floor((Number.isFinite(nowMs) ? nowMs : Date.now()) / 1000);
    const expiresAt = nowSec + ttlSeconds;

    let refUniqueVisitors = 1;
    if (isNamedRef(input.ref)) {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: `VISITOR#${input.visitorKey}`,
            SK: "LAST_REF",
            knownRef: input.ref,
            updatedAt: input.nowIso,
            ttl: expiresAt,
          },
        }),
      );

      const refStatsRes = await this.doc.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: `REFSTATS#${input.ref}`, SK: "SUMMARY" },
          UpdateExpression:
            "SET lastSeenAt = :now, #ttl = :ttl ADD uniqueVisitors :vSet, totalEvents :one",
          ExpressionAttributeNames: { "#ttl": "ttl" },
          ExpressionAttributeValues: {
            ":now": input.nowIso,
            ":ttl": expiresAt,
            ":vSet": new Set([input.visitorKey]),
            ":one": 1,
          },
          ReturnValues: "ALL_NEW",
        }),
      );
      const visitors = refStatsRes.Attributes?.uniqueVisitors;
      if (visitors instanceof Set) {
        refUniqueVisitors = visitors.size;
      } else if (Array.isArray(visitors)) {
        refUniqueVisitors = visitors.length;
      }
    }

    const existingRes = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `PROFILE#${input.ref}#${input.visitorKey}`, SK: "STATE" },
      }),
    );
    const rawExisting = existingRes.Item;
    const existing =
      rawExisting && !(typeof rawExisting.ttl === "number" && rawExisting.ttl < nowSec)
        ? rawExisting
        : undefined;

    const isNewVisitor = !existing;
    const previousSeenAt = existing?.lastSeenAt ? String(existing.lastSeenAt) : undefined;
    const prevMs = previousSeenAt ? Date.parse(previousSeenAt) : NaN;
    const gapExceeded =
      Number.isFinite(prevMs) && Number.isFinite(nowMs)
        ? nowMs - prevMs >= sessionGapSeconds * 1000
        : false;
    const sessionChanged = Boolean(
      input.sessionId &&
        existing?.lastSessionId &&
        String(existing.lastSessionId) !== input.sessionId,
    );
    const isNewVisitSession = isNewVisitor || gapExceeded || sessionChanged;

    const visitInc = isNewVisitSession ? 1 : 0;
    const cvInc = input.kind === "cv_click" ? 1 : 0;
    const ctaInc = input.kind === "cta_click" ? 1 : 0;
    const redirectInc = input.kind === "redirect" ? 1 : 0;

    const previousJourney: string[] = Array.isArray(existing?.recentJourney)
      ? existing.recentJourney.map(String)
      : [];
    const nextJourney = input.journeyStep
      ? [...previousJourney, input.journeyStep].slice(-6)
      : previousJourney;
    const locationDisplay =
      input.locationDisplay ?? (existing?.lastLocation ? String(existing.lastLocation) : undefined);

    const setParts = [
      "firstSeenAt = if_not_exists(firstSeenAt, :now)",
      "lastSeenAt = :now",
      "lastAction = :action",
      "recentJourney = :journey",
      "#ttl = :ttl",
    ];
    const addParts = [
      "visitCount :vInc",
      "cvClickCount :cvInc",
      "ctaClickCount :ctaInc",
      "redirectClickCount :rInc",
    ];
    const exprValues: Record<string, unknown> = {
      ":now": input.nowIso,
      ":action": input.kind,
      ":journey": nextJourney,
      ":ttl": expiresAt,
      ":vInc": visitInc,
      ":cvInc": cvInc,
      ":ctaInc": ctaInc,
      ":rInc": redirectInc,
    };

    if (input.sessionId) {
      setParts.push("lastSessionId = :sid");
      exprValues[":sid"] = input.sessionId;
    }
    if (locationDisplay) {
      setParts.push("lastLocation = :loc");
      exprValues[":loc"] = locationDisplay;
    }
    if (input.linkSlug) {
      addParts.push("clickedLinks :linkSet");
      exprValues[":linkSet"] = new Set([input.linkSlug]);
    }

    const updated = await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: `PROFILE#${input.ref}#${input.visitorKey}`, SK: "STATE" },
        UpdateExpression: `SET ${setParts.join(", ")} ADD ${addParts.join(", ")}`,
        ExpressionAttributeNames: { "#ttl": "ttl" },
        ExpressionAttributeValues: exprValues,
        ReturnValues: "ALL_NEW",
      }),
    );

    const attrs = updated.Attributes ?? {};
    const clickedLinksRaw = attrs.clickedLinks;
    const clickedLinks =
      clickedLinksRaw instanceof Set
        ? Array.from(clickedLinksRaw).map(String)
        : Array.isArray(clickedLinksRaw)
          ? clickedLinksRaw.map(String)
          : [];

    return {
      ref: input.ref,
      visitorKey: input.visitorKey,
      firstSeenAt: String(attrs.firstSeenAt ?? input.nowIso),
      lastSeenAt: String(attrs.lastSeenAt ?? input.nowIso),
      previousSeenAt,
      visitCount: Number(attrs.visitCount ?? (isNewVisitor ? 1 : 1)),
      cvClickCount: Number(attrs.cvClickCount ?? cvInc),
      ctaClickCount: Number(attrs.ctaClickCount ?? ctaInc),
      redirectClickCount: Number(attrs.redirectClickCount ?? redirectInc),
      clickedLinks,
      recentJourney: Array.isArray(attrs.recentJourney)
        ? attrs.recentJourney.map(String)
        : nextJourney,
      lastLocation: attrs.lastLocation ? String(attrs.lastLocation) : locationDisplay,
      isNewVisitor,
      isNewVisitSession,
      refUniqueVisitors,
    };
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

  async listFollowups(limit = 50): Promise<FollowupRecord[]> {
    const [pendingRes, alertedRes] = await Promise.all([
      this.doc.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": "FOLLOWUP#PENDING" },
          Limit: limit,
        }),
      ),
      this.doc.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": "FOLLOWUP#ALERTED" },
          ScanIndexForward: false,
          Limit: Math.max(10, Math.floor(limit / 2)),
        }),
      ),
    ]);

    const mapItem = (item: Record<string, unknown>): FollowupRecord => ({
      followupId: String(item.followupId),
      leadId: String(item.leadId),
      note: String(item.note),
      dueAt: String(item.dueAt),
      createdAt: String(item.createdAt),
      status: item.status === "ALERTED" ? "ALERTED" : "PENDING",
      alertedAt: item.alertedAt ? String(item.alertedAt) : undefined,
    });

    return [
      ...(pendingRes.Items ?? []).map(mapItem),
      ...(alertedRes.Items ?? []).map(mapItem),
    ].slice(0, limit);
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

  async putRedirectLink(link: RedirectLinkRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `LINK#${link.slug}`,
          SK: "META",
          GSI1PK: "LINKS",
          GSI1SK: link.slug,
          ...link,
        },
      }),
    );
  }

  async getRedirectLink(slug: string): Promise<RedirectLinkRecord | undefined> {
    const res = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `LINK#${slug}`, SK: "META" },
      }),
    );
    if (!res.Item) return undefined;
    return {
      slug: String(res.Item.slug),
      targetUrl: String(res.Item.targetUrl),
      label: res.Item.label ? String(res.Item.label) : undefined,
      createdAt: String(res.Item.createdAt),
      updatedAt: String(res.Item.updatedAt),
    };
  }

  async listRedirectLinks(limit = 100): Promise<RedirectLinkRecord[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": "LINKS" },
        Limit: limit,
      }),
    );
    return (res.Items ?? []).map((item) => ({
      slug: String(item.slug),
      targetUrl: String(item.targetUrl),
      label: item.label ? String(item.label) : undefined,
      createdAt: String(item.createdAt),
      updatedAt: String(item.updatedAt),
    }));
  }

  async deleteRedirectLink(slug: string): Promise<boolean> {
    try {
      await this.doc.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { PK: `LINK#${slug}`, SK: "META" },
          ConditionExpression: "attribute_exists(PK)",
        }),
      );
      return true;
    } catch (err) {
      if (isConditionalCheckError(err)) return false;
      throw err;
    }
  }
}

import { randomUUID } from "node:crypto";
import { isNamedRef, type VisitorProfileSnapshot } from "./intelligence.js";
import type { QueueClient, QueueMessageAttributes } from "./queue.js";
import type {
  DoormanStore,
  FollowupRecord,
  InboxEventRecord,
  RecordVisitorActivityInput,
  RedirectLinkRecord,
} from "./store.js";

interface StoredVisitorProfile {
  ref: string;
  visitorKey: string;
  firstSeenAt: string;
  lastSeenAt: string;
  visitCount: number;
  cvClickCount: number;
  ctaClickCount: number;
  redirectClickCount: number;
  lastSessionId?: string;
  clickedLinks: Set<string>;
  recentJourney: string[];
  lastLocation?: string;
  expiresAt: number;
}

/**
 * Deterministic in-memory store for fast unit tests and the local chaos demo
 * (zero AWS credentials or network calls required).
 */
export class InMemoryDoormanStore implements DoormanStore {
  readonly inboundClaims = new Map<string, { status: string; expiresAt: number }>();
  readonly alertClaims = new Map<string, number>();
  readonly visitDebounces = new Map<string, number>();
  readonly visitorKnownRefs = new Map<string, { knownRef: string; expiresAt: number }>();
  readonly visitorProfiles = new Map<string, StoredVisitorProfile>();
  readonly refUniqueVisitors = new Map<string, Set<string>>();
  readonly inbox = new Map<string, InboxEventRecord>();
  readonly followups = new Map<string, FollowupRecord>();
  readonly links = new Map<string, RedirectLinkRecord>();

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

  async resolveVisitorKnownRef(visitorKey: string): Promise<string | undefined> {
    const entry = this.visitorKnownRefs.get(visitorKey);
    if (!entry || entry.expiresAt <= this.nowMs()) return undefined;
    return entry.knownRef;
  }

  async recordVisitorActivity(input: RecordVisitorActivityInput): Promise<VisitorProfileSnapshot> {
    const ttlSeconds = input.ttlSeconds ?? 90 * 24 * 60 * 60;
    const sessionGapSeconds = input.sessionGapSeconds ?? 30 * 60;
    const parsedNowMs = Date.parse(input.nowIso);
    const currentMs = Number.isFinite(parsedNowMs) ? parsedNowMs : this.nowMs();
    const expiresAt = currentMs + ttlSeconds * 1000;

    let refUniqueCount = 1;
    if (isNamedRef(input.ref)) {
      this.visitorKnownRefs.set(input.visitorKey, { knownRef: input.ref, expiresAt });
      const set = this.refUniqueVisitors.get(input.ref) ?? new Set<string>();
      set.add(input.visitorKey);
      this.refUniqueVisitors.set(input.ref, set);
      refUniqueCount = set.size;
    }

    const key = `${input.ref}#${input.visitorKey}`;
    const rawExisting = this.visitorProfiles.get(key);
    const existing = rawExisting && rawExisting.expiresAt > currentMs ? rawExisting : undefined;

    const isNewVisitor = !existing;
    const previousSeenAt = existing?.lastSeenAt;
    const prevMs = previousSeenAt ? Date.parse(previousSeenAt) : NaN;
    const gapExceeded = Number.isFinite(prevMs) ? currentMs - prevMs >= sessionGapSeconds * 1000 : false;
    const sessionChanged = Boolean(
      input.sessionId && existing?.lastSessionId && existing.lastSessionId !== input.sessionId,
    );
    const isNewVisitSession = isNewVisitor || gapExceeded || sessionChanged;

    const nextJourney = input.journeyStep
      ? [...(existing?.recentJourney ?? []), input.journeyStep].slice(-6)
      : [...(existing?.recentJourney ?? [])];
    const nextLocation = input.locationDisplay ?? existing?.lastLocation;

    const next: StoredVisitorProfile = existing
      ? {
          ...existing,
          lastSeenAt: input.nowIso,
          visitCount: existing.visitCount + (isNewVisitSession ? 1 : 0),
          cvClickCount: existing.cvClickCount + (input.kind === "cv_click" ? 1 : 0),
          ctaClickCount: existing.ctaClickCount + (input.kind === "cta_click" ? 1 : 0),
          redirectClickCount: existing.redirectClickCount + (input.kind === "redirect" ? 1 : 0),
          lastSessionId: input.sessionId ?? existing.lastSessionId,
          clickedLinks: new Set(existing.clickedLinks),
          recentJourney: nextJourney,
          lastLocation: nextLocation,
          expiresAt,
        }
      : {
          ref: input.ref,
          visitorKey: input.visitorKey,
          firstSeenAt: input.nowIso,
          lastSeenAt: input.nowIso,
          visitCount: 1,
          cvClickCount: input.kind === "cv_click" ? 1 : 0,
          ctaClickCount: input.kind === "cta_click" ? 1 : 0,
          redirectClickCount: input.kind === "redirect" ? 1 : 0,
          lastSessionId: input.sessionId,
          clickedLinks: new Set<string>(),
          recentJourney: nextJourney,
          lastLocation: nextLocation,
          expiresAt,
        };

    if (input.linkSlug) {
      next.clickedLinks.add(input.linkSlug);
    }

    this.visitorProfiles.set(key, next);

    return {
      ref: next.ref,
      visitorKey: next.visitorKey,
      firstSeenAt: next.firstSeenAt,
      lastSeenAt: next.lastSeenAt,
      previousSeenAt,
      visitCount: next.visitCount,
      cvClickCount: next.cvClickCount,
      ctaClickCount: next.ctaClickCount,
      redirectClickCount: next.redirectClickCount,
      clickedLinks: Array.from(next.clickedLinks),
      recentJourney: [...next.recentJourney],
      lastLocation: next.lastLocation,
      isNewVisitor,
      isNewVisitSession,
      refUniqueVisitors: refUniqueCount,
    };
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

  async listFollowups(limit = 50): Promise<FollowupRecord[]> {
    return Array.from(this.followups.values())
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "PENDING" ? -1 : 1;
        return a.dueAt.localeCompare(b.dueAt);
      })
      .slice(0, limit);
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

  async putRedirectLink(link: RedirectLinkRecord): Promise<void> {
    this.links.set(link.slug, { ...link });
  }

  async getRedirectLink(slug: string): Promise<RedirectLinkRecord | undefined> {
    const found = this.links.get(slug);
    return found ? { ...found } : undefined;
  }

  async listRedirectLinks(limit = 100): Promise<RedirectLinkRecord[]> {
    return Array.from(this.links.values())
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .slice(0, limit);
  }

  async deleteRedirectLink(slug: string): Promise<boolean> {
    return this.links.delete(slug);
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

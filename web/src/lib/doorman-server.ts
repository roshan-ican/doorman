import { randomUUID } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type {
  ConnectionMode,
  DashboardSnapshot,
  FollowupItem,
  GatewayStats,
  InboxEvent,
} from "./types";

// ---------------------------------------------------------------------------
// Shared aggregation logic (used in Direct DynamoDB & Demo modes)
// ---------------------------------------------------------------------------
function computeStats(
  events: InboxEvent[],
  followups: FollowupItem[],
  dlqDepth = 0,
  mainQueueDepth = 0,
): GatewayStats {
  const now = new Date();
  const unreadCount = events.filter((e) => e.status === "UNREAD").length;
  const ackedEvents = events.filter((e) => e.status === "ACKED");

  const ackDurations = ackedEvents
    .map((e) => {
      if (!e.ackedAt) return null;
      const diff = (new Date(e.ackedAt).getTime() - new Date(e.receivedAt).getTime()) / 1000;
      return Number.isFinite(diff) && diff >= 0 ? diff : null;
    })
    .filter((v): v is number => v !== null);

  const avgAckSeconds =
    ackDurations.length > 0
      ? Math.round(ackDurations.reduce((a, b) => a + b, 0) / ackDurations.length)
      : 0;

  const sourceMap = new Map<
    string,
    { key: string; source: string; clicks: number; unread: number; acked: number; hot: number }
  >();

  let hotLeadsWaiting = 0;
  for (const ev of events) {
    const refVal =
      typeof ev.payload.ref === "string" && ev.payload.ref ? `?ref=${ev.payload.ref}` : ev.source;
    const isHot =
      ev.type === "tagged_link.visit" ||
      String(ev.payload.path ?? "").toLowerCase().includes("resume") ||
      String(ev.payload.path ?? "").toLowerCase().includes("cv") ||
      Boolean(ev.payload.repeat);

    if (ev.status === "UNREAD" && isHot) hotLeadsWaiting += 1;

    const existing = sourceMap.get(refVal) ?? {
      key: refVal,
      source: ev.source,
      clicks: 0,
      unread: 0,
      acked: 0,
      hot: 0,
    };
    existing.clicks += 1;
    if (ev.status === "UNREAD") existing.unread += 1;
    else existing.acked += 1;
    if (isHot) existing.hot += 1;
    sourceMap.set(refVal, existing);
  }

  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const dailySeries = Array.from({ length: 7 }, (_, idx) => {
    const d = new Date(now.getTime() - (6 - idx) * 24 * 60 * 60 * 1000);
    return {
      date: d.toISOString().slice(0, 10),
      label: dayNames[d.getUTCDay()] ?? "",
      visits: 0,
      webhooks: 0,
      total: 0,
    };
  });

  const byDate = new Map(dailySeries.map((b) => [b.date, b]));
  for (const ev of events) {
    const bucket = byDate.get(ev.receivedAt.slice(0, 10));
    if (!bucket) continue;
    if (ev.type === "tagged_link.visit") bucket.visits += 1;
    else bucket.webhooks += 1;
    bucket.total += 1;
  }

  return {
    totalEvents: events.length,
    unreadCount,
    ackedCount: ackedEvents.length,
    hotLeadsWaiting,
    avgAckSeconds,
    pendingFollowups: followups.filter((f) => f.status === "PENDING").length,
    topSources: Array.from(sourceMap.values()).sort((a, b) => b.clicks - a.clicks).slice(0, 8),
    dailySeries,
    dlqDepth,
    mainQueueDepth,
    healthStatus: dlqDepth === 0 ? "healthy" : "degraded",
    generatedAt: now.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Stateful local fallback dataset (used ONLY when no AWS / Control URL is set)
// ---------------------------------------------------------------------------
function makeDemoSeed(): { inbox: InboxEvent[]; followups: FollowupItem[] } {
  const now = Date.now();
  const ago = (mins: number) => new Date(now - mins * 60_000).toISOString();
  const inHours = (hrs: number) => new Date(now + hrs * 3_600_000).toISOString();

  const inbox: InboxEvent[] = [
    {
      eventId: "visit_stripe_dubai_01",
      source: "visit-beacon",
      type: "tagged_link.visit",
      correlationId: "corr_89699ebf",
      receivedAt: ago(4),
      status: "UNREAD",
      payload: {
        ref: "linkedin",
        action: "cv_click",
        label: 'Navbar ("Resume")',
        path: "/resume/nav",
        referrer: "https://www.linkedin.com/",
        location: "🇦🇪 Dubai, AE",
        timezone: "Asia/Dubai",
        device: "Desktop (macOS)",
        org: "Emirates Digital",
        network: "Emirates Digital",
        networkDomain: "emiratesdigital.ae",
        networkType: "corporate",
        profile: {
          visitCount: 2,
          cvClickCount: 1,
          ctaClickCount: 1,
          redirectClickCount: 0,
          refUniqueVisitors: 5,
          isNewVisitor: false,
          recentJourney: [
            "Lambda Launch-Ready (Watch Demo)",
            "Doorman Architecture",
            'Clicked CV (Navbar ("Resume"))',
          ],
          clickedLinks: [],
        },
      },
    },
    {
      eventId: "visit_vpn_berlin_dubai_02",
      source: "visit-beacon",
      type: "tagged_link.visit",
      correlationId: "corr_3f0d42ad",
      receivedAt: ago(16),
      status: "UNREAD",
      payload: {
        ref: "instagram-personal",
        action: "cv_click",
        label: 'Hero ("Check CV")',
        path: "/resume/hero",
        referrer: "https://l.instagram.com/",
        location: "🇩🇪 Berlin, DE",
        timezone: "Asia/Dubai",
        ipTimezone: "Europe/Berlin",
        device: "Mobile (Android)",
        org: "Artikel10 e.V.",
        network: "Artikel10 e.V.",
        networkType: "vpn",
        vpnDetected: true,
        vpnReason: "both",
        likelyLocation: "🇦🇪 Dubai, AE",
        profile: {
          visitCount: 1,
          cvClickCount: 1,
          ctaClickCount: 0,
          redirectClickCount: 0,
          refUniqueVisitors: 7,
          isNewVisitor: true,
          recentJourney: [
            "Landed /",
            "Binder (Watch Demo)",
            'Clicked CV (Hero ("Check CV"))',
          ],
          clickedLinks: [],
        },
      },
    },
    {
      eventId: "evt_stripe_009",
      source: "stripe",
      type: "invoice.paid",
      correlationId: "corr_5750bef7",
      receivedAt: ago(95),
      status: "ACKED",
      ackedAt: ago(93),
      ackNote: "Verified signed webhook",
      payload: {
        amount: 4900,
        currency: "usd",
        customer: "[REDACTED_EMAIL]",
        idempotencyStage: "Stage 1 (7d) + Stage 2 (30d) passed",
      },
    },
    {
      eventId: "visit_resume_pdf_03",
      source: "visit-beacon",
      type: "tagged_link.visit",
      correlationId: "corr_9a12c301",
      receivedAt: ago(60 * 26),
      status: "ACKED",
      ackedAt: ago(60 * 26 - 3),
      payload: {
        ref: "resume-pdf",
        action: "visit",
        label: "Doorman Case Study",
        path: "/projects/doorman",
        referrer: "https://www.google.com/",
        location: "🇮🇳 Bengaluru, IN",
        timezone: "Asia/Kolkata",
        device: "Desktop (macOS)",
        profile: {
          visitCount: 1,
          cvClickCount: 0,
          ctaClickCount: 1,
          redirectClickCount: 1,
          refUniqueVisitors: 3,
          isNewVisitor: true,
          recentJourney: ["Landed /", "Doorman Case Study", "GitHub Repo"],
          clickedLinks: ["github"],
        },
      },
    },
    {
      eventId: "evt_github_pr_44",
      source: "github",
      type: "star.created",
      correlationId: "corr_77bb102a",
      receivedAt: ago(60 * 74),
      status: "ACKED",
      ackedAt: ago(60 * 74 - 1),
      payload: {
        repo: "roshan-ican/doorman",
        action: "created",
      },
    },
  ];

  const followups: FollowupItem[] = [
    {
      followupId: "fup_abudhabi_01",
      leadId: "abu-dhabi-repeat-cv",
      note: "Check LinkedIn profile views & send Doorman architecture walkthrough",
      dueAt: inHours(41),
      createdAt: ago(420),
      status: "PENDING",
    },
    {
      followupId: "fup_delhi_02",
      leadId: "instagram-personal-cv",
      note: "Follow up if GitHub/project clicks come through",
      dueAt: inHours(46),
      createdAt: ago(120),
      status: "PENDING",
    },
    {
      followupId: "fup_blr_03",
      leadId: "resume-pdf-recruiter",
      note: "Sent 60s walkthrough link",
      dueAt: ago(60 * 12),
      createdAt: ago(60 * 60),
      status: "ALERTED",
      alertedAt: ago(60 * 12),
    },
  ];

  return { inbox, followups };
}

const demoState = makeDemoSeed();

// ---------------------------------------------------------------------------
// Connection Mode Detection
// ---------------------------------------------------------------------------
export function getConnectionMode(forceDemo = false): ConnectionMode {
  if (forceDemo) return "demo";
  if (process.env.DOORMAN_CONTROL_URL && process.env.DOORMAN_CONTROL_API_KEY) {
    return "control-lambda";
  }
  if (process.env.DOORMAN_TABLE_NAME) {
    return "dynamodb";
  }
  return "demo";
}

function getDynamoDocClient(): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: process.env.AWS_REGION ?? "us-east-1" }),
    { marshallOptions: { removeUndefinedValues: true } },
  );
}

// ---------------------------------------------------------------------------
// Server-side API operations
// ---------------------------------------------------------------------------
export async function fetchDashboardSnapshot(forceDemo = false): Promise<DashboardSnapshot> {
  const mode = getConnectionMode(forceDemo);

  if (mode === "control-lambda") {
    const baseUrl = process.env.DOORMAN_CONTROL_URL!.replace(/\/+$/, "");
    const headers = { "x-api-key": process.env.DOORMAN_CONTROL_API_KEY! };

    const [statsRes, inboxRes, fupRes] = await Promise.all([
      fetch(`${baseUrl}/stats`, { headers, cache: "no-store" }),
      fetch(`${baseUrl}/inbox?limit=100`, { headers, cache: "no-store" }),
      fetch(`${baseUrl}/followups`, { headers, cache: "no-store" }),
    ]);

    if (!statsRes.ok || !inboxRes.ok || !fupRes.ok) {
      throw new Error(
        `Control Lambda returned error (stats:${statsRes.status}, inbox:${inboxRes.status}, followups:${fupRes.status})`,
      );
    }

    const [statsJson, inboxJson, fupJson] = (await Promise.all([
      statsRes.json(),
      inboxRes.json(),
      fupRes.json(),
    ])) as [
      { stats: GatewayStats },
      { items: InboxEvent[] },
      { items: FollowupItem[] },
    ];

    return {
      mode,
      stats: statsJson.stats,
      inbox: inboxJson.items ?? [],
      followups: fupJson.items ?? [],
    };
  }

  if (mode === "dynamodb") {
    const tableName = process.env.DOORMAN_TABLE_NAME!;
    const doc = getDynamoDocClient();

    const [inboxRes, pendingRes, alertedRes] = await Promise.all([
      doc.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": "INBOX" },
          ScanIndexForward: false,
          Limit: 100,
        }),
      ),
      doc.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": "FOLLOWUP#PENDING" },
          Limit: 50,
        }),
      ),
      doc.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk",
          ExpressionAttributeValues: { ":pk": "FOLLOWUP#ALERTED" },
          ScanIndexForward: false,
          Limit: 25,
        }),
      ),
    ]);

    const inbox: InboxEvent[] = (inboxRes.Items ?? []).map((item) => ({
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

    const mapFup = (item: Record<string, unknown>): FollowupItem => ({
      followupId: String(item.followupId),
      leadId: String(item.leadId),
      note: String(item.note),
      dueAt: String(item.dueAt),
      createdAt: String(item.createdAt),
      status: item.status === "ALERTED" ? "ALERTED" : "PENDING",
      alertedAt: item.alertedAt ? String(item.alertedAt) : undefined,
    });

    const followups = [
      ...(pendingRes.Items ?? []).map(mapFup),
      ...(alertedRes.Items ?? []).map(mapFup),
    ];

    return {
      mode,
      stats: computeStats(inbox, followups, 0, 0),
      inbox,
      followups,
    };
  }

  return {
    mode: "demo",
    stats: computeStats(demoState.inbox, demoState.followups, 0, 0),
    inbox: demoState.inbox,
    followups: demoState.followups,
  };
}

export async function acknowledgeEvent(
  eventId: string,
  note?: string,
  forceDemo = false,
): Promise<{ ok: boolean }> {
  const mode = getConnectionMode(forceDemo);

  if (mode === "control-lambda") {
    const baseUrl = process.env.DOORMAN_CONTROL_URL!.replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/events/${encodeURIComponent(eventId)}/ack`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": process.env.DOORMAN_CONTROL_API_KEY!,
      },
      body: JSON.stringify(note ? { note } : {}),
    });
    if (!res.ok) throw new Error(`Ack failed (${res.status})`);
    return { ok: true };
  }

  if (mode === "dynamodb") {
    const doc = getDynamoDocClient();
    await doc.send(
      new UpdateCommand({
        TableName: process.env.DOORMAN_TABLE_NAME!,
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
    return { ok: true };
  }

  const target = demoState.inbox.find((e) => e.eventId === eventId);
  if (target) {
    target.status = "ACKED";
    target.ackedAt = new Date().toISOString();
    if (note) target.ackNote = note;
  }
  return { ok: true };
}

export async function createFollowupReminder(
  input: {
    leadId: string;
    note: string;
    dueAt?: string;
  },
  forceDemo = false,
): Promise<FollowupItem> {
  const mode = getConnectionMode(forceDemo);

  if (mode === "control-lambda") {
    const baseUrl = process.env.DOORMAN_CONTROL_URL!.replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/followups`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": process.env.DOORMAN_CONTROL_API_KEY!,
      },
      body: JSON.stringify(input),
    });
    if (!res.ok) throw new Error(`Create follow-up failed (${res.status})`);
    const json = (await res.json()) as { followup: FollowupItem };
    return json.followup;
  }

  const now = new Date();
  const record: FollowupItem = {
    followupId: `fup_${randomUUID().slice(0, 12)}`,
    leadId: input.leadId,
    note: input.note,
    dueAt: input.dueAt ?? new Date(now.getTime() + 48 * 3_600_000).toISOString(),
    createdAt: now.toISOString(),
    status: "PENDING",
  };

  if (mode === "dynamodb") {
    const doc = getDynamoDocClient();
    await doc.send(
      new PutCommand({
        TableName: process.env.DOORMAN_TABLE_NAME!,
        Item: {
          PK: `FOLLOWUP#${record.followupId}`,
          SK: "META",
          GSI1PK: "FOLLOWUP#PENDING",
          GSI1SK: `${record.dueAt}#${record.followupId}`,
          ...record,
        },
      }),
    );
    return record;
  }

  demoState.followups.unshift(record);
  return record;
}

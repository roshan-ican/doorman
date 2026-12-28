export interface InboxEvent {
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

export interface FollowupItem {
  followupId: string;
  leadId: string;
  note: string;
  dueAt: string;
  createdAt: string;
  status: "PENDING" | "ALERTED";
  alertedAt?: string;
}

export interface SourceStat {
  key: string;
  source: string;
  clicks: number;
  unread: number;
  acked: number;
  hot: number;
}

export interface DailyPoint {
  date: string;
  label: string;
  visits: number;
  webhooks: number;
  total: number;
}

export interface GatewayStats {
  totalEvents: number;
  unreadCount: number;
  ackedCount: number;
  hotLeadsWaiting: number;
  avgAckSeconds: number;
  pendingFollowups: number;
  topSources: SourceStat[];
  dailySeries: DailyPoint[];
  dlqDepth: number;
  mainQueueDepth: number;
  healthStatus: "healthy" | "degraded";
  generatedAt: string;
}

export type ConnectionMode = "control-lambda" | "dynamodb" | "demo";

export interface DashboardSnapshot {
  mode: ConnectionMode;
  stats: GatewayStats;
  inbox: InboxEvent[];
  followups: FollowupItem[];
}

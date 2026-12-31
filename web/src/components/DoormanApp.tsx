"use client";

import {
  Activity,
  Check,
  Clock,
  Copy,
  Flame,
  Inbox,
  LayoutGrid,
  LogOut,
  Moon,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Zap,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DashboardSnapshot, InboxEvent } from "@/lib/types";
import { EventDrawer } from "./EventDrawer";
import {
  extractHeadline,
  extractJourney,
  extractMetaLine,
  extractRefTag,
  extractVisitorIntel,
  formatDueIn,
  formatDuration,
  relativeTime,
} from "./format";
import { TrackingLinkCard } from "./TrackingLinkCard";

type TabId = "home" | "inbox" | "reminders" | "health";

export function DoormanApp({
  initialData,
  siteBaseUrl,
  ingestUrl,
  isDemoSession = false,
}: {
  initialData: DashboardSnapshot;
  siteBaseUrl: string;
  ingestUrl: string;
  isDemoSession?: boolean;
}) {
  const router = useRouter();
  const [data, setData] = useState<DashboardSnapshot>(initialData);
  const [activeTab, setActiveTab] = useState<TabId>("home");
  const [selectedEvent, setSelectedEvent] = useState<InboxEvent | null>(null);
  const [dark, setDark] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(initialData.stats.generatedAt);

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  };

  // Inbox filters
  const [statusFilter, setStatusFilter] = useState<"ALL" | "UNREAD" | "ACKED">("ALL");
  const [typeFilter, setTypeFilter] = useState<"ALL" | "VISIT" | "WEBHOOK">("ALL");
  const [search, setSearch] = useState("");

  // Follow-up creation form
  const [newLeadId, setNewLeadId] = useState("");
  const [newFupNote, setNewFupNote] = useState("");
  const [creatingFup, setCreatingFup] = useState(false);

  // Snippet copy
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const toggleDark = useCallback(() => {
    setDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle("dark", next);
      return next;
    });
  }, []);

  // Keyboard shortcut: press "T" outside inputs to toggle Dark mode (matches Stitch rail)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "t" || e.key === "T") {
        toggleDark();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleDark]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/doorman/dashboard", { cache: "no-store" });
      if (res.ok) {
        const next = (await res.json()) as DashboardSnapshot;
        setData(next);
        setLastSyncedAt(next.stats.generatedAt);
        setSelectedEvent((curr) =>
          curr ? next.inbox.find((e) => e.eventId === curr.eventId) ?? null : null,
        );
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  const handleAck = async (eventId: string, note?: string) => {
    const res = await fetch(`/api/doorman/events/${encodeURIComponent(eventId)}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(note ? { note } : {}),
    });
    if (res.ok) {
      await refresh();
    }
  };

  const handleCreateFollowup = async (leadId: string, note: string) => {
    const res = await fetch("/api/doorman/followups", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leadId, note }),
    });
    if (res.ok) {
      await refresh();
    }
  };

  const handleSubmitNewFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadId.trim() || !newFupNote.trim()) return;
    setCreatingFup(true);
    try {
      await handleCreateFollowup(newLeadId.trim(), newFupNote.trim());
      setNewLeadId("");
      setNewFupNote("");
    } finally {
      setCreatingFup(false);
    }
  };

  const filteredInbox = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.inbox.filter((ev) => {
      if (statusFilter !== "ALL" && ev.status !== statusFilter) return false;
      if (typeFilter === "VISIT" && ev.type !== "tagged_link.visit") return false;
      if (typeFilter === "WEBHOOK" && ev.type === "tagged_link.visit") return false;
      if (!q) return true;
      const hay = `${ev.eventId} ${ev.source} ${ev.type} ${extractHeadline(ev)} ${extractMetaLine(ev)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [data.inbox, statusFilter, typeFilter, search]);

  const waitingHotLeads = useMemo(
    () => data.inbox.filter((e) => e.status === "UNREAD").slice(0, 4),
    [data.inbox],
  );

  const maxDaily = useMemo(
    () => Math.max(1, ...data.stats.dailySeries.map((d) => d.total)),
    [data.stats.dailySeries],
  );

  const pendingFollowups = data.followups.filter((f) => f.status === "PENDING");
  const alertedFollowups = data.followups.filter((f) => f.status === "ALERTED");

  const beaconSnippet = `(() => {
  const ref = new URLSearchParams(location.search).get("ref");
  if (!ref) return;
  const sid = sessionStorage.getItem("dm_sid") || (sessionStorage.setItem("dm_sid", crypto.randomUUID()), sessionStorage.getItem("dm_sid"));
  fetch("${ingestUrl.replace(/\/+$/, "")}/webhooks/visit", {
    method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
    body: JSON.stringify({ ref, path: location.pathname, referrer: document.referrer, sessionId: sid }),
  }).catch(() => {});
})();`;

  const modeLabel = isDemoSession
    ? "Interactive Demo · Sample Data"
    : data.mode === "control-lambda"
      ? "Live · Control Lambda → DynamoDB"
      : data.mode === "dynamodb"
        ? "Live · Direct DynamoDB"
        : "Demo Data · Set .env.local to Connect DynamoDB";

  const navItems: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: "home", label: "Home", icon: <LayoutGrid className="h-4 w-4" /> },
    {
      id: "inbox",
      label: "Inbox",
      icon: <Inbox className="h-4 w-4" />,
      badge: data.stats.unreadCount || undefined,
    },
    {
      id: "reminders",
      label: "Reminders",
      icon: <Clock className="h-4 w-4" />,
      badge: data.stats.pendingFollowups || undefined,
    },
    ...(isDemoSession
      ? []
      : [{ id: "health" as TabId, label: "Settings & Health", icon: <ShieldCheck className="h-4 w-4" /> }]),
  ];

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      {/* Desktop Persistent Left Rail (224px) */}
      <aside
        className="hidden w-[224px] shrink-0 flex-col justify-between border-r p-3 md:flex"
        style={{
          backgroundColor: "var(--surface-low)",
          borderColor: "var(--outline-variant)",
        }}
      >
        <div>
          <div className="flex items-center justify-between px-2 py-2">
            <div className="flex items-center gap-2.5">
              <div
                className="font-display flex h-8 w-8 items-center justify-center rounded-md text-xs font-bold tracking-tight"
                style={{ backgroundColor: "var(--primary)", color: "var(--on-primary)" }}
              >
                DM
              </div>
              <div>
                <div className="font-display text-sm font-semibold leading-none">Doorman</div>
                <div
                  className="font-mono-tech mt-0.5 text-[11px]"
                  style={{ color: "var(--on-surface-variant)" }}
                >
                  Lead Tracker
                </div>
              </div>
            </div>
            <span
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor:
                  data.stats.healthStatus === "healthy" ? "var(--success)" : "var(--error)",
              }}
              title={data.stats.healthStatus === "healthy" ? "System healthy" : "DLQ alert"}
            />
          </div>

          <nav className="mt-4 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm font-medium transition-colors"
                  style={{
                    backgroundColor: active ? "var(--surface-lowest)" : "transparent",
                    color: active ? "var(--primary)" : "var(--on-surface-variant)",
                    border: active ? "1px solid var(--outline-variant)" : "1px solid transparent",
                  }}
                >
                  <span className="flex items-center gap-2.5">
                    {item.icon}
                    {item.label}
                  </span>
                  {item.badge !== undefined && (
                    <span
                      className="font-mono-tech rounded-full px-1.5 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor:
                          item.id === "reminders"
                            ? "var(--warning-container)"
                            : "var(--primary-container)",
                        color:
                          item.id === "reminders"
                            ? "var(--on-warning-container)"
                            : "var(--on-primary-container)",
                      }}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2">
          <div
            className="font-mono-tech flex items-center justify-between rounded-md border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: "var(--surface-lowest)",
              borderColor: "var(--outline-variant)",
            }}
          >
            <span>{data.stats.dlqDepth} DLQ</span>
            <span style={{ color: "var(--success)" }}>PRIVATE</span>
          </div>

          <button
            type="button"
            onClick={toggleDark}
            className="flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
            style={{
              backgroundColor: "var(--surface-lowest)",
              borderColor: "var(--outline-variant)",
              color: "var(--on-surface-variant)",
            }}
          >
            <span className="flex items-center gap-2">
              {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {dark ? "Light mode" : "Dark mode"}
            </span>
            <kbd className="font-mono-tech text-[11px] opacity-70">T</kbd>
          </button>

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-[var(--primary)]"
            style={{
              backgroundColor: "var(--surface-lowest)",
              borderColor: "var(--outline-variant)",
              color: "var(--on-surface-variant)",
            }}
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{isDemoSession ? "Owner Login" : "Sign out"}</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col pb-20 md:pb-0">
        {/* Top Status Header */}
        <header
          className="sticky top-0 z-30 flex items-center justify-between border-b px-4 py-3 md:px-6"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--outline-variant)",
          }}
        >
          <div className="flex items-center gap-2.5">
            {/* Mobile brand */}
            <div
              className="font-display flex h-8 w-8 items-center justify-center rounded-md text-xs font-bold md:hidden"
              style={{ backgroundColor: "var(--primary)", color: "var(--on-primary)" }}
            >
              DM
            </div>
            <div className="md:hidden">
              <div className="font-display text-sm font-semibold leading-tight">Doorman Triage</div>
              <div
                className="font-mono-tech text-[11px]"
                style={{ color: "var(--on-surface-variant)" }}
              >
                Synced {relativeTime(lastSyncedAt)} · {data.stats.dlqDepth} DLQ
              </div>
            </div>

            {/* Desktop status pills */}
            <div className="hidden items-center gap-2 md:flex">
              <span
                className="font-mono-tech inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium"
                style={{
                  backgroundColor:
                    data.stats.healthStatus === "healthy"
                      ? "var(--success-container)"
                      : "var(--error-container)",
                  color:
                    data.stats.healthStatus === "healthy"
                      ? "var(--on-success-container)"
                      : "var(--on-error-container)",
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor:
                      data.stats.healthStatus === "healthy" ? "var(--success)" : "var(--error)",
                  }}
                />
                {data.stats.healthStatus === "healthy"
                  ? `System Healthy · ${data.stats.dlqDepth} Errors`
                  : `DLQ Alert · ${data.stats.dlqDepth} Queued`}
              </span>
              <span
                className="font-mono-tech rounded-md border px-2.5 py-1 text-xs"
                style={{
                  backgroundColor: "var(--surface-lowest)",
                  borderColor: "var(--outline-variant)",
                  color: "var(--on-surface-variant)",
                }}
              >
                {modeLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className="font-mono-tech hidden text-xs md:inline"
              style={{ color: "var(--on-surface-variant)" }}
            >
              Updated {relativeTime(lastSyncedAt)}
            </span>
            <button
              type="button"
              onClick={refresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-80"
              style={{
                backgroundColor: "var(--surface-lowest)",
                borderColor: "var(--outline-variant)",
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={toggleDark}
              aria-label="Toggle theme"
              className="rounded-md border p-1.5 md:hidden"
              style={{
                backgroundColor: "var(--surface-lowest)",
                borderColor: "var(--outline-variant)",
              }}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-[1280px] flex-1 p-4 md:p-6">
          {/* ==================== HOME VIEW ==================== */}
          {activeTab === "home" && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight">Home</h1>
                <p className="mt-0.5 text-sm" style={{ color: "var(--on-surface-variant)" }}>
                  See who clicked your links, triage unread signals, and monitor gateway health.
                </p>
              </div>

              {/* 4 Minimal KPI Cards */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("UNREAD");
                    setActiveTab("inbox");
                  }}
                  className="rounded-lg border p-4 text-left transition-colors hover:border-[var(--primary)]"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    <span>Hot Leads Waiting</span>
                    <Flame className="h-4 w-4" style={{ color: "var(--warning)" }} />
                  </div>
                  <div className="font-display tabular-nums mt-2 text-2xl font-semibold">
                    {data.stats.hotLeadsWaiting}
                  </div>
                  <div className="mt-1 text-xs" style={{ color: "var(--warning)" }}>
                    {data.stats.unreadCount} unread in inbox
                  </div>
                </button>

                <div
                  className="rounded-lg border p-4"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    <span>Avg Ack Speed</span>
                    <Zap className="h-4 w-4" style={{ color: "var(--primary)" }} />
                  </div>
                  <div className="font-display tabular-nums mt-2 text-2xl font-semibold">
                    {formatDuration(data.stats.avgAckSeconds)}
                  </div>
                  <div className="mt-1 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    {data.stats.ackedCount} acknowledged
                  </div>
                </div>

                <div
                  className="rounded-lg border p-4"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    <span>Top Source</span>
                    <Activity className="h-4 w-4" style={{ color: "var(--success)" }} />
                  </div>
                  <div className="font-mono-tech mt-2 truncate text-base font-semibold">
                    {data.stats.topSources[0]?.key ?? "—"}
                  </div>
                  <div className="mt-1 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    {data.stats.topSources[0]
                      ? `${data.stats.topSources[0].clicks} signals · ${data.stats.totalEvents} total`
                      : "Waiting for events"}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (!isDemoSession) setActiveTab("health");
                  }}
                  className={`rounded-lg border p-4 text-left transition-colors ${isDemoSession ? "cursor-default" : "hover:border-[var(--primary)]"}`}
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    <span>System Health</span>
                    <ShieldCheck
                      className="h-4 w-4"
                      style={{
                        color:
                          data.stats.healthStatus === "healthy" ? "var(--success)" : "var(--error)",
                      }}
                    />
                  </div>
                  <div
                    className="font-display mt-2 text-2xl font-semibold"
                    style={{
                      color:
                        data.stats.healthStatus === "healthy" ? "var(--success)" : "var(--error)",
                    }}
                  >
                    {data.stats.healthStatus === "healthy" ? "Healthy" : "DLQ Alert"}
                  </div>
                  <div className="mt-1 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    {data.stats.dlqDepth} DLQ · {data.stats.pendingFollowups} reminders due
                  </div>
                </button>
              </div>

              {/* Row 2: Link Results + Make a Tracking Link */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <section
                  className="rounded-lg border p-5 lg:col-span-7"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="font-display text-base font-semibold tracking-tight">
                        Link &amp; Source Results
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        Aggregated counts by <span className="font-mono-tech">?ref=</span> tag and webhook provider.
                      </p>
                    </div>
                    <span className="font-mono-tech text-xs" style={{ color: "var(--on-surface-variant)" }}>
                      Recent
                    </span>
                  </div>

                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr
                          className="border-b"
                          style={{
                            borderColor: "var(--outline-variant)",
                            color: "var(--on-surface-variant)",
                          }}
                        >
                          <th className="pb-2 font-medium">Source / Link</th>
                          <th className="pb-2 text-right font-medium">Total</th>
                          <th className="pb-2 text-right font-medium">Unread</th>
                          <th className="pb-2 text-right font-medium">Acked</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.stats.topSources.length === 0 && (
                          <tr>
                            <td colSpan={4} className="py-6 text-center" style={{ color: "var(--on-surface-variant)" }}>
                              No events recorded yet.
                            </td>
                          </tr>
                        )}
                        {data.stats.topSources.map((src) => (
                          <tr
                            key={src.key}
                            className="border-b last:border-b-0"
                            style={{ borderColor: "var(--outline-variant)" }}
                          >
                            <td className="font-mono-tech py-2.5 font-medium">{src.key}</td>
                            <td className="font-mono-tech tabular-nums py-2.5 text-right">{src.clicks}</td>
                            <td
                              className="font-mono-tech tabular-nums py-2.5 text-right font-medium"
                              style={{ color: src.unread > 0 ? "var(--warning)" : "var(--on-surface-variant)" }}
                            >
                              {src.unread}
                            </td>
                            <td
                              className="font-mono-tech tabular-nums py-2.5 text-right font-medium"
                              style={{ color: src.acked > 0 ? "var(--success)" : "var(--on-surface-variant)" }}
                            >
                              {src.acked}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                <div className="lg:col-span-5">
                  <TrackingLinkCard baseUrl={siteBaseUrl} />
                </div>
              </div>

              {/* Row 3: Daily Activity (7d) + Unread / Hot Leads Waiting */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <section
                  className="rounded-lg border p-5 lg:col-span-5"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="font-display text-base font-semibold tracking-tight">
                        Daily Activity (7d)
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        Human visits &amp; signed webhooks (bots filtered).
                      </p>
                    </div>
                    <span className="font-mono-tech text-xs" style={{ color: "var(--on-surface-variant)" }}>
                      {data.stats.totalEvents} total
                    </span>
                  </div>

                  <div className="mt-6 flex h-40 items-end justify-between gap-2 px-1">
                    {data.stats.dailySeries.map((day) => {
                      const heightPct = day.total > 0 ? Math.max(12, Math.round((day.total / maxDaily) * 100)) : 4;
                      return (
                        <div key={day.date} className="flex flex-1 flex-col items-center gap-2">
                          <div className="flex h-32 w-full items-end justify-center">
                            <div
                              className="w-7 rounded-t transition-all"
                              style={{
                                height: `${heightPct}%`,
                                backgroundColor:
                                  day.total > 0 ? "var(--primary)" : "var(--surface-high)",
                              }}
                              title={`${day.date}: ${day.visits} visits, ${day.webhooks} webhooks`}
                            />
                          </div>
                          <span
                            className="font-mono-tech text-[11px]"
                            style={{ color: "var(--on-surface-variant)" }}
                          >
                            {day.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section
                  className="rounded-lg border p-5 lg:col-span-7"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="font-display text-base font-semibold tracking-tight">
                        Signals Waiting for Triage
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        Unread leads &amp; webhooks — click any card to inspect full journey.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab("inbox")}
                      className="text-xs font-medium hover:underline"
                      style={{ color: "var(--primary)" }}
                    >
                      View all →
                    </button>
                  </div>

                  <div className="mt-4 space-y-3">
                    {waitingHotLeads.length === 0 && (
                      <div
                        className="rounded-md border p-6 text-center text-xs"
                        style={{
                          backgroundColor: "var(--surface-low)",
                          borderColor: "var(--outline-variant)",
                          color: "var(--on-surface-variant)",
                        }}
                      >
                        Inbox zero — all signals have been acknowledged.
                      </div>
                    )}

                    {waitingHotLeads.map((ev) => {
                      const journey = extractJourney(ev);
                      const intel = extractVisitorIntel(ev);
                      return (
                        <div
                          key={ev.eventId}
                          onClick={() => setSelectedEvent(ev)}
                          className="cursor-pointer rounded-md border p-3.5 transition-colors hover:border-[var(--primary)]"
                          style={{
                            backgroundColor: "var(--surface-lowest)",
                            borderColor: "var(--outline-variant)",
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="font-mono-tech rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                                style={{
                                  backgroundColor: "var(--warning-container)",
                                  color: "var(--on-warning-container)",
                                }}
                              >
                                {ev.type === "tagged_link.visit" ? "HOT" : "WEBHOOK"}
                              </span>
                              <span className="font-mono-tech text-xs" style={{ color: "var(--on-surface-variant)" }}>
                                {extractRefTag(ev)}
                              </span>
                              {intel.badges.slice(0, 3).map((b) => (
                                <span
                                  key={b.label}
                                  className="font-mono-tech rounded px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor:
                                      b.tone === "success"
                                        ? "var(--success-container)"
                                        : b.tone === "primary"
                                          ? "var(--primary-container)"
                                          : "var(--surface-low)",
                                    color:
                                      b.tone === "success"
                                        ? "var(--on-success-container)"
                                        : b.tone === "primary"
                                          ? "var(--on-primary-container)"
                                          : "var(--on-surface-variant)",
                                  }}
                                >
                                  {b.label}
                                </span>
                              ))}
                            </div>
                            <span
                              className="font-mono-tech rounded px-1.5 py-0.5 text-[11px]"
                              style={{
                                backgroundColor: "var(--surface-low)",
                                color: "var(--on-surface-variant)",
                              }}
                            >
                              {relativeTime(ev.receivedAt)}
                            </span>
                          </div>

                          <div className="mt-1.5 text-sm font-semibold">{extractHeadline(ev)}</div>
                          <div className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                            {extractMetaLine(ev)}
                          </div>

                          {journey.length > 0 && (
                            <div
                              className="font-mono-tech mt-2.5 truncate rounded px-2.5 py-1.5 text-[11px]"
                              style={{
                                backgroundColor: "var(--surface-low)",
                                color: "var(--on-surface-variant)",
                              }}
                            >
                              {journey.join(" → ")}
                            </div>
                          )}

                          <div className="mt-3 flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedEvent(ev);
                              }}
                              className="rounded-md border px-2.5 py-1 text-xs font-medium"
                              style={{ borderColor: "var(--outline-variant)" }}
                            >
                              Inspect
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleAck(ev.eventId);
                              }}
                              className="rounded-md px-2.5 py-1 text-xs font-medium"
                              style={{
                                backgroundColor: "var(--primary)",
                                color: "var(--on-primary)",
                              }}
                            >
                              Acknowledge
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ==================== INBOX VIEW ==================== */}
          {activeTab === "inbox" && (
            <div className="space-y-4">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight">Live Inbox</h1>
                <p className="mt-0.5 text-sm" style={{ color: "var(--on-surface-variant)" }}>
                  Every deduplicated webhook and tagged-link visit stored in DynamoDB.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5"
                    style={{ color: "var(--on-surface-variant)" }}
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search ?ref=, source, location, eventId..."
                    className="w-full rounded-md border py-1.5 pl-8 pr-3 text-xs outline-none focus:border-[var(--primary)]"
                    style={{
                      backgroundColor: "var(--surface-lowest)",
                      borderColor: "var(--outline-variant)",
                    }}
                  />
                </div>

                <div className="flex items-center gap-1">
                  {(["ALL", "UNREAD", "ACKED"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStatusFilter(s)}
                      className="rounded-md border px-2.5 py-1.5 text-xs font-medium"
                      style={{
                        backgroundColor:
                          statusFilter === s ? "var(--primary-container)" : "var(--surface-lowest)",
                        borderColor:
                          statusFilter === s ? "var(--primary)" : "var(--outline-variant)",
                        color:
                          statusFilter === s ? "var(--on-primary-container)" : "var(--on-surface-variant)",
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  {(["ALL", "VISIT", "WEBHOOK"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTypeFilter(t)}
                      className="rounded-md border px-2.5 py-1.5 text-xs font-medium"
                      style={{
                        backgroundColor:
                          typeFilter === t ? "var(--primary-container)" : "var(--surface-lowest)",
                        borderColor:
                          typeFilter === t ? "var(--primary)" : "var(--outline-variant)",
                        color:
                          typeFilter === t ? "var(--on-primary-container)" : "var(--on-surface-variant)",
                      }}
                    >
                      {t === "ALL" ? "All Types" : t === "VISIT" ? "Visits" : "Webhooks"}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="divide-y rounded-lg border"
                style={{
                  backgroundColor: "var(--surface-lowest)",
                  borderColor: "var(--outline-variant)",
                }}
              >
                {filteredInbox.length === 0 && (
                  <div className="p-8 text-center text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    No events match the current filter.
                  </div>
                )}

                {filteredInbox.map((ev) => (
                  <button
                    key={ev.eventId}
                    type="button"
                    onClick={() => setSelectedEvent(ev)}
                    className="flex w-full items-start justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-[var(--surface-low)]"
                    style={{ borderColor: "var(--outline-variant)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor:
                              ev.status === "UNREAD" ? "var(--primary)" : "var(--success)",
                          }}
                        />
                        <span className="truncate text-sm font-semibold">{extractHeadline(ev)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        {extractMetaLine(ev)}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="font-mono-tech text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        {relativeTime(ev.receivedAt)}
                      </div>
                      <div className="font-mono-tech mt-0.5 text-[11px] opacity-75">{ev.status}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* ==================== REMINDERS (48H CLOCK) VIEW ==================== */}
          {activeTab === "reminders" && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight">
                  48h Follow-up Reminders
                </h1>
                <p className="mt-0.5 text-sm" style={{ color: "var(--on-surface-variant)" }}>
                  EventBridge checks due follow-ups every hour and sends a single Telegram ping.
                </p>
              </div>

              <form
                onSubmit={handleSubmitNewFollowup}
                className="grid grid-cols-1 gap-3 rounded-lg border p-4 md:grid-cols-12"
                style={{
                  backgroundColor: "var(--surface-lowest)",
                  borderColor: "var(--outline-variant)",
                }}
              >
                <input
                  type="text"
                  value={newLeadId}
                  onChange={(e) => setNewLeadId(e.target.value)}
                  placeholder="Lead ID (e.g. abu-dhabi-cv)"
                  className="font-mono-tech rounded-md border px-3 py-2 text-xs outline-none focus:border-[var(--primary)] md:col-span-3"
                  style={{
                    backgroundColor: "var(--surface-low)",
                    borderColor: "var(--outline-variant)",
                  }}
                />
                <input
                  type="text"
                  value={newFupNote}
                  onChange={(e) => setNewFupNote(e.target.value)}
                  placeholder="Reminder note..."
                  className="rounded-md border px-3 py-2 text-xs outline-none focus:border-[var(--primary)] md:col-span-7"
                  style={{
                    backgroundColor: "var(--surface-low)",
                    borderColor: "var(--outline-variant)",
                  }}
                />
                <button
                  type="submit"
                  disabled={creatingFup || !newLeadId.trim() || !newFupNote.trim()}
                  className="rounded-md px-3 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 md:col-span-2"
                  style={{ backgroundColor: "var(--primary)", color: "var(--on-primary)" }}
                >
                  + Set 48h Clock
                </button>
              </form>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <section
                  className="rounded-lg border p-5"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <h2 className="font-display text-base font-semibold">
                    Pending ({pendingFollowups.length})
                  </h2>
                  <div className="mt-3 space-y-2.5">
                    {pendingFollowups.length === 0 && (
                      <p className="text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        No pending follow-ups.
                      </p>
                    )}
                    {pendingFollowups.map((f) => {
                      const due = formatDueIn(f.dueAt);
                      return (
                        <div
                          key={f.followupId}
                          className="rounded-md border p-3"
                          style={{
                            backgroundColor: "var(--surface-low)",
                            borderColor: "var(--outline-variant)",
                          }}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono-tech text-xs font-semibold">{f.leadId}</span>
                            <span
                              className="font-mono-tech rounded px-1.5 py-0.5 text-[11px] font-medium"
                              style={{
                                backgroundColor: due.overdue
                                  ? "var(--error-container)"
                                  : "var(--warning-container)",
                                color: due.overdue
                                  ? "var(--on-error-container)"
                                  : "var(--on-warning-container)",
                              }}
                            >
                              {due.label}
                            </span>
                          </div>
                          <p className="mt-1 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                            {f.note}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section
                  className="rounded-lg border p-5"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <h2 className="font-display text-base font-semibold">
                    Alerted ({alertedFollowups.length})
                  </h2>
                  <div className="mt-3 space-y-2.5">
                    {alertedFollowups.length === 0 && (
                      <p className="text-xs" style={{ color: "var(--on-surface-variant)" }}>
                        No alerted follow-ups yet.
                      </p>
                    )}
                    {alertedFollowups.map((f) => (
                      <div
                        key={f.followupId}
                        className="rounded-md border p-3 opacity-80"
                        style={{
                          backgroundColor: "var(--surface-low)",
                          borderColor: "var(--outline-variant)",
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono-tech text-xs font-semibold">{f.leadId}</span>
                          <span
                            className="font-mono-tech rounded px-1.5 py-0.5 text-[11px]"
                            style={{
                              backgroundColor: "var(--success-container)",
                              color: "var(--on-success-container)",
                            }}
                          >
                            ALERTED
                          </span>
                        </div>
                        <p className="mt-1 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                          {f.note}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ==================== SETTINGS & HEALTH VIEW ==================== */}
          {!isDemoSession && activeTab === "health" && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight">
                  Gateway Reliability &amp; Settings
                </h1>
                <p className="mt-0.5 text-sm" style={{ color: "var(--on-surface-variant)" }}>
                  Live queue health, two-stage DynamoDB idempotency invariants, and beacon snippet.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div
                  className="rounded-lg border p-4"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    SQS DLQ Depth
                  </div>
                  <div
                    className="font-display tabular-nums mt-1.5 text-3xl font-semibold"
                    style={{
                      color: data.stats.dlqDepth === 0 ? "var(--success)" : "var(--error)",
                    }}
                  >
                    {data.stats.dlqDepth}
                  </div>
                  <div className="font-mono-tech mt-1 text-[11px]" style={{ color: "var(--on-surface-variant)" }}>
                    14d retention · maxReceiveCount: 3
                  </div>
                </div>

                <div
                  className="rounded-lg border p-4"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    SQS Main Queue Depth
                  </div>
                  <div className="font-display tabular-nums mt-1.5 text-3xl font-semibold">
                    {data.stats.mainQueueDepth}
                  </div>
                  <div className="font-mono-tech mt-1 text-[11px]" style={{ color: "var(--on-surface-variant)" }}>
                    4d retention · ReportBatchItemFailures
                  </div>
                </div>

                <div
                  className="rounded-lg border p-4"
                  style={{
                    backgroundColor: "var(--surface-lowest)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  <div className="text-xs" style={{ color: "var(--on-surface-variant)" }}>
                    Idempotency TTL Guard
                  </div>
                  <div className="font-display mt-1.5 text-2xl font-semibold">30d &gt; 18d</div>
                  <div className="font-mono-tech mt-1 text-[11px]" style={{ color: "var(--on-surface-variant)" }}>
                    Stage 2 (30d) outlives SQS+DLQ (4d+14d)
                  </div>
                </div>
              </div>

              <section
                className="rounded-lg border p-5"
                style={{
                  backgroundColor: "var(--surface-lowest)",
                  borderColor: "var(--outline-variant)",
                }}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-display text-base font-semibold">
                      5-Line Visit Beacon Snippet
                    </h2>
                    <p className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
                      Paste into <span className="font-mono-tech">roshansahani.dev</span> — fires only when <span className="font-mono-tech">?ref=</span> is present.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(beaconSnippet);
                      setCopiedSnippet(true);
                      setTimeout(() => setCopiedSnippet(false), 1800);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium"
                    style={{ borderColor: "var(--outline-variant)" }}
                  >
                    {copiedSnippet ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedSnippet ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre
                  className="font-mono-tech mt-3 overflow-x-auto rounded-md border p-3 text-xs leading-relaxed"
                  style={{
                    backgroundColor: "var(--surface-low)",
                    borderColor: "var(--outline-variant)",
                  }}
                >
                  {beaconSnippet}
                </pre>
              </section>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        className={`fixed bottom-0 left-0 right-0 z-40 grid ${isDemoSession ? "grid-cols-3" : "grid-cols-4"} border-t md:hidden`}
        style={{
          backgroundColor: "var(--surface-lowest)",
          borderColor: "var(--outline-variant)",
        }}
      >
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className="flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium"
              style={{ color: active ? "var(--primary)" : "var(--on-surface-variant)" }}
            >
              {item.icon}
              <span>{item.id === "health" ? "Health" : item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Slide-Over Inspector Drawer */}
      <EventDrawer
        event={selectedEvent}
        onClose={() => setSelectedEvent(null)}
        onAck={handleAck}
        onCreateFollowup={handleCreateFollowup}
      />
    </div>
  );
}

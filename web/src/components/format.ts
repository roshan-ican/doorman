import type { InboxEvent } from "@/lib/types";

export function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "—";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function formatDueIn(iso: string): { label: string; overdue: boolean } {
  const diffMs = new Date(iso).getTime() - Date.now();
  const absHrs = Math.abs(Math.round(diffMs / 3_600_000));
  if (diffMs < 0) {
    return { label: absHrs < 1 ? "overdue" : `${absHrs}h overdue`, overdue: true };
  }
  if (absHrs < 1) {
    const mins = Math.max(1, Math.round(diffMs / 60_000));
    return { label: `in ${mins}m`, overdue: false };
  }
  return { label: `in ${absHrs}h`, overdue: false };
}

export function extractRefTag(event: InboxEvent): string {
  const ref = event.payload.ref;
  return typeof ref === "string" && ref.trim() ? `?ref=${ref}` : event.source;
}

export function extractHeadline(event: InboxEvent): string {
  if (typeof event.payload.headline === "string" && event.payload.headline.trim()) {
    return event.payload.headline;
  }
  if (event.type === "tagged_link.visit") {
    const path = typeof event.payload.path === "string" ? event.payload.path : "/";
    return `Visited ${path}`;
  }
  return `${event.source} · ${event.type}`;
}

export function extractMetaLine(event: InboxEvent): string {
  const parts: string[] = [];
  if (typeof event.payload.location === "string" && event.payload.location) {
    parts.push(event.payload.location);
  }
  if (typeof event.payload.device === "string" && event.payload.device) {
    parts.push(event.payload.device);
  }
  if (typeof event.payload.path === "string" && event.payload.path && parts.length === 0) {
    parts.push(event.payload.path);
  }
  parts.push(extractRefTag(event));
  return parts.join(" · ");
}

export function extractJourney(event: InboxEvent): string[] {
  const raw = event.payload.journey;
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item)).filter(Boolean);
  }
  return [];
}

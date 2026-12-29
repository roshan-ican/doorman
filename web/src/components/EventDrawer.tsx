"use client";

import { Building2, CheckCircle2, Clock, Globe, X } from "lucide-react";
import { useState } from "react";
import type { InboxEvent } from "@/lib/types";
import {
  extractHeadline,
  extractJourney,
  extractMetaLine,
  extractRefTag,
  extractVisitorIntel,
  relativeTime,
} from "./format";

interface EventDrawerProps {
  event: InboxEvent | null;
  onClose: () => void;
  onAck: (eventId: string, note?: string) => Promise<void>;
  onCreateFollowup: (leadId: string, note: string) => Promise<void>;
}

export function EventDrawer({ event, onClose, onAck, onCreateFollowup }: EventDrawerProps) {
  const [ackNote, setAckNote] = useState("");
  const [fupNote, setFupNote] = useState("");
  const [busy, setBusy] = useState(false);

  if (!event) return null;

  const intel = extractVisitorIntel(event);
  const journey = extractJourney(event);
  const refTag = extractRefTag(event);

  const handleAck = async () => {
    setBusy(true);
    try {
      await onAck(event.eventId, ackNote.trim() || undefined);
      setAckNote("");
    } finally {
      setBusy(false);
    }
  };

  const handleFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fupNote.trim()) return;
    setBusy(true);
    try {
      const leadId =
        typeof event.payload.ref === "string" && event.payload.ref
          ? `${event.payload.ref}-${event.eventId.slice(-4)}`
          : event.eventId;
      await onCreateFollowup(leadId, fupNote.trim());
      setFupNote("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-[460px] flex-col border-l"
        style={{
          backgroundColor: "var(--surface-lowest)",
          borderColor: "var(--outline-variant)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-start justify-between border-b px-5 py-4"
          style={{ borderColor: "var(--outline-variant)" }}
        >
          <div className="min-w-0 pr-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="font-mono-tech rounded px-1.5 py-0.5 text-[11px] font-medium uppercase"
                style={{
                  backgroundColor:
                    event.status === "UNREAD"
                      ? "var(--primary-container)"
                      : "var(--success-container)",
                  color:
                    event.status === "UNREAD"
                      ? "var(--on-primary-container)"
                      : "var(--on-success-container)",
                }}
              >
                {event.status}
              </span>
              <span className="font-mono-tech text-xs" style={{ color: "var(--on-surface-variant)" }}>
                {refTag}
              </span>
              {intel.badges.map((b) => (
                <span
                  key={b.label}
                  className="font-mono-tech rounded px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor:
                      b.tone === "warning"
                        ? "var(--warning-container)"
                        : b.tone === "success"
                          ? "var(--success-container)"
                          : b.tone === "primary"
                            ? "var(--primary-container)"
                            : "var(--surface-low)",
                    color:
                      b.tone === "warning"
                        ? "var(--on-warning-container)"
                        : b.tone === "success"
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
            <h3 className="font-display mt-1.5 text-lg font-semibold leading-snug">
              {extractHeadline(event)}
            </h3>
            <p className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
              {extractMetaLine(event)} · {relativeTime(event.receivedAt)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-md border p-1.5 transition-colors hover:opacity-80"
            style={{ borderColor: "var(--outline-variant)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* Visitor & Network Intelligence Summary */}
          {(intel.profile || intel.org || intel.network || intel.referrerHost) && (
            <div>
              <h4
                className="text-xs font-semibold uppercase tracking-wider"
                style={{ color: "var(--on-surface-variant)" }}
              >
                Visitor &amp; Network Intel
              </h4>
              <div
                className="mt-2 grid grid-cols-2 gap-3 rounded-md border p-3 text-xs"
                style={{
                  backgroundColor: "var(--surface-low)",
                  borderColor: "var(--outline-variant)",
                }}
              >
                <div>
                  <div className="flex items-center gap-1" style={{ color: "var(--on-surface-variant)" }}>
                    <Building2 className="h-3 w-3" />
                    <span>Network / Org</span>
                  </div>
                  <div className="mt-0.5 font-medium">
                    {intel.vpnDetected
                      ? `VPN (${intel.org ?? intel.network ?? "Proxy"})${intel.likelyLocation ? ` · Real: ${intel.likelyLocation}` : ""}`
                      : intel.org
                        ? `${intel.org}${intel.networkDomain ? ` (${intel.networkDomain})` : ""}`
                        : intel.network
                          ? `${intel.network} (ISP)`
                          : "Not detected"}
                  </div>
                </div>

                <div>
                  <div className="flex items-center gap-1" style={{ color: "var(--on-surface-variant)" }}>
                    <Globe className="h-3 w-3" />
                    <span>Referrer &amp; Local Time</span>
                  </div>
                  <div className="mt-0.5 font-medium">
                    {[intel.referrerHost ? `via ${intel.referrerHost}` : "Direct", intel.visitorLocalTime]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>

                {intel.profile && (
                  <div className="col-span-2 grid grid-cols-4 gap-2 border-t pt-2.5" style={{ borderColor: "var(--outline-variant)" }}>
                    <div>
                      <div style={{ color: "var(--on-surface-variant)" }}>Visits</div>
                      <div className="font-mono-tech tabular-nums mt-0.5 text-sm font-semibold">
                        {intel.profile.visitCount}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: "var(--on-surface-variant)" }}>CV Clicks</div>
                      <div className="font-mono-tech tabular-nums mt-0.5 text-sm font-semibold">
                        {intel.profile.cvClickCount}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: "var(--on-surface-variant)" }}>CTA / Links</div>
                      <div className="font-mono-tech tabular-nums mt-0.5 text-sm font-semibold">
                        {intel.profile.ctaClickCount + intel.profile.redirectClickCount}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: "var(--on-surface-variant)" }}>Ref People</div>
                      <div className="font-mono-tech tabular-nums mt-0.5 text-sm font-semibold">
                        {intel.profile.refUniqueVisitors}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {journey.length > 0 && (
            <div>
              <h4
                className="text-xs font-semibold uppercase tracking-wider"
                style={{ color: "var(--on-surface-variant)" }}
              >
                Visitor Journey
              </h4>
              <ol
                className="mt-2 space-y-1.5 rounded-md border p-3"
                style={{
                  backgroundColor: "var(--surface-low)",
                  borderColor: "var(--outline-variant)",
                }}
              >
                {journey.map((step, i) => (
                  <li key={`${step}-${i}`} className="flex items-center gap-2 text-xs">
                    <span
                      className="font-mono-tech flex h-5 w-5 shrink-0 items-center justify-center rounded text-[11px] font-medium"
                      style={{
                        backgroundColor: "var(--surface-lowest)",
                        color: "var(--primary)",
                      }}
                    >
                      {i + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <div>
            <h4
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--on-surface-variant)" }}
            >
              Payload (Redacted)
            </h4>
            <pre
              className="font-mono-tech mt-2 overflow-x-auto rounded-md border p-3 text-xs leading-relaxed"
              style={{
                backgroundColor: "var(--surface-low)",
                borderColor: "var(--outline-variant)",
                color: "var(--on-surface)",
              }}
            >
              {JSON.stringify(event.payload, null, 2)}
            </pre>
          </div>

          <div
            className="grid grid-cols-2 gap-2 rounded-md border p-3 text-xs"
            style={{
              backgroundColor: "var(--surface-low)",
              borderColor: "var(--outline-variant)",
            }}
          >
            <div>
              <div style={{ color: "var(--on-surface-variant)" }}>eventId</div>
              <div className="font-mono-tech mt-0.5 truncate">{event.eventId}</div>
            </div>
            <div>
              <div style={{ color: "var(--on-surface-variant)" }}>correlationId</div>
              <div className="font-mono-tech mt-0.5 truncate">{event.correlationId}</div>
            </div>
            <div className="col-span-2">
              <div style={{ color: "var(--on-surface-variant)" }}>receivedAt</div>
              <div className="font-mono-tech mt-0.5">{event.receivedAt}</div>
            </div>
          </div>

          {event.status === "UNREAD" && (
            <div
              className="rounded-md border p-3.5"
              style={{ borderColor: "var(--outline-variant)" }}
            >
              <label className="block text-xs font-semibold">Acknowledge Event</label>
              <input
                type="text"
                value={ackNote}
                onChange={(e) => setAckNote(e.target.value)}
                placeholder="Optional note (e.g. replied on LinkedIn)"
                className="mt-2 w-full rounded-md border px-2.5 py-1.5 text-xs outline-none focus:border-[var(--primary)]"
                style={{
                  backgroundColor: "var(--surface-low)",
                  borderColor: "var(--outline-variant)",
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleAck}
                className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{
                  backgroundColor: "var(--primary)",
                  color: "var(--on-primary)",
                }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Acknowledge
              </button>
            </div>
          )}

          <form
            onSubmit={handleFollowup}
            className="rounded-md border p-3.5"
            style={{ borderColor: "var(--outline-variant)" }}
          >
            <label className="block text-xs font-semibold">Set 48h Follow-up Reminder</label>
            <input
              type="text"
              value={fupNote}
              onChange={(e) => setFupNote(e.target.value)}
              placeholder="e.g. Check if they viewed GitHub & follow up"
              className="mt-2 w-full rounded-md border px-2.5 py-1.5 text-xs outline-none focus:border-[var(--primary)]"
              style={{
                backgroundColor: "var(--surface-low)",
                borderColor: "var(--outline-variant)",
              }}
            />
            <button
              type="submit"
              disabled={busy || !fupNote.trim()}
              className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold transition-colors hover:opacity-90 disabled:opacity-50"
              style={{
                borderColor: "var(--outline-variant)",
                backgroundColor: "var(--surface-low)",
              }}
            >
              <Clock className="h-3.5 w-3.5" />
              Schedule +48h Reminder
            </button>
          </form>
        </div>
      </aside>
    </div>
  );
}

"use client";

import { CheckCircle2, Clock, X } from "lucide-react";
import { useState } from "react";
import type { InboxEvent } from "@/lib/types";
import { extractHeadline, extractJourney, extractMetaLine, extractRefTag, relativeTime } from "./format";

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
            <div className="flex items-center gap-2">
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

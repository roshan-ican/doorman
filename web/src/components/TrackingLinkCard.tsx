"use client";

import { Check, Copy } from "lucide-react";
import { useMemo, useState } from "react";

const PAGE_OPTIONS = ["/", "/resume", "/projects", "/pricing"];

function deterministicMatrix(seed: string): boolean[][] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const size = 11;
  const grid: boolean[][] = [];
  for (let r = 0; r < size; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c++) {
      const inFinder =
        (r < 3 && c < 3) || (r < 3 && c >= size - 3) || (r >= size - 3 && c < 3);
      if (inFinder) {
        const edge =
          r === 0 ||
          r === 2 ||
          r === size - 1 ||
          r === size - 3 ||
          c === 0 ||
          c === 2 ||
          c === size - 1 ||
          c === size - 3;
        row.push(edge || (r === 1 && c === 1) || (r === 1 && c === size - 2) || (r === size - 2 && c === 1));
      } else {
        hash ^= (r * 31 + c * 17) & 0xff;
        hash = Math.imul(hash, 16777619);
        row.push((hash & 1) === 1);
      }
    }
    grid.push(row);
  }
  return grid;
}

export function TrackingLinkCard({ baseUrl }: { baseUrl: string }) {
  const [slug, setSlug] = useState("linkedin-outreach");
  const [page, setPage] = useState("/");
  const [copied, setCopied] = useState(false);

  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanSlug = slug.trim().replace(/[^a-zA-Z0-9._-]/g, "-") || "direct";
  const fullUrl = `${cleanBase}${page === "/" ? "" : page}?ref=${cleanSlug}`;

  const matrix = useMemo(() => deterministicMatrix(fullUrl), [fullUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  return (
    <section
      className="rounded-lg border p-5"
      style={{
        backgroundColor: "var(--surface-lowest)",
        borderColor: "var(--outline-variant)",
      }}
    >
      <h2 className="font-display text-base font-semibold tracking-tight">
        Make a Tracking Link &amp; QR
      </h2>
      <p className="mt-0.5 text-xs" style={{ color: "var(--on-surface-variant)" }}>
        Generate a tagged <span className="font-mono-tech">?ref=</span> URL for DMs, LinkedIn, or your CV.
      </p>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="ref-slug"
            className="block text-xs font-medium"
            style={{ color: "var(--on-surface-variant)" }}
          >
            Link Name
          </label>
          <input
            id="ref-slug"
            type="text"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="abu-dhabi-dm"
            className="font-mono-tech mt-1 w-full rounded-md border px-2.5 py-1.5 text-xs outline-none transition-colors focus:border-[var(--primary)]"
            style={{
              backgroundColor: "var(--surface-low)",
              borderColor: "var(--outline-variant)",
              color: "var(--on-surface)",
            }}
          />
        </div>

        <div>
          <label
            htmlFor="ref-page"
            className="block text-xs font-medium"
            style={{ color: "var(--on-surface-variant)" }}
          >
            Page
          </label>
          <select
            id="ref-page"
            value={page}
            onChange={(e) => setPage(e.target.value)}
            className="font-mono-tech mt-1 w-full rounded-md border px-2.5 py-1.5 text-xs outline-none transition-colors focus:border-[var(--primary)]"
            style={{
              backgroundColor: "var(--surface-low)",
              borderColor: "var(--outline-variant)",
              color: "var(--on-surface)",
            }}
          >
            {PAGE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div
        className="mt-4 flex items-center gap-3 rounded-md border p-3"
        style={{
          backgroundColor: "var(--surface-low)",
          borderColor: "var(--outline-variant)",
        }}
      >
        <svg
          viewBox="0 0 11 11"
          className="h-12 w-12 shrink-0 rounded bg-white p-1"
          aria-label="Tracking link QR preview"
        >
          {matrix.map((row, r) =>
            row.map((cell, c) =>
              cell ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#191b23" /> : null,
            ),
          )}
        </svg>

        <div className="min-w-0 flex-1">
          <p
            className="font-mono-tech truncate text-xs font-medium"
            style={{ color: "var(--primary)" }}
            title={fullUrl}
          >
            {fullUrl}
          </p>
          <button
            type="button"
            onClick={handleCopy}
            className="mt-2 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
            style={{
              backgroundColor: "var(--primary)",
              color: "var(--on-primary)",
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy Link"}
          </button>
        </div>
      </div>
    </section>
  );
}

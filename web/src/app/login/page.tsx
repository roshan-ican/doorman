"use client";

import { Eye, Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

export default function LoginPage() {
  const router = useRouter();
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState<"passcode" | "demo" | null>(null);

  const submit = async (payload: { passcode?: string; mode?: "demo" }, kind: "passcode" | "demo") => {
    setError("");
    setLoading(kind);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setError("Incorrect passcode");
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setError("Network error — try again");
    } finally {
      setLoading(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submit({ passcode }, "passcode");
  };

  return (
    <main
      className="flex min-h-screen items-center justify-center p-4"
      style={{ backgroundColor: "var(--bg)" }}
    >
      <div
        className="w-full max-w-sm rounded-lg border p-6"
        style={{
          backgroundColor: "var(--surface-lowest)",
          borderColor: "var(--outline-variant)",
        }}
      >
        <div className="flex items-center gap-2.5">
          <div
            className="font-display flex h-9 w-9 items-center justify-center rounded-md text-xs font-bold"
            style={{ backgroundColor: "var(--primary)", color: "var(--on-primary)" }}
          >
            DM
          </div>
          <div>
            <h1 className="font-display text-base font-semibold leading-tight">Doorman</h1>
            <p
              className="font-mono-tech text-[11px]"
              style={{ color: "var(--on-surface-variant)" }}
            >
              AWS Webhook &amp; Lead Telemetry Cockpit
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-3">
          <div>
            <label
              htmlFor="passcode"
              className="block text-xs font-medium"
              style={{ color: "var(--on-surface-variant)" }}
            >
              Owner or Guest Passcode
            </label>
            <input
              id="passcode"
              type="password"
              autoFocus
              required
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="Enter passcode"
              className="font-mono-tech mt-1 w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              style={{
                backgroundColor: "var(--surface-low)",
                borderColor: "var(--outline-variant)",
              }}
            />
          </div>

          {error && (
            <p className="text-xs font-medium" style={{ color: "var(--error)" }}>
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading !== null || !passcode.trim()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              backgroundColor: "var(--primary)",
              color: "var(--on-primary)",
            }}
          >
            <Lock className="h-3.5 w-3.5" />
            {loading === "passcode" ? "Unlocking..." : "Unlock Cockpit"}
          </button>
        </form>

        <div className="my-4 flex items-center gap-2">
          <div className="h-px flex-1" style={{ backgroundColor: "var(--outline-variant)" }} />
          <span className="font-mono-tech text-[10px] uppercase" style={{ color: "var(--on-surface-variant)" }}>
            or preview
          </span>
          <div className="h-px flex-1" style={{ backgroundColor: "var(--outline-variant)" }} />
        </div>

        <button
          type="button"
          disabled={loading !== null}
          onClick={() => void submit({ mode: "demo" }, "demo")}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold transition-colors hover:border-[var(--primary)] disabled:opacity-50"
          style={{
            backgroundColor: "var(--surface-low)",
            borderColor: "var(--outline-variant)",
            color: "var(--on-surface)",
          }}
        >
          <Eye className="h-3.5 w-3.5" />
          {loading === "demo" ? "Opening Demo..." : "Try Interactive Demo (Sample Data)"}
        </button>

        <p
          className="mt-2.5 text-center text-[11px]"
          style={{ color: "var(--on-surface-variant)" }}
        >
          Demo passcode: <span className="font-mono-tech font-medium">doorman-demo</span> · Sandbox data only
        </p>
      </div>
    </main>
  );
}

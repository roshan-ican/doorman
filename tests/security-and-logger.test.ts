import { describe, expect, it } from "vitest";
import { isPreviewBot } from "../src/lib/bot-filter.js";
import { detectVpn } from "../src/lib/geo.js";
import { createLogger, redactString, redactValue } from "../src/lib/logger.js";
import { computeHmacSha256, verifyApiKey, verifyHmacSignature } from "../src/lib/security.js";

describe("security helpers", () => {
  it("accepts a valid HMAC-SHA256 signature with fresh timestamp", () => {
    const secret = "top-secret-key";
    const body = JSON.stringify({ hello: "world" });
    const nowMs = 1_700_000_000_000;
    const ts = String(Math.floor(nowMs / 1000));
    const sig = `sha256=${computeHmacSha256(secret, body, ts)}`;

    expect(
      verifyHmacSignature({
        secret,
        rawBody: body,
        signatureHeader: sig,
        timestampHeader: ts,
        nowMs,
      }),
    ).toEqual({ valid: true });
  });

  it("rejects tampered payloads and forged signatures", () => {
    const secret = "top-secret-key";
    const sig = `sha256=${computeHmacSha256(secret, '{"a":1}')}`;
    expect(
      verifyHmacSignature({
        secret,
        rawBody: '{"a":2}',
        signatureHeader: sig,
      }),
    ).toEqual({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects stale timestamps outside the 5-minute replay window", () => {
    const secret = "top-secret-key";
    const body = '{"a":1}';
    const nowMs = 1_700_000_000_000;
    const staleTs = String(Math.floor(nowMs / 1000) - 600);
    const sig = computeHmacSha256(secret, body, staleTs);

    expect(
      verifyHmacSignature({
        secret,
        rawBody: body,
        signatureHeader: sig,
        timestampHeader: staleTs,
        nowMs,
      }),
    ).toEqual({ valid: false, reason: "timestamp_out_of_window" });
  });

  it("verifies API keys in constant time", () => {
    expect(verifyApiKey("my-key-123", "my-key-123")).toBe(true);
    expect(verifyApiKey("wrong-key", "my-key-123")).toBe(false);
    expect(verifyApiKey(undefined, "my-key-123")).toBe(false);
  });
});

describe("PII and secret log redaction", () => {
  it("redacts emails, phones, bearer tokens, Telegram tokens, and sensitive keys", () => {
    const lines: string[] = [];
    const log = createLogger({ correlationId: "corr_1" }, (line) => lines.push(line));

    log.info("Received contact alice@example.com phone +1-555-234-5678", {
      authorization: "Bearer super-secret-jwt",
      botToken: "123456789:AAHfakeTelegramBotTokenXYZ12345",
      nested: {
        email: "bob@company.io",
        note: "Call 123456789:AAHfakeTelegramBotTokenXYZ12345 or Bearer abc.def.ghi",
      },
    });

    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.message).toBe("Received contact [REDACTED_EMAIL] phone [REDACTED_PHONE]");
    expect(parsed.authorization).toBe("[REDACTED]");
    expect(parsed.botToken).toBe("[REDACTED]");
    expect((parsed.nested as Record<string, unknown>).email).toBe("[REDACTED]");
    expect((parsed.nested as Record<string, unknown>).note).toBe(
      "Call [REDACTED_TG_TOKEN] or Bearer [REDACTED_TOKEN]",
    );
    expect(redactString("plain text")).toBe("plain text");
    expect(redactValue(42)).toBe(42);
  });
});

describe("bot filter", () => {
  it("detects link-preview bots and crawlers while allowing real browsers", () => {
    expect(isPreviewBot("LinkedInBot/1.0 (compatible; Mozilla/5.0)")).toBe(true);
    expect(isPreviewBot("WhatsApp/2.23.20.0")).toBe(true);
    expect(isPreviewBot("Slackbot-LinkExpanding 1.0")).toBe(true);
    expect(isPreviewBot("")).toBe(true);
    expect(
      isPreviewBot(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0",
      ),
    ).toBe(false);
  });
});

describe("VPN detection", () => {
  it("flags known VPN operators and timezone mismatches with likely physical location", () => {
    expect(
      detectVpn({
        rawOrg: "Artikel10 e.V.",
        ipTimezone: "Europe/Berlin",
        browserTimezone: "Asia/Dubai",
      }),
    ).toEqual({
      vpnDetected: true,
      vpnReason: "both",
      likelyLocation: "🇦🇪 Dubai, AE",
    });

    expect(
      detectVpn({
        rawOrg: "Etisalat",
        ipTimezone: "Asia/Dubai",
        browserTimezone: "Asia/Dubai",
      }),
    ).toEqual({
      vpnDetected: false,
    });
  });
});


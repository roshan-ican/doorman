import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_MAX_SKEW_SECONDS = 300; // 5 minutes

export function computeHmacSha256(secret: string, body: string, timestamp?: string): string {
  const signingInput = timestamp ? `${timestamp}.${body}` : body;
  return createHmac("sha256", secret).update(signingInput, "utf8").digest("hex");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface HmacVerificationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Verifies `x-doorman-signature` (format: `sha256=<hex>` or `<hex>`)
 * with optional `x-doorman-timestamp` (unix seconds) replay protection.
 */
export function verifyHmacSignature(params: {
  secret: string;
  rawBody: string;
  signatureHeader?: string;
  timestampHeader?: string;
  nowMs?: number;
  maxSkewSeconds?: number;
}): HmacVerificationResult {
  const {
    secret,
    rawBody,
    signatureHeader,
    timestampHeader,
    nowMs = Date.now(),
    maxSkewSeconds = DEFAULT_MAX_SKEW_SECONDS,
  } = params;

  if (!secret) {
    return { valid: false, reason: "missing_server_secret" };
  }
  if (!signatureHeader) {
    return { valid: false, reason: "missing_signature" };
  }

  const normalizedSig = signatureHeader.trim().replace(/^sha256=/i, "");
  if (!/^[a-f0-9]{64}$/i.test(normalizedSig)) {
    return { valid: false, reason: "malformed_signature" };
  }

  if (timestampHeader !== undefined) {
    const parsedTs = Number(timestampHeader);
    if (!Number.isFinite(parsedTs)) {
      return { valid: false, reason: "invalid_timestamp" };
    }
    const skewSeconds = Math.abs(Math.floor(nowMs / 1000) - parsedTs);
    if (skewSeconds > maxSkewSeconds) {
      return { valid: false, reason: "timestamp_out_of_window" };
    }
  }

  const expected = computeHmacSha256(secret, rawBody, timestampHeader);
  if (!constantTimeEqual(expected.toLowerCase(), normalizedSig.toLowerCase())) {
    return { valid: false, reason: "signature_mismatch" };
  }

  return { valid: true };
}

export function verifyApiKey(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  return constantTimeEqual(provided.trim(), expected.trim());
}

/**
 * Produces a non-reversible visitor fingerprint without persisting raw IPs.
 * Prioritizes persistent `visitorId` (cross-day browser ID), then falls back
 * to hashed `IP + User-Agent` (works across tabs & PDF redirect clicks),
 * and finally `sessionId` if neither IP nor visitorId is available.
 */
export function hashVisitorKey(parts: {
  visitorId?: string;
  sessionId?: string;
  sourceIp?: string;
  userAgent?: string;
}): string {
  const basis = parts.visitorId
    ? `vid:${parts.visitorId}`
    : parts.sourceIp
      ? `ipua:${parts.sourceIp}|${parts.userAgent ?? "unknown"}`
      : parts.sessionId
        ? `sid:${parts.sessionId}`
        : `ua:${parts.userAgent ?? "unknown"}`;
  return createHash("sha256").update(basis, "utf8").digest("hex").slice(0, 24);
}

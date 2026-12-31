export const SESSION_COOKIE_NAME = "doorman_session";
export type SessionRole = "owner" | "demo";

const DEFAULT_DEMO_PASSCODE = "doorman-demo";

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function getDemoPasscode(): string {
  return (process.env.DOORMAN_DEMO_PASSCODE ?? DEFAULT_DEMO_PASSCODE).trim();
}

export async function createSessionToken(
  ownerPasscode: string,
  role: SessionRole = "owner",
): Promise<string> {
  const enc = new TextEncoder();
  const signingSecret = ownerPasscode.trim() || "doorman-local-dev";
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`doorman-session-v1:${role}`));
  return `v1.${role}.${toHex(sig)}`;
}

export async function resolveSessionRole(
  token: string | undefined,
  ownerPasscode: string | undefined,
): Promise<SessionRole | null> {
  if (!ownerPasscode || !ownerPasscode.trim()) {
    return "owner";
  }
  if (!token) return null;

  const expectedOwner = await createSessionToken(ownerPasscode, "owner");
  if (constantTimeEqualStrings(token, expectedOwner)) {
    return "owner";
  }

  const expectedDemo = await createSessionToken(ownerPasscode, "demo");
  if (constantTimeEqualStrings(token, expectedDemo)) {
    return "demo";
  }

  return null;
}

export function verifyPasscodeInput(input: string, expected: string): boolean {
  if (!expected.trim()) return false;
  return constantTimeEqualStrings(input.trim(), expected.trim());
}

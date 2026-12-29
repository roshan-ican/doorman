export const SESSION_COOKIE_NAME = "doorman_session";
const TOKEN_PREFIX = "v1.";
const SIGNING_PAYLOAD = "doorman-owner-session-v1";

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

export async function createSessionToken(passcode: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(passcode),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(SIGNING_PAYLOAD));
  return `${TOKEN_PREFIX}${toHex(sig)}`;
}

export async function verifySessionToken(
  token: string | undefined,
  passcode: string | undefined,
): Promise<boolean> {
  if (!passcode || !passcode.trim()) return true;
  if (!token) return false;
  const expected = await createSessionToken(passcode.trim());
  return constantTimeEqualStrings(token, expected);
}

export function verifyPasscodeInput(input: string, passcode: string): boolean {
  return constantTimeEqualStrings(input.trim(), passcode.trim());
}

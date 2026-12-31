import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME, resolveSessionRole, type SessionRole } from "./auth";

export async function getCurrentSessionRole(): Promise<SessionRole | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return resolveSessionRole(token, process.env.DOORMAN_UI_PASSCODE);
}

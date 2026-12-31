import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, createSessionToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * Direct shareable preview link: https://doorman-cockpit.vercel.app/demo
 * Sets a read-safe Demo session cookie (never touches live DynamoDB) and redirects to /.
 */
export async function GET(request: NextRequest) {
  const ownerPasscode = process.env.DOORMAN_UI_PASSCODE?.trim() ?? "";
  const homeUrl = new URL("/", request.url);
  const response = NextResponse.redirect(homeUrl);

  if (ownerPasscode) {
    const token = await createSessionToken(ownerPasscode, "demo");
    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 7,
    });
  }

  return response;
}

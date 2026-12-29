import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  verifyPasscodeInput,
} from "@/lib/auth";

export async function POST(request: Request) {
  const configured = process.env.DOORMAN_UI_PASSCODE;
  if (!configured || !configured.trim()) {
    return NextResponse.json({ ok: true });
  }

  let passcode = "";
  try {
    const body = (await request.json()) as { passcode?: string };
    passcode = typeof body.passcode === "string" ? body.passcode : "";
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (!verifyPasscodeInput(passcode, configured)) {
    return NextResponse.json({ error: "Invalid passcode" }, { status: 401 });
  }

  const token = await createSessionToken(configured.trim());
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
  return response;
}

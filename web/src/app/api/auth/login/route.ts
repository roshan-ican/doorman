import { NextResponse } from "next/server";
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  getDemoPasscode,
  verifyPasscodeInput,
} from "@/lib/auth";

export async function POST(request: Request) {
  const ownerPasscode = process.env.DOORMAN_UI_PASSCODE?.trim() ?? "";
  if (!ownerPasscode) {
    return NextResponse.json({ ok: true, role: "owner" });
  }

  let passcode = "";
  let mode = "";
  try {
    const body = (await request.json()) as { passcode?: string; mode?: string };
    passcode = typeof body.passcode === "string" ? body.passcode : "";
    mode = typeof body.mode === "string" ? body.mode : "";
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  let role: "owner" | "demo" | null = null;
  if (mode === "demo" || verifyPasscodeInput(passcode, getDemoPasscode())) {
    role = "demo";
  } else if (verifyPasscodeInput(passcode, ownerPasscode)) {
    role = "owner";
  }

  if (!role) {
    return NextResponse.json({ error: "Invalid passcode" }, { status: 401 });
  }

  const token = await createSessionToken(ownerPasscode, role);
  const response = NextResponse.json({ ok: true, role });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: role === "owner" ? 60 * 60 * 24 * 30 : 60 * 60 * 24 * 7,
  });
  return response;
}

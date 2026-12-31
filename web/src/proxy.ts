import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, resolveSessionRole } from "@/lib/auth";

export async function proxy(request: NextRequest) {
  const passcode = process.env.DOORMAN_UI_PASSCODE;
  if (!passcode || !passcode.trim()) {
    return NextResponse.next();
  }

  const { pathname } = request.nextUrl;
  if (
    pathname === "/login" ||
    pathname === "/demo" ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/_next/") ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const role = await resolveSessionRole(token, passcode);
  if (role === "owner" || role === "demo") {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.url);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};

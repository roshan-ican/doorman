import { NextResponse } from "next/server";
import { fetchDashboardSnapshot } from "@/lib/doorman-server";
import { getCurrentSessionRole } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const role = await getCurrentSessionRole();
    if (!role) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    const snapshot = await fetchDashboardSnapshot(role === "demo");
    return NextResponse.json(snapshot);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch dashboard data";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

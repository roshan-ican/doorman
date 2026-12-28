import { NextResponse } from "next/server";
import { fetchDashboardSnapshot } from "@/lib/doorman-server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const snapshot = await fetchDashboardSnapshot();
    return NextResponse.json(snapshot);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch dashboard data";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

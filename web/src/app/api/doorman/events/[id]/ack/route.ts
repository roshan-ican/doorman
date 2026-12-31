import { NextResponse } from "next/server";
import { acknowledgeEvent } from "@/lib/doorman-server";
import { getCurrentSessionRole } from "@/lib/session";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const role = await getCurrentSessionRole();
    if (!role) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const { id } = await context.params;
    let note: string | undefined;
    try {
      const body = (await request.json()) as { note?: string };
      if (typeof body.note === "string" && body.note.trim()) {
        note = body.note.trim();
      }
    } catch {
      // optional body
    }

    await acknowledgeEvent(decodeURIComponent(id), note, role === "demo");
    return NextResponse.json({ ok: true, eventId: id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to acknowledge event";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

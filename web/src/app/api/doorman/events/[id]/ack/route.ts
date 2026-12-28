import { NextResponse } from "next/server";
import { acknowledgeEvent } from "@/lib/doorman-server";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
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

    await acknowledgeEvent(decodeURIComponent(id), note);
    return NextResponse.json({ ok: true, eventId: id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to acknowledge event";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

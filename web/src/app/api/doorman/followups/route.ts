import { NextResponse } from "next/server";
import { createFollowupReminder } from "@/lib/doorman-server";
import { getCurrentSessionRole } from "@/lib/session";

export async function POST(request: Request) {
  try {
    const role = await getCurrentSessionRole();
    if (!role) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const body = (await request.json()) as { leadId?: string; note?: string; dueAt?: string };
    if (!body.leadId?.trim() || !body.note?.trim()) {
      return NextResponse.json({ error: "leadId and note are required" }, { status: 400 });
    }
    const followup = await createFollowupReminder(
      {
        leadId: body.leadId.trim(),
        note: body.note.trim(),
        dueAt: body.dueAt,
      },
      role === "demo",
    );
    return NextResponse.json({ followup }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create follow-up";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

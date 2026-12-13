import { NextResponse } from "next/server";
import { getSyncRuntime, INTERACTIVE_SYNC_MS } from "@/lib/ingest/runtime";

export const maxDuration = 300;

export async function POST() {
  const rt = getSyncRuntime();
  const userId = await rt.currentUserId();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await rt.syncOne(userId, { deadlineMs: INTERACTIVE_SYNC_MS });
    if (!result) return NextResponse.json({ error: "not_connected" }, { status: 409 });
    if (result.status === "busy") return NextResponse.json({ error: "sync_running" }, { status: 409 });
    return NextResponse.json(result);
  } catch (e) {
    console.error("sync failed", e);
    return NextResponse.json({ error: "sync_failed" }, { status: 500 });
  }
}

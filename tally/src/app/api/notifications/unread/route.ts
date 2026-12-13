import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { unreadSummary } from "@/lib/data/notifications";
import { isValidSince } from "@/lib/notify/poll";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The bell's poll: { count, newest } and, with `?since=<created_at>`, `newCount` (unread items newer than that).
 * RLS-scoped; signed out is 401.
 */
export async function GET(request: Request) {
  const sb = await createServerSupabase();
  const { data } = await sb.auth.getUser();
  if (!data.user) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  const since = new URL(request.url).searchParams.get("since");
  if (since !== null && !isValidSince(since)) {
    return NextResponse.json({ error: "bad since" }, { status: 400, headers: NO_STORE });
  }
  try {
    return NextResponse.json(await unreadSummary(sb, since === null ? {} : { since }), { headers: NO_STORE });
  } catch (e) {
    console.error("unread notifications failed", e);
    return NextResponse.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}

import { NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase/admin";

const DB_TIMEOUT_MS = 3000;
export const dynamic = "force-dynamic";

/** Public liveness check: only { ok, db }, never any detail about what failed. 503 when the database cannot be reached. */
export async function GET() {
  let db = false;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), DB_TIMEOUT_MS);
  try {
    const query = createAdminSupabase().from("categories").select("id").limit(1).abortSignal(ctl.signal);
    const timeout = new Promise<never>((_, reject) => ctl.signal.addEventListener("abort", () => reject(new Error("timeout"))));
    const { error } = await Promise.race([query, timeout]);
    db = !error;
  } catch {
    db = false;
  } finally {
    clearTimeout(timer);
  }
  return NextResponse.json({ ok: true, db }, { status: db ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

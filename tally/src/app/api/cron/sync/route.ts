import { NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/cron-auth";
import { CRON_MIN_USER_MS, cronMinUserMsForProvider, getSmsRuntime, getSyncRuntime } from "@/lib/ingest/runtime";
import { cronUserBudgetMs } from "@/lib/ingest/pace";
import { lazyExtractor } from "@/lib/ingest/extract";
import { drainAllPending } from "@/lib/ingest/pending";

export const maxDuration = 300;
const BUDGET_MS = (maxDuration - 15) * 1000; // keep 15 s of maxDuration free at the end

export async function POST(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const startedAt = Date.now();
  const rt = getSyncRuntime();
  const ids = await rt.connectedUserIds();
  let minUserMs = CRON_MIN_USER_MS;
  try {
    minUserMs = cronMinUserMsForProvider();
  } catch (e) {
    console.error("reading the AI config failed; using the Claude budget", e);
  }
  const results: Array<{ userId: string; status?: string; error?: string; processed?: number; added?: number; linked?: number; flagged?: number }> = [];
  let next = 0;
  for (; next < ids.length; next++) {
    const userId = ids[next];
    const left = BUDGET_MS - (Date.now() - startedAt);
    if (left < minUserMs) break; // the rest run on the next cron
    try {
      // The deadline only stops new emails from starting: one already running may take a worst-case email's time
      // past it, so that much is held back from what is left.
      // A fair share of what is left between this user and those after them: a lone user gets nearly all of it.
      const r = await rt.syncOne(userId, { deadlineMs: cronUserBudgetMs(left, minUserMs, ids.length - next) });
      results.push(r ? { userId, ...r } : { userId, error: "not_connected" });
    } catch (e) {
      console.error("cron sync failed for a user", e);
      results.push({ userId, error: "sync_failed" });
    }
  }
  // Queued SMS for users with no Gmail sync to drain them, within what is left of the function's time.
  try {
    const sms = getSmsRuntime();
    const left = BUDGET_MS - (Date.now() - startedAt);
    if (left > 0) await drainAllPending(sms.admin(), { extractor: () => lazyExtractor(() => sms.extractor()), now: () => sms.now() }, { budgetMs: left });
  } catch (e) {
    console.error("cron sms drain failed", e);
  }
  return NextResponse.json({ results, remaining: ids.length - next });
}

// Vercel Cron issues GET requests with the same Authorization header.
export const GET = POST;

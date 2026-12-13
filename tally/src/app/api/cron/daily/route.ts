import { NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/cron-auth";
import { getDailyRuntime } from "@/lib/ingest/runtime";
import { runDailyJobs, type DailyResult } from "@/lib/jobs/daily";
import { toISTDate } from "@/lib/money/dates";

export const maxDuration = 300;

const START_NEW_USERS_UNTIL_MS = 240_000; // stop starting users after about 240 s
const DRAIN_RESERVE_MS = 15_000; // keep this much of maxDuration free at the end

export async function POST(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const rt = getDailyRuntime();
  const clock = rt.clock ?? Date.now;
  const startedAt = clock();
  const admin = rt.admin();
  const writer = rt.writer();
  const ids = await rt.userIds();
  const results: Array<({ userId: string } & Partial<DailyResult>) & { error?: string }> = [];
  let next = 0;
  for (; next < ids.length; next++) {
    if (clock() - startedAt > START_NEW_USERS_UNTIL_MS) break;
    const userId = ids[next];
    try {
      const now = rt.now();
      const r = await runDailyJobs({ admin, userId, today: toISTDate(now), writer, now: () => now });
      results.push({ userId, ...r });
    } catch (e) {
      console.error("daily job failed for a user", e);
      results.push({ userId, error: "daily_failed" });
    }
  }
  const remaining = ids.length - next;
  // Queued SMS older than 14 days are dropped (every user, Gmail or not).
  try {
    await rt.purgeSms?.(rt.now());
  } catch (e) {
    console.error("purging old queued SMS failed", e);
  }
  // Queued SMS, within what is left of the function's time.
  try {
    const left = (maxDuration * 1000 - DRAIN_RESERVE_MS) - (clock() - startedAt);
    if (left > 0) await rt.drainSms(left);
  } catch (e) {
    console.error("daily sms drain failed", e);
  }
  return NextResponse.json({ results, remaining });
}

// Vercel Cron issues GET requests with the same Authorization header.
export const GET = POST;

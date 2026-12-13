/**
 * Local stand-in for the daily cron: subscriptions, suggestions and recaps for every user, with now = real now
 * and the configured AI provider for recap wording. LOCAL SUPABASE ONLY. Run with: npm run daily:now
 */
import { createClient } from "@supabase/supabase-js";
import { requireLocalSupabase } from "./lib/local";
import { buildRecapWriter } from "../src/lib/ai/build";
import { llmConfig } from "../src/lib/ai/config";
import { dailyUserIds } from "../src/lib/jobs/users";
import { purgeStalePending } from "../src/lib/ingest/pending";
import { runDailyJobs } from "../src/lib/jobs/daily";
import { toISTDate } from "../src/lib/money/dates";

const { url, serviceKey } = requireLocalSupabase();

async function main() {
  const cfg = llmConfig();
  console.log(`AI provider: ${cfg.provider}${cfg.provider === "anthropic" ? "" : ` (local model ${cfg.ollama.model} at ${cfg.ollama.baseUrl})`}`);
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const writer = buildRecapWriter(admin, cfg);
  const ids = await dailyUserIds(admin);
  if (ids.length === 0) console.log("No users with transactions yet.");
  for (const userId of ids) {
    const now = new Date();
    try {
      const r = await runDailyJobs({ admin, userId, today: toISTDate(now), writer, now: () => now });
      console.log(`${userId}:`, r);
    } catch (e) {
      console.error(`${userId}: daily job failed:`, e instanceof Error ? e.message : e);
    }
  }
  console.log(`Dropped ${await purgeStalePending(admin, new Date())} queued SMS older than 14 days.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

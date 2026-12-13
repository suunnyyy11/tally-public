/**
 * Local stand-in for the sync cron: for every user with a connected Gmail, drains queued SMS and syncs Gmail
 * with the configured AI provider (TALLY_LLM). Real Gmail, real provider. LOCAL SUPABASE ONLY.
 * Run with: npm run sync:now
 */
import { createClient } from "@supabase/supabase-js";
import { requireLocalSupabase } from "./lib/local";
import { buildExtractor } from "../src/lib/ai/build";
import { llmConfig } from "../src/lib/ai/config";
import { loadRefreshToken } from "../src/lib/data/gmail";
import { googleGmailSource } from "../src/lib/ingest/gmail";
import { drainAllPending } from "../src/lib/ingest/pending";
import { syncUser } from "../src/lib/ingest/sync";
import { todayIST } from "../src/lib/money/dates";

const { url, serviceKey } = requireLocalSupabase();

async function main() {
  const cfg = llmConfig();
  console.log(`AI provider: ${cfg.provider}${cfg.provider === "anthropic" ? "" : ` (local model ${cfg.ollama.model} at ${cfg.ollama.baseUrl})`}`);
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

  const drained = await drainAllPending(admin, { extractor: () => buildExtractor(admin, cfg), now: () => new Date() }, { budgetMs: 30 * 60_000 });
  console.log(`Queued SMS: ${drained.processed} processed for ${drained.users} user(s).`);

  const { data, error } = await admin.from("gmail_connections").select("user_id, email").eq("status", "connected");
  if (error) throw error;
  if (!data || data.length === 0) console.log("No connected Gmail accounts.");
  for (const row of data ?? []) {
    const userId = row.user_id as string;
    const token = await loadRefreshToken(admin, userId);
    if (!token) continue;
    const now = new Date();
    try {
      const r = await syncUser({
        admin, userId, gmail: googleGmailSource(token), extractor: buildExtractor(admin, cfg), today: todayIST(now), nowIso: now.toISOString(),
      });
      console.log(`${row.email ?? userId}:`, r);
    } catch (e) {
      console.error(`${row.email ?? userId}: sync failed:`, e instanceof Error ? e.message : e);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

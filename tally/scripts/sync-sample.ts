/**
 * Runs the Gmail sync for demo@tally.test against FIXTURE emails and a fixture extractor (no Google, no Anthropic).
 * Fixture dates are shifted so the newest lands 2 days ago, so the rows show up in the current month view.
 * LOCAL SUPABASE ONLY. Run `npm run seed:sample` first. Run with: npm run sync:sample
 */
import { createClient } from "@supabase/supabase-js";
import { todayIST } from "../src/lib/money/dates";
import { syncFixtures } from "./lib/demo-pipeline";

const EMAIL = "demo@tally.test";

process.loadEnvFile(".env.local");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
let host = "";
try {
  host = new URL(url).hostname;
} catch {
  /* handled below */
}
if (host !== "127.0.0.1" && host !== "localhost") {
  console.error(`Refusing to run: NEXT_PUBLIC_SUPABASE_URL host is "${host || url}". This script only runs against local Supabase (127.0.0.1 or localhost).`);
  process.exit(1);
}
if (!serviceKey) {
  console.error("Refusing to run: SUPABASE_SERVICE_ROLE_KEY is missing from .env.local.");
  process.exit(1);
}

async function main() {
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: list, error: listErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listErr) throw listErr;
  const user = list.users.find((u) => u.email === EMAIL);
  if (!user) {
    console.error(`${EMAIL} does not exist. Run "npm run seed:sample" first.`);
    process.exit(1);
  }
  const { count, result } = await syncFixtures(admin, user.id, EMAIL, todayIST());
  console.log(`Synced ${EMAIL} from ${count} fixture emails:`, result);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

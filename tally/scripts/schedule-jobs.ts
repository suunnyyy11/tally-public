/**
 * Stores CRON_SECRET in Supabase Vault and (re)creates the pg_cron jobs that call the app's cron routes.
 * Run with: npm run schedule:jobs            (local Supabase only)
 *           npm run schedule:jobs -- --prod  (the Supabase project named in .env.local / the shell)
 *           npm run schedule:jobs -- --prod --env .env.production.local  (read that file only, not .env.local)
 * Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET, APP_URL. Prints variable names only.
 */
import * as fs from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { readEnvFile } from "./lib/envfile";
import { localSupabaseError } from "./lib/local";
import { appUrlError, prodSupabaseError } from "./lib/schedule";

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

async function main() {
  const envIdx = process.argv.indexOf("--env");
  if (envIdx >= 0) {
    // An explicit file replaces .env.local entirely, so the wrong project can never be picked up by accident.
    const path = process.argv[envIdx + 1];
    if (!path || path.startsWith("--")) fail("--env needs a file path, e.g. --env .env.production.local");
    try {
      for (const [k, v] of Object.entries(readEnvFile(path, fs))) if (v !== undefined) process.env[k] = v;
    } catch (e) {
      fail(e instanceof Error ? e.message : "Could not read that env file.");
    }
  } else {
    try {
      process.loadEnvFile(".env.local");
    } catch {
      // optional: values may come from the shell
    }
  }
  const prod = process.argv.includes("--prod");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const cronSecret = process.env.CRON_SECRET ?? "";
  const appUrl = process.env.APP_URL ?? "";

  const hostErr = prod ? prodSupabaseError(url, serviceKey) : localSupabaseError(url, serviceKey);
  if (hostErr) fail(hostErr + (prod ? "" : " Pass --prod to schedule jobs on a hosted Supabase project."));
  const missing = ["CRON_SECRET", "APP_URL"].filter((n) => !process.env[n]);
  if (missing.length) fail(`Missing environment variables: ${missing.join(", ")}.`);
  const urlErr = appUrlError(appUrl, prod);
  if (urlErr) fail(urlErr);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const s = await admin.rpc("tally_set_cron_secret", { secret: cronSecret });
  if (s.error) fail(`Could not store CRON_SECRET in Vault: ${s.error.message}`);
  const j = await admin.rpc("tally_schedule_jobs", { app_url: appUrl });
  if (j.error) fail(`Could not schedule the jobs: ${j.error.message}`);
  console.log(`Stored the secret in Vault (name tally_cron_secret) and scheduled tally-sync and tally-daily on ${new URL(url).host}. done`);
}

main().catch((e) => fail(e instanceof Error ? e.message : "failed"));

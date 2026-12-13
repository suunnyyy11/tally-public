import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { env } from "./env";

// pg_cron's tables are not reachable through the API, so read them with psql inside the local database container.
function projectId(): string {
  try {
    return /"project_id"\s*:\s*"([^"]+)"/.exec(readFileSync("supabase/config.jsonc", "utf8"))?.[1] ?? "tally";
  } catch {
    return "tally";
  }
}
const DB_CONTAINER = process.env.DB_CONTAINER || `supabase_db_${projectId()}`;

function sql(query: string): string {
  return execFileSync("docker", ["exec", DB_CONTAINER, "psql", "-U", "postgres", "-At", "-F", "|", "-c", query], { encoding: "utf8" }).trim();
}

/** Detected once: is docker there and is the database container up? */
function dockerReason(): string | null {
  try {
    sql("select 1");
    return null;
  } catch {
    return `needs Docker + \`npx supabase start\` (no running container "${DB_CONTAINER}"; set DB_CONTAINER to override)`;
  }
}
const skipReason = dockerReason();
if (skipReason) console.warn(`schedule DB tests skipped: ${skipReason}`);

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const anon = createClient(env.url, env.anon, { auth: { persistSession: false } });
const secret = `test-secret-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const APP = "https://tally.example.com";
const JOB_NAMES = "('tally-sync','tally-daily')";

// The developer's own jobs and secret, put back afterwards.
let savedJobs = "[]";
let savedSecret: string | null = null;

beforeAll(() => {
  if (skipReason) return;
  savedJobs = sql("select coalesce(json_agg(json_build_object('n', jobname, 's', schedule, 'c', command)), '[]') from cron.job where jobname in ('tally-sync','tally-daily')");
  savedSecret = sql("select decrypted_secret from vault.decrypted_secrets where name = 'tally_cron_secret'") || null;
});

afterAll(async () => {
  if (skipReason) return;
  try {
    await admin.rpc("tally_unschedule_jobs");
    sql("delete from vault.secrets where name = 'tally_cron_secret'");
    if (savedSecret !== null) await admin.rpc("tally_set_cron_secret", { secret: savedSecret });
    const json = savedJobs.replace(/'/g, "''");
    sql(`select cron.schedule(j->>'n', j->>'s', j->>'c') from json_array_elements('${json}'::json) j`);
  } catch (e) {
    console.warn("schedule test cleanup failed:", e instanceof Error ? e.message : e);
  }
});

describe.skipIf(skipReason !== null)("schedule (local database)", () => {
beforeAll(async () => {
  await admin.rpc("tally_unschedule_jobs");
  const { error } = await admin.rpc("tally_set_cron_secret", { secret });
  expect(error).toBeNull();
});

describe("extensions", () => {
  it("has pg_cron, pg_net and supabase_vault installed", () => {
    const rows = sql("select extname from pg_extension where extname in ('pg_cron','pg_net','supabase_vault') order by 1");
    expect(rows.split("\n")).toEqual(["pg_cron", "pg_net", "supabase_vault"]);
  });
});

describe("tally_schedule_jobs", () => {
  it("is idempotent: twice leaves exactly the two jobs with the exact names and schedules", async () => {
    expect((await admin.rpc("tally_schedule_jobs", { app_url: APP })).error).toBeNull();
    expect((await admin.rpc("tally_schedule_jobs", { app_url: APP })).error).toBeNull();
    const rows = sql(`select jobname, schedule from cron.job where jobname like 'tally-%' order by jobname`).split("\n");
    expect(rows).toEqual(["tally-daily|40 15 * * *", "tally-sync|*/15 * * * *"]);
  });

  it("puts the URL paths and the vault lookup in the command, never the secret", () => {
    const sync = sql("select command from cron.job where jobname = 'tally-sync'");
    const daily = sql("select command from cron.job where jobname = 'tally-daily'");
    expect(sync).toContain(`${APP}/api/cron/sync`);
    expect(daily).toContain(`${APP}/api/cron/daily`);
    for (const c of [sync, daily]) {
      expect(c).toContain("vault.decrypted_secrets");
      expect(c).toContain("tally_cron_secret");
      expect(c).toContain("290000");
      expect(c).not.toContain(secret);
    }
  });

  it("resolves the secret from the vault at run time", () => {
    expect(sql("select decrypted_secret from vault.decrypted_secrets where name = 'tally_cron_secret'")).toBe(secret);
  });

  it("allows http only for localhost and 127.0.0.1", async () => {
    expect((await admin.rpc("tally_schedule_jobs", { app_url: "http://localhost:3000" })).error).toBeNull();
    expect((await admin.rpc("tally_schedule_jobs", { app_url: "http://127.0.0.1:3000" })).error).toBeNull();
    await admin.rpc("tally_schedule_jobs", { app_url: APP });
  });

  it.each([
    ["http non-local", "http://tally.example.com"],
    ["a path", "https://tally.example.com/app"],
    ["a trailing slash", "https://tally.example.com/"],
    ["empty", ""],
    ["a quote", "https://tally.example.com'; select 1; --"],
    ["a query", "https://tally.example.com?x=1"],
    ["empty labels", "https://.."],
    ["a lone dash", "https://-"],
    ["a label ending in a dash", "https://a-.example.com"],
    ["port 0", "https://tally.example.com:0"],
    ["port 65536", "https://tally.example.com:65536"],
    ["an empty port", "https://tally.example.com:"],
  ])("rejects %s", async (_label, url) => {
    const { error } = await admin.rpc("tally_schedule_jobs", { app_url: url });
    expect(error).not.toBeNull();
    // The previous good jobs are untouched.
    expect(sql("select command from cron.job where jobname = 'tally-sync'")).toContain(`${APP}/api/cron/sync`);
  });

  it("refuses anon and authenticated callers", async () => {
    expect((await anon.rpc("tally_schedule_jobs", { app_url: APP })).error).not.toBeNull();
    expect((await anon.rpc("tally_unschedule_jobs")).error).not.toBeNull();
    expect((await anon.rpc("tally_set_cron_secret", { secret: "x" })).error).not.toBeNull();
    const email = `sched-${Date.now()}@tally.test`;
    const u = await admin.auth.admin.createUser({ email, password: "pw-Sched-1!", email_confirm: true });
    expect(u.error).toBeNull();
    try {
      const authed = createClient(env.url, env.anon, { auth: { persistSession: false } });
      expect((await authed.auth.signInWithPassword({ email, password: "pw-Sched-1!" })).error).toBeNull();
      expect((await authed.rpc("tally_schedule_jobs", { app_url: APP })).error).not.toBeNull();
      expect((await authed.rpc("tally_unschedule_jobs")).error).not.toBeNull();
      expect((await authed.rpc("tally_set_cron_secret", { secret: "x" })).error).not.toBeNull();
    } finally {
      await admin.auth.admin.deleteUser(u.data.user!.id);
    }
  });
});

describe("tally_set_cron_secret", () => {
  it("upserts by name: one row, latest value", async () => {
    const next = `${secret}-2`;
    expect((await admin.rpc("tally_set_cron_secret", { secret: next })).error).toBeNull();
    expect(sql("select count(*) from vault.secrets where name = 'tally_cron_secret'")).toBe("1");
    expect(sql("select decrypted_secret from vault.decrypted_secrets where name = 'tally_cron_secret'")).toBe(next);
    await admin.rpc("tally_set_cron_secret", { secret });
  });

  it("rejects an empty secret", async () => {
    expect((await admin.rpc("tally_set_cron_secret", { secret: "" })).error).not.toBeNull();
  });
});

describe("tally_unschedule_jobs", () => {
  it("removes both jobs, and is safe to call again", async () => {
    expect(sql(`select count(*) from cron.job where jobname in ${JOB_NAMES}`)).toBe("2");
    expect((await admin.rpc("tally_unschedule_jobs")).error).toBeNull();
    expect(sql(`select count(*) from cron.job where jobname in ${JOB_NAMES}`)).toBe("0");
    expect((await admin.rpc("tally_unschedule_jobs")).error).toBeNull();
  });
});

});

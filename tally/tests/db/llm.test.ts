import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { env } from "./env";
import type { Extraction, Extractor } from "../../src/lib/ingest/extract";
import type { GmailSource } from "../../src/lib/ingest/gmail";
import type { RawEmail } from "../../src/lib/ingest/types";
import { syncUser } from "../../src/lib/ingest/sync";
import { ingestSms } from "../../src/lib/ingest/sms";
import { saveGmailConnection } from "../../src/lib/data/gmail";
import { activeSuggestions } from "../../src/lib/data/notifications";
import { runDailyJobs } from "../../src/lib/jobs/daily";
import { templateWriter, type RecapWriter } from "../../src/lib/recap/writer";
import {
  autoExtractor, claudeBreaker, dbPauseStore, notifyPause, type ClaudePause,
} from "../../src/lib/ai/fallback";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const created: string[] = [];
const KEY = `test_pause_llm_${run}`;
let n = 0;

beforeAll(() => {
  process.env.TALLY_TOKEN_KEY = process.env.TALLY_TOKEN_KEY || randomBytes(32).toString("base64");
});
afterEach(async () => {
  for (const id of created.splice(0)) await admin.auth.admin.deleteUser(id);
  await admin.from("app_state").delete().eq("key", KEY);
});

async function newUser(connect = false): Promise<string> {
  const u = await admin.auth.admin.createUser({ email: `llm-${run}-${n++}@tally.test`, password, email_confirm: true });
  if (u.error) throw u.error;
  created.push(u.data.user.id);
  if (connect) await saveGmailConnection(admin, u.data.user.id, "1//r", "u@gmail.com");
  return u.data.user.id;
}
async function signedIn(userId: string): Promise<SupabaseClient> {
  const { data } = await admin.auth.admin.getUserById(userId);
  const c = createClient(env.url, env.anon, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: data.user!.email!, password });
  if (error) throw error;
  return c;
}

const ex = (over: Partial<Extraction> = {}): Extraction => ({
  is_money_event: true, kind: "debit", amount_rupees: 486, date: "2026-10-12", merchant: "Swiggy", category: "Food delivery",
  payment_method: null, last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none",
  next_renewal: null, trial_ends: null, confidence: "high", ...over,
});
const email = (id: string, date: string, text: string): RawEmail => ({ gmailId: id, from: "HDFC <alerts@hdfcbank.net>", subject: "Alert", date, text, html: null });
const mailbox = (emails: RawEmail[]): GmailSource => ({
  async listIds() { return emails.map((e) => e.gmailId); },
  async get(id) { return emails.find((e) => e.gmailId === id)!; },
});
const CREDIT = new Anthropic.APIError(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, "400 credit balance is too low", undefined);

describe("app_state", () => {
  it("is service-role only: a signed-in user can neither read nor write it", async () => {
    const u = await newUser();
    await admin.from("app_state").upsert({ key: KEY, value: { reason: "credit", since: "x", until: "y" } });
    const c = await signedIn(u);
    const read = await c.from("app_state").select("*");
    expect(read.data ?? []).toEqual([]);
    const write = await c.from("app_state").insert({ key: "evil", value: {} });
    expect(write.error).not.toBeNull();
    const anon = createClient(env.url, env.anon, { auth: { persistSession: false } });
    expect((await anon.from("app_state").select("*")).data ?? []).toEqual([]);
  });

  it("stores, reads and clears the Claude pause; the breaker shares it across instances", async () => {
    const store = dbPauseStore(admin, KEY);
    expect(await store.get()).toBeNull();
    const t0 = new Date("2026-12-10T10:00:00.000Z");
    const a = claudeBreaker(store, { now: () => t0, log: () => {} });
    const p = await a.trip("credit");
    expect(p).toEqual({ reason: "credit", since: t0.toISOString(), until: "2026-12-10T16:00:00.000Z", at: t0.toISOString() });
    const b = claudeBreaker(dbPauseStore(admin, KEY), { now: () => new Date("2026-12-10T15:59:00.000Z"), log: () => {} });
    expect(await b.active()).toEqual(p);
    const c = claudeBreaker(dbPauseStore(admin, KEY), { now: () => new Date("2026-12-10T16:01:00.000Z"), log: () => {} });
    expect(await c.active()).toBeNull();
    await c.recovered();
    expect(await store.get()).toBeNull();
  });
});

describe("pause notice", () => {
  it("is created once per pause per user, exempt from the daily limit, and is not a suggestion", async () => {
    const u = await newUser();
    const p: ClaudePause = { reason: "credit", since: "2026-12-10T10:00:00.000Z", until: "2026-12-10T16:00:00.000Z" };
    // a suggestion already used today's slot: the AI notice still lands
    await admin.from("notifications").insert({ user_id: u, kind: "pace", title: "t", body: "b", dedupe_key: "pace:x", notify_day: "2026-12-10" });
    expect(await notifyPause(admin, p, "local", [u])).toBe(1);
    expect(await notifyPause(admin, p, "local", [u])).toBe(0);
    const { data } = await admin.from("notifications").select("*").eq("user_id", u).eq("kind", "ai");
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({
      title: "Using your local AI",
      body: "Claude credits ran out — using your local AI for now. Add credits and Tally switches back by itself.",
      notify_day: null, href: "/settings",
    });
    const sugg = await activeSuggestions(await signedIn(u), 10);
    expect(sugg.map((s) => s.kind)).toEqual(["pace"]);

    expect(await notifyPause(admin, { ...p, reason: "auth", since: "2026-12-11T10:00:00.000Z" }, "local", [u])).toBe(1);
    const { data: auth } = await admin.from("notifications").select("body").eq("user_id", u).eq("kind", "ai").order("created_at");
    expect(auth!.map((r) => r.body)).toContain("Your Claude key stopped working — using your local AI for now.");
    expect(await notifyPause(admin, { ...p, reason: "outage", since: "2026-12-12T10:00:00.000Z" }, "local", [u])).toBe(0);
  });
});

describe("model recorded", () => {
  it("processed_emails.model holds the model that read the email (fallback included)", async () => {
    const u = await newUser(true);
    const breaker = claudeBreaker(dbPauseStore(admin, KEY), { log: () => {} });
    let claudeDown = false;
    const claude: Extractor = { async extract() { if (claudeDown) throw CREDIT; return ex({ merchant: "Swiggy" }); }, lastModel: () => "claude-haiku-5-5" };
    const local: Extractor = { async extract() { return ex({ merchant: "Zomato", amount_rupees: 300 }); }, lastModel: () => "qwen3-coder:30b" };
    const extractor = autoExtractor({ claude, local, breaker });
    await syncUser({ admin, userId: u, gmail: mailbox([email("m1", "2026-10-12", "Rs 486")]), extractor, today: "2026-10-13", nowIso: "2026-10-13T08:00:00.000Z" });
    claudeDown = true;
    await syncUser({ admin, userId: u, gmail: mailbox([email("m2", "2026-10-13", "Rs 300")]), extractor, today: "2026-10-14", nowIso: "2026-10-14T08:00:00.000Z" });
    const { data } = await admin.from("processed_emails").select("gmail_id, model").eq("user_id", u).order("gmail_id");
    expect(data).toEqual([{ gmail_id: "m1", model: "claude-haiku-5-5" }, { gmail_id: "m2", model: "qwen3-coder:30b" }]);
  });

  it("an SMS records its model; a failed (null) extraction records who answered", async () => {
    const u = await newUser();
    const extractor: Extractor = { async extract() { return null; }, lastModel: () => "qwen3-coder:30b" };
    await ingestSms({ admin, extractor, now: () => new Date("2026-10-12T16:00:00.000Z"), sleep: async () => {} }, u,
      "Rs 120.00 debited from A/c XX1234 to CHAIPOINT on 12-10-26. UPI Ref No 634500000001.", "2026-10-12T15:00:00Z");
    const { data } = await admin.from("processed_emails").select("status, model").eq("user_id", u);
    expect(data).toEqual([{ status: "failed", model: "qwen3-coder:30b" }]);
  });

  it("recaps.model holds the writer's model, null for the template", async () => {
    const u = await newUser();
    const { data: cats } = await admin.from("categories").select("id, name").eq("user_id", u);
    const food = cats!.find((c) => c.name === "Food delivery")!.id;
    await admin.from("transactions").insert({ user_id: u, occurred_on: "2026-11-03", amount_paise: 50000, counted_paise: 50000, kind: "spend", merchant: "Swiggy", category_id: food, source: "email" });
    let i = 0;
    const writer: RecapWriter = {
      async write(d, today) { i++; return i % 2 === 1 ? "Wording." : templateWriter.write(d, today); },
      lastModel: () => (i % 2 === 1 ? "qwen3-coder:30b" : null),
    };
    const now = new Date("2026-12-01T14:00:00.000Z");
    await runDailyJobs({ admin, userId: u, today: "2026-12-01", writer, now: () => now });
    const { data } = await admin.from("recaps").select("wording, model").eq("user_id", u).order("period").order("period_start");
    expect(data!.length).toBeGreaterThan(1);
    for (const r of data!) expect(r.model).toBe(r.wording === "Wording." ? "qwen3-coder:30b" : null);
    expect(data!.some((r) => r.model === null)).toBe(true);
  });
});

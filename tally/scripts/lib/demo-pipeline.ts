/**
 * Shared by seed-sample.ts and sync-sample.ts. Runs the REAL ingest code (syncUser, ingestSms,
 * runDailyJobs) against fixture emails and fixture extractors: no Google, no Anthropic.
 * LOCAL SUPABASE ONLY: the callers check the host before using anything here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { encryptToken } from "../../src/lib/crypto/token";
import { fixtureExtractor, type Extractor } from "../../src/lib/ingest/extract";
import type { GmailSource } from "../../src/lib/ingest/gmail";
import { syncUser, type SyncResult } from "../../src/lib/ingest/sync";
import { ingestSms } from "../../src/lib/ingest/sms";
import type { Extraction, RawEmail } from "../../src/lib/ingest/types";
import { runDailyJobs } from "../../src/lib/jobs/daily";
import { addDays } from "../../src/lib/money/dates";
import { templateWriter } from "../../src/lib/recap/writer";
import { loadFixtures, type Fixture } from "../../tests/fixtures/emails";

const DAY_MS = 86_400_000;

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** A fake connection row (the token is never used: the Gmail source is a fixture). */
export async function ensureFakeConnection(admin: SupabaseClient, userId: string, email: string): Promise<void> {
  const key = process.env.TALLY_TOKEN_KEY || Buffer.alloc(32, 7).toString("base64");
  const { error } = await admin.from("gmail_connections").upsert(
    {
      user_id: userId,
      refresh_token_enc: encryptToken("fake-demo-refresh-token", key),
      status: "connected",
      email,
      connected_at: new Date().toISOString(),
      last_synced_at: null,
    },
    { onConflict: "user_id" },
  );
  if (error) throw error;
}

export type SyncFixtureOpts = {
  /** Fixture gmail ids (e.g. "fx-0014") to leave out. */
  exclude?: string[];
  /** Extra emails already dated for the demo (not shifted). */
  extras?: Fixture[];
};

/** Syncs the fixture emails with dates shifted so the newest lands 2 days before `today`. */
export async function syncFixtures(
  admin: SupabaseClient, userId: string, email: string, today: string, opts: SyncFixtureOpts = {},
): Promise<{ count: number; result: SyncResult }> {
  await ensureFakeConnection(admin, userId, email);
  const fixtures = loadFixtures().filter((f) => !(opts.exclude ?? []).includes(f.raw.gmailId));
  const newest = fixtures.reduce((m, f) => (f.raw.date > m ? f.raw.date : m), fixtures[0].raw.date);
  const shift = daysBetween(newest, addDays(today, -2));
  const mv = (d: string | null) => (d ? addDays(d, shift) : d);

  const raws = new Map<string, RawEmail>();
  const extractions: Record<string, Extraction> = {};
  for (const f of fixtures) {
    raws.set(f.raw.gmailId, { ...f.raw, date: addDays(f.raw.date, shift) });
    extractions[f.raw.gmailId] = {
      ...f.expected,
      date: mv(f.expected.date),
      next_renewal: mv(f.expected.next_renewal),
      trial_ends: mv(f.expected.trial_ends),
    } as Extraction;
  }
  for (const f of opts.extras ?? []) {
    raws.set(f.raw.gmailId, f.raw);
    extractions[f.raw.gmailId] = f.expected;
  }
  const gmail: GmailSource = {
    // Newest first, like Gmail.
    listIds: async () => [...raws.values()].sort((a, b) => b.date.localeCompare(a.date)).map((r) => r.gmailId),
    get: async (id) => {
      const r = raws.get(id);
      if (!r) throw new Error(`No fixture ${id}`);
      return r;
    },
  };
  const result = await syncUser({
    admin, userId, gmail, extractor: fixtureExtractor(extractions), today, nowIso: new Date().toISOString(),
  });
  return { count: raws.size, result };
}

const blank = {
  payment_method: null, last4: null, order_ref: null, to_person: false, recurring: false, cycle: "none" as const,
  next_renewal: null, trial_ends: null,
};

/** A subscription renewal email dated on a charge that already exists, so the email links to that transaction. */
export function renewalEmail(id: string, merchant: string, brand: string, rupees: number, date: string): Fixture {
  return {
    raw: {
      gmailId: id, from: `${brand} <info@${merchant.toLowerCase()}.com>`, subject: `Your ${merchant} membership has been renewed`, date,
      text: `Hi,\n\nWe have charged Rs. ${rupees}.00 to your HDFC Bank Credit Card ending 4821 for your ${merchant} plan.\n\nUnsubscribe | Privacy policy`,
      html: null,
    },
    expected: {
      ...blank, is_money_event: true, kind: "subscription_renewal", amount_rupees: rupees, date, merchant, category: "Subscriptions",
      payment_method: "credit card", last4: "4821", recurring: true, cycle: "monthly", next_renewal: addDays(date, 30), confidence: "high",
    },
  };
}

/** A "trial ends soon" email: a hint, so the daily job creates a subscription with a trial. */
export function trialEmail(id: string, merchant: string, rupees: number, sentOn: string, endsOn: string): Fixture {
  return {
    raw: {
      gmailId: id, from: `${merchant} <no-reply@${merchant.toLowerCase()}.com>`, subject: `Your ${merchant} trial ends soon`, date: sentOn,
      text: `Hi,\n\nYour free trial of ${merchant} ends on ${endsOn}. After that you will be charged Rs. ${rupees} per month unless you cancel before then.\n\nUnsubscribe | Privacy policy`,
      html: null,
    },
    expected: {
      ...blank, is_money_event: false, kind: "renewal_reminder", amount_rupees: rupees, date: sentOn, merchant, category: "Subscriptions",
      recurring: true, cycle: "monthly", next_renewal: endsOn, trial_ends: endsOn, confidence: "high",
    },
  };
}

/** Logs one forwarded UPI SMS through the real SMS path, with a fixture extractor. */
export async function logDemoSms(admin: SupabaseClient, userId: string, today: string): Promise<string> {
  const date = addDays(today, -1);
  const text = "Paid ₹263 to Blue Tokai using PhonePe UPI. UPI Ref No. 634577889901. Debited from XX1234.";
  const extractor: Extractor = {
    extract: async () => ({
      ...blank, is_money_event: true, kind: "debit", amount_rupees: 263, date, merchant: "Blue Tokai", category: "Going out",
      payment_method: "upi", confidence: "high",
    }),
  };
  const r = await ingestSms(
    { admin, extractor, now: () => new Date() }, userId, text, new Date(`${date}T18:00:00+05:30`).toISOString(),
  );
  return r.kind;
}

const istAt = (date: string, hour: number) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00+05:30`);
const isSunday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0;

/**
 * Days to run the daily job on, oldest first: the last 5 Sundays (at 21:00 IST, when the week's recap is
 * written), each month start since `from`, then today. Each carries a fixed `now`; today uses the real clock.
 */
export function dailyRunPlan(from: string, today: string, realNow: Date): { today: string; now: Date }[] {
  const days = new Map<string, Date>();
  let sundays = 0;
  for (let d = addDays(today, -1); d > from && sundays < 5; d = addDays(d, -1)) {
    if (isSunday(d)) {
      days.set(d, istAt(d, 21));
      sundays++;
    }
  }
  for (let d = addDays(from, 1); d < today; d = addDays(d, 1)) {
    if (d.endsWith("-01") && !days.has(d)) days.set(d, istAt(d, 12));
  }
  const plan = [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, now]) => ({ today: day, now }));
  plan.push({ today, now: realNow });
  return plan;
}

/** Runs the real daily job (template wording, no AI) for each day of the plan. */
export async function runDemoDailyJobs(admin: SupabaseClient, userId: string, from: string, today: string) {
  const out: { day: string; subs: number; notified: number; recaps: number }[] = [];
  for (const p of dailyRunPlan(from, today, new Date())) {
    const r = await runDailyJobs({ admin, userId, today: p.today, writer: templateWriter, now: () => p.now });
    out.push({ day: p.today, ...r });
  }
  return out;
}

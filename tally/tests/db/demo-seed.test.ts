import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { env } from "./env";
import { addDays, todayIST } from "../../src/lib/money/dates";
import { isPriceRise } from "../../src/lib/suggest/rules";

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });

async function demoUserId(): Promise<string> {
  for (let p = 1; ; p++) {
    const { data, error } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
    if (error) throw error;
    const hit = data.users.find((u) => u.email === "demo@tally.test");
    if (hit) return hit.id;
    if (data.users.length < 200) throw new Error("demo user missing");
  }
}

async function count(table: string, userId: string, filter?: (q: any) => any): Promise<number> { // eslint-disable-line @typescript-eslint/no-explicit-any
  let q = admin.from(table).select("*", { count: "exact", head: true }).eq("user_id", userId);
  if (filter) q = filter(q);
  const { count: n, error } = await q;
  if (error) throw new Error(`${table}: ${error.message}`);
  return n ?? 0;
}

const TABLES = ["transactions", "processed_emails", "subscriptions", "notifications", "recaps", "budgets"];
const seed = () => execSync("npm run seed:sample", { stdio: "pipe", timeout: 240_000 });

describe("npm run seed:sample", () => {
  it("fills every Stage 2-3 surface and is idempotent", async () => {
    seed();
    const u = await demoUserId();
    const today = todayIST();

    // Emails linked to transactions, and an SMS-sourced row.
    expect(await count("processed_emails", u, (q) => q.eq("status", "transaction"))).toBeGreaterThan(3);
    const { data: links } = await admin.from("transaction_emails").select("transaction_id").eq("user_id", u).limit(1);
    expect((links ?? []).length).toBe(1);
    expect(await count("processed_emails", u, (q) => q.eq("sender", "SMS"))).toBeGreaterThanOrEqual(1);
    expect(await count("transactions", u, (q) => q.not("upi_ref", "is", null))).toBeGreaterThanOrEqual(1);

    // Refunded purchase, needs_check row.
    expect(await count("transactions", u, (q) => q.eq("status", "refunded"))).toBe(1);
    expect(await count("transactions", u, (q) => q.eq("needs_check", true))).toBeGreaterThanOrEqual(1);

    // Subscriptions: detected, confirmed with a fresh qualifying price rise, trial renewing within 7 days.
    const { data: subs } = await admin.from("subscriptions").select("*").eq("user_id", u);
    expect(subs!.some((s) => s.status === "detected")).toBe(true);
    const rise = subs!.find(
      (s) => s.status === "confirmed" && s.previous_amount_paise !== null
        && isPriceRise(Number(s.amount_paise), Number(s.previous_amount_paise))
        && s.last_charged_on >= addDays(today, -35),
    );
    expect(rise).toBeTruthy();
    expect(
      subs!.some((s) => s.trial_ends_on !== null && s.trial_ends_on >= today && s.trial_ends_on <= addDays(today, 7)),
    ).toBe(true);

    // Notifications: unread and read, an exempt and a suggestion one.
    expect(await count("notifications", u, (q) => q.is("read_at", null))).toBeGreaterThanOrEqual(1);
    expect(await count("notifications", u, (q) => q.not("read_at", "is", null))).toBeGreaterThanOrEqual(1);
    expect(await count("notifications", u, (q) => q.is("notify_day", null))).toBeGreaterThanOrEqual(1);
    expect(await count("notifications", u, (q) => q.not("notify_day", "is", null))).toBeGreaterThanOrEqual(1);

    // Recaps: a weekly and a monthly one.
    expect(await count("recaps", u, (q) => q.eq("period", "week"))).toBeGreaterThanOrEqual(1);
    expect(await count("recaps", u, (q) => q.eq("period", "month"))).toBeGreaterThanOrEqual(1);

    // Idempotent: a second run leaves the same row counts.
    const before: Record<string, number> = {};
    for (const t of TABLES) before[t] = await count(t, u);
    seed();
    const u2 = await demoUserId();
    for (const t of TABLES) expect(await count(t, u2), t).toBe(before[t]);
  }, 600_000);
});

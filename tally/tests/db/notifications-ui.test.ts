import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { dismissNotification, dismissByDedupeKey, dismissedDedupeKeys, markAllRead, markRead, unreadSummary } from "../../src/lib/data/notifications";

let current: SupabaseClient;
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => current }));

const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
const run = Date.now();
const password = `pw-${run}-Test!`;
const emails = { a: `nui-a-${run}@tally.test`, b: `nui-b-${run}@tally.test` };
let idA = "";
let idB = "";
let clientA: SupabaseClient;
let clientB: SupabaseClient;
const anon = () => createClient(env.url, env.anon, { auth: { persistSession: false } });

async function signIn(email: string) {
  const c = anon();
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

beforeAll(async () => {
  const a = await admin.auth.admin.createUser({ email: emails.a, password, email_confirm: true });
  const b = await admin.auth.admin.createUser({ email: emails.b, password, email_confirm: true });
  if (a.error || b.error) throw a.error ?? b.error;
  idA = a.data.user.id;
  idB = b.data.user.id;
  clientA = await signIn(emails.a);
  clientB = await signIn(emails.b);
});

afterAll(async () => {
  await admin.auth.admin.deleteUser(idA);
  await admin.auth.admin.deleteUser(idB);
});

async function seed(userId: string, key: string, title: string, createdAt: string) {
  const { data, error } = await admin.from("notifications")
    .insert({ user_id: userId, kind: "overlap", title, body: "b", href: "/subscriptions", dedupe_key: key, created_at: createdAt })
    .select("id").single();
  if (error) throw error;
  return data.id as string;
}

describe("GET /api/notifications/unread", () => {
  it("returns 401 when signed out", async () => {
    current = anon();
    const { GET } = await import("../../src/app/api/notifications/unread/route");
    const res = await GET(new Request("http://x/api/notifications/unread"));
    expect(res.status).toBe(401);
  });

  it("returns { count: 0, newest: null } for a new user", async () => {
    current = clientA;
    const { GET } = await import("../../src/app/api/notifications/unread/route");
    const res = await GET(new Request("http://x/api/notifications/unread"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 0, newest: null });
  });

  it("counts unread, names the newest unread, and drops after mark read", async () => {
    const older = await seed(idA, "k-old", "Older", "2026-12-01T00:00:00Z");
    const newer = await seed(idA, "k-new", "Newer", "2026-12-02T00:00:00Z");
    const s1 = await unreadSummary(clientA);
    expect(s1).toMatchObject({ count: 2, newest: { id: newer, title: "Newer" } });
    expect(Date.parse(s1.newest!.createdAt)).toBe(Date.parse("2026-12-02T00:00:00Z"));
    await markRead(clientA, newer);
    expect(await unreadSummary(clientA)).toMatchObject({ count: 1, newest: { id: older, title: "Older" } });
  });

  it("with `since` counts only unread items created after it", async () => {
    expect((await unreadSummary(clientA, { since: "2026-12-01T12:00:00Z" })).newCount).toBe(0); // 'Newer' is read now
    await seed(idA, "k-newest", "Newest", "2026-12-05T00:00:00Z");
    const s = await unreadSummary(clientA, { since: "2026-12-01T12:00:00Z" });
    expect(s.newCount).toBe(1);
    expect(s.newest?.title).toBe("Newest");
    expect((await unreadSummary(clientA, { since: s.newest!.createdAt })).newCount).toBe(0);
  });

  it("the route accepts ?since= and rejects a bad one", async () => {
    current = clientA;
    const { GET } = await import("../../src/app/api/notifications/unread/route");
    const ok = await GET(new Request("http://x/api/notifications/unread?since=2026-12-01T12:00:00Z"));
    expect((await ok.json()).newCount).toBe(1);
    for (const v of ["nonsense", "1", "", "2026-12-01"]) {
      const bad = await GET(new Request(`http://x/api/notifications/unread?since=${v}`));
      expect(bad.status, `since=${v}`).toBe(400);
    }
    const future = await GET(new Request(`http://x/api/notifications/unread?since=${encodeURIComponent("2099-01-01T00:00:00Z")}`));
    expect((await future.json()).newCount).toBe(0);
    const micro = await GET(new Request(`http://x/api/notifications/unread?since=${encodeURIComponent("2026-12-01T12:00:00.123456+00:00")}`));
    expect(micro.status).toBe(200);
    expect((await micro.json()).newCount).toBe(1);
  });
});

describe("another user's notifications", () => {
  it("markRead and markAllRead never touch them", async () => {
    const id = await seed(idA, "k-cross", "Cross", "2026-12-06T00:00:00Z");
    await markRead(clientB, id);
    await markAllRead(clientB);
    const { data } = await admin.from("notifications").select("read_at").eq("id", id).single();
    expect(data!.read_at).toBeNull();
    await markAllRead(clientA);
    const { data: after } = await admin.from("notifications").select("read_at").eq("id", id).single();
    expect(after!.read_at).not.toBeNull();
  });
});

describe("dismissing", () => {
  it("another user's notification is a no-op", async () => {
    const id = await seed(idA, "k-other", "Mine", "2026-12-03T00:00:00Z");
    await dismissNotification(clientB, id);
    expect(await dismissByDedupeKey(clientB, "k-other")).toBe(false);
    const { data } = await admin.from("notifications").select("dismissed_at, read_at").eq("id", id).single();
    expect(data).toEqual({ dismissed_at: null, read_at: null });
  });

  it("dismisses by dedupe key for the owner and reports the dismissed keys", async () => {
    expect(await dismissByDedupeKey(clientA, "k-other")).toBe(true);
    expect(await dismissByDedupeKey(clientA, "no-such-key")).toBe(false);
    expect([...(await dismissedDedupeKeys(clientA))]).toContain("k-other");
    await dismissByDedupeKey(clientA, "k-new");
    expect([...(await dismissedDedupeKeys(clientA))][0]).toBe("k-new"); // most recently dismissed first
  });
});

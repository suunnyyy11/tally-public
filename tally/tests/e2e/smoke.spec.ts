import { test, expect } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "../db/env";
import { lastCompleteMonths, monthKey, todayIST } from "../../src/lib/money/dates";
import { execSync } from "node:child_process";
import { signInAs, signInFresh } from "./helpers/auth";

test('signed-out visitor is sent to /login and sees "Sign in to Tally"', async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Tally" })).toBeVisible();
});

test("new user sees Set a budget, no NaN/Infinity and no usual marker", async ({ page }) => {
  await signInFresh(page);
  await expect(page.getByText("Safe to spend today")).toBeVisible();
  await expect(page.getByText("Set a budget")).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
  await expect(page.locator(".meter u")).toHaveCount(0);
  await expect(page.locator(".fig")).not.toContainText("Usual");
  await expect(page.getByText("learns your usual pace")).toBeVisible();
});

test("a quick add shows under Today in Recent", async ({ page }) => {
  await signInFresh(page);
  await page.getByRole("button", { name: "Quick add a spend" }).click();
  await page.getByLabel("Amount").fill("348");
  await page.getByRole("button", { name: "Food delivery" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const recent = page.locator("#recent");
  await expect(recent.getByText("Today")).toBeVisible();
  await expect(recent.getByText("₹348")).toBeVisible();
});

test("changing a transaction's category from its detail sheet shows the learning toast", async ({ page }) => {
  await signInFresh(page);
  await page.getByRole("button", { name: "Quick add a spend" }).click();
  await page.getByLabel("Amount").fill("120");
  await page.getByLabel("Note").fill("Swiggy*BLR");
  await page.getByRole("button", { name: "Food delivery" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.locator("#recent").getByText("Swiggy*BLR").click();
  await expect(page).toHaveURL(/\?tx=/);
  await page.getByRole("dialog", { name: "Transaction details" }).getByLabel("Category").selectOption({ label: "Groceries" });
  await expect(page.getByText("Moved to Groceries. Future Swiggy*BLR spends will go there too.")).toBeVisible();
  await expect(page).not.toHaveURL(/\?tx=/);
});

test("new user sees the first-month headline on Insights, no NaN/Infinity", async ({ page }) => {
  await signInFresh(page);
  await page.goto("/insights");
  await expect(page.getByRole("heading", { name: "Your first month with Tally" })).toBeVisible();
  await expect(page.getByText("No spending logged last month")).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
});

test("setting a budget on Budgets turns Home's Set a budget into a safe-to-spend figure", async ({ page }) => {
  await signInFresh(page);
  await page.getByRole("button", { name: "Quick add a spend" }).click();
  await page.getByLabel("Amount").fill("500");
  await page.getByRole("button", { name: "Food delivery" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator("#recent").getByText("₹500")).toBeVisible();

  await page.getByRole("link", { name: "Budgets" }).click();
  await expect(page).toHaveURL(/\/budgets$/);
  await expect(page.getByRole("heading", { name: "No budgets yet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage categories" })).toHaveAttribute("href", "/categories");
  const food = page.getByLabel("Food delivery monthly budget");
  await food.fill("abc");
  await food.press("Enter");
  await expect(page.locator("main").getByRole("alert")).toContainText("valid amount");
  await food.fill("30,000");
  await food.press("Enter");
  await expect(page.getByText("Saved Food delivery budget")).toBeVisible();
  await expect(page.getByRole("heading", { name: "₹30,000 a month" })).toBeVisible();
  await expect(page.getByText("1 category budgeted")).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);

  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByText("Set a budget")).toHaveCount(0);
  await expect(page.locator(".big")).toContainText("₹");
});

test("Use suggested budgets fills the inputs from last month's history", async ({ page }) => {
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const email = await signInFresh(page);
  let userId = "";
  for (let p = 1; !userId && p < 20; p++) {
    const { data } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
    if (!data?.users.length) break;
    userId = data.users.find((u) => u.email === email)?.id ?? "";
  }
  expect(userId).not.toBe("");
  try {
    const { data: cats } = await admin.from("categories").select("id, name").eq("user_id", userId);
    const food = cats!.find((c) => c.name === "Food delivery")!.id;
    const last = lastCompleteMonths(todayIST(), 1)[0];
    // First transaction on the 1st, so last month counts as a full month of history (not a partial first month).
    const row = (day: string, paise: number) => ({
      user_id: userId,
      occurred_on: `${monthKey(last)}-${day}`,
      amount_paise: paise,
      counted_paise: paise,
      kind: "spend",
      merchant: "Swiggy",
      merchant_key: "swiggy",
      category_id: food,
      source: "email",
    });
    const { error } = await admin.from("transactions").insert([row("01", 1000), row("05", 380000)]);
    expect(error).toBeNull();

    await page.goto("/budgets");
    await page.getByRole("button", { name: "Use suggested budgets" }).click();
    await expect(page.getByLabel("Food delivery monthly budget")).toHaveValue("4000");
    await expect(page.getByRole("button", { name: "Use suggested budgets" })).toHaveCount(0);
    // clearing the box now really removes the budget
    const input = page.getByLabel("Food delivery monthly budget");
    await input.fill("");
    await input.press("Enter");
    await expect(page.getByRole("heading", { name: "No budgets yet" })).toBeVisible();
  } finally {
    const r = await admin.auth.admin.deleteUser(userId);
    expect(r.error).toBeNull();
  }
});

test.describe("sample data (demo user)", () => {
  test.beforeAll(() => {
    execSync("npm run seed:sample", { stdio: "pipe", timeout: 120_000 });
  });

  for (const width of [375, 1280]) {
    test(`Home, Insights and Budgets show numbers and no NaN at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
      await signInAs(page, "demo@tally.test");
      const noBad = async () => {
        const text = await page.locator("main").innerText();
        expect(text).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
      };

      await expect(page.getByText("Safe to spend today")).toBeVisible();
      await expect(page.locator(".big")).toContainText(/₹\d/);
      await expect(page.getByText("Set a budget")).toHaveCount(0);
      await noBad();
      if (width === 375) {
        await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Quick add a spend" })).toBeVisible();
      }

      await page.goto("/insights");
      await expect(page.locator("main h1")).toContainText(/\d/);
      await expect(page.locator("main")).toContainText(/₹\d/);
      await noBad();

      await page.goto("/budgets");
      await expect(page.getByRole("heading", { name: /₹[\d,]+ a month/ })).toBeVisible();
      await expect(page.locator("main")).toContainText(/₹\d/);
      await noBad();
    });
  }

  test("demo user: five tabs, subscriptions, bell and inbox, history recaps and search", async ({ page }) => {
    await signInAs(page, "demo@tally.test");
    const noBad = async () => expect(await page.locator("main").innerText()).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
    const nav = page.getByRole("navigation", { name: "Sections" });
    await expect(nav.getByRole("link")).toHaveText(["Home", "Insights", "Report", "Subscriptions", "Budgets", "History"]);

    await nav.getByRole("link", { name: "Subscriptions" }).click();
    await expect(page.getByRole("heading", { name: /^₹[\d,]+ a year on subscriptions$/ })).toBeVisible();
    await expect(page.locator(".stile .nm", { hasText: /^Netflix$/ })).toBeVisible();
    await expect(page.locator(".stile .nm", { hasText: /^Spotify$/ })).toBeVisible();
    await noBad();

    const bell = page.getByRole("link", { name: /^Notifications, [1-9]\d* unread$/ });
    await expect(bell).toBeVisible();
    await bell.click();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.getByText("Spotify is now ₹169 · was ₹139")).toBeVisible();
    await expect(page.getByText("Your weekly recap is ready").first()).toBeVisible();
    await noBad();

    await nav.getByRole("link", { name: "History" }).click();
    const cards = page.locator(".recapcard");
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThanOrEqual(2);
    await expect(cards.filter({ hasText: /Week of/ }).first()).toBeVisible();
    await cards.filter({ hasText: /Week of/ }).first().getByRole("link").click();
    await expect(page.getByRole("heading", { name: "Transactions in this period" })).toBeVisible();
    await expect(page.locator("a.row").first()).toBeVisible();
    await noBad();

    await page.goto("/history");
    await page.getByLabel("Search").fill("swiggy");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/history\?q=swiggy/);
    await expect(page.getByRole("heading", { name: /^\d+ matches?$/ })).toBeVisible();
    await expect(page.locator("a.row").first()).toBeVisible();
    await noBad();
  });

  test("demo user: a transaction built from an email says so but never shows the email itself", async ({ page }) => {
    const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
    const userId = await userIdOf(admin, "demo@tally.test");
    const { data: link, error } = await admin.from("transaction_emails").select("transaction_id, email_id").eq("user_id", userId).limit(200);
    expect(error).toBeNull();
    const ids = (link ?? []).map((l) => l.email_id as string);
    const { data: mails } = await admin.from("processed_emails").select("id, subject").in("id", ids).neq("sender", "SMS").limit(1);
    expect(mails?.length).toBe(1);
    const txId = link!.find((l) => l.email_id === mails![0].id)!.transaction_id as string;
    await signInAs(page, "demo@tally.test");
    await page.goto(`/?tx=${txId}`);
    const sheet = page.getByRole("dialog", { name: "Transaction details" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText("read from email");
    // No sender, subject or text of the email.
    await expect(sheet.getByText("from email", { exact: true })).toHaveCount(0);
    await expect(sheet.locator("blockquote.quote")).toHaveCount(0);
    if (mails![0].subject) await expect(sheet.getByText(mails![0].subject, { exact: true })).toHaveCount(0);
  });

  test("demo user: the SMS-sourced row says it came from SMS", async ({ page }) => {
    const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
    const userId = await userIdOf(admin, "demo@tally.test");
    // Bank emails can carry a UPI ref too, so find the row through its SMS source, not through upi_ref.
    const { data: sms } = await admin.from("processed_emails").select("id").eq("user_id", userId).eq("sender", "SMS").limit(1).single();
    const { data: link } = await admin.from("transaction_emails").select("transaction_id").eq("email_id", sms!.id).limit(1).single();
    await signInAs(page, "demo@tally.test");
    await page.goto(`/?tx=${link!.transaction_id}`);
    await expect(page.getByRole("dialog", { name: "Transaction details" })).toContainText("read from SMS");
  });
});

test("demo user: the spending donut filters by month and category", async ({ page }) => {
  await signInAs(page, "demo@tally.test");
  await page.goto("/insights");
  const donut = page.locator(".donut");
  const list = donut.locator(".donut-list");
  const total = donut.locator(".donut-num");
  await expect(list).toContainText("Shopping");
  const before = await total.textContent();
  await donut.getByRole("group", { name: "Categories" }).getByRole("button", { name: "Shopping" }).click();
  await expect(list).not.toContainText("Shopping");
  await expect(total).not.toHaveText(before!);
  const lastMonth = donut.getByRole("group", { name: "Month" }).getByRole("button").nth(1);
  await lastMonth.click();
  await expect(lastMonth).toHaveAttribute("aria-pressed", "true");
  expect(await donut.innerText()).not.toMatch(/NaN|Infinity/);
});

test("demo user: editing a transaction opened from Insights returns to Insights, not Home", async ({ page }) => {
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, "demo@tally.test");
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10);
  const { data: tx } = await admin
    .from("transactions")
    .select("id, occurred_on, category_id")
    .eq("user_id", userId)
    .eq("kind", "spend")
    .gte("occurred_on", since)
    .order("occurred_on", { ascending: false })
    .limit(1)
    .single();
  const { data: other } = await admin
    .from("categories")
    .select("id, name")
    .eq("user_id", userId)
    .eq("kind", "spend")
    .neq("id", tx!.category_id)
    .limit(1)
    .single();
  try {
    await signInAs(page, "demo@tally.test");
    await page.goto(`/insights?day=${tx!.occurred_on}`);
    await page.locator(`#dayList a[href*="tx=${tx!.id}"]`).click();
    await page.getByRole("combobox", { name: "Category" }).selectOption(other!.id);
    await expect(page).toHaveURL(/\/insights\?day=/);
  } finally {
    await admin.from("transactions").update({ category_id: tx!.category_id }).eq("id", tx!.id);
  }
});

test("new user: Settings says Gmail is not connected", async ({ page }) => {
  await signInFresh(page);
  await page.goto("/settings");
  await expect(page.getByText(/^Not connected\. Tally reads money-related emails/)).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
});

test("API routes without credentials answer 401 JSON, not an HTML redirect", async ({ request }) => {
  const check = async (method: "post" | "get", url: string) => {
    const res = await request[method](url, { maxRedirects: 0 });
    expect(res.status(), `${method} ${url}`).toBe(401);
    expect(res.headers()["content-type"], `${method} ${url}`).toContain("application/json");
    expect(await res.json()).toEqual({ error: "unauthorized" });
  };
  await check("post", "/api/sync");
  await check("post", "/api/cron/sync");
  await check("get", "/api/cron/sync");
  await check("post", "/api/cron/daily");
  await check("get", "/api/cron/daily");
  await check("post", "/api/ingest/sms");
  const wrong = await request.post("/api/cron/daily", { headers: { authorization: "Bearer not-the-secret" }, maxRedirects: 0 });
  expect(wrong.status()).toBe(401);
  const smsWrong = await request.post("/api/ingest/sms", { headers: { authorization: "Bearer not-a-token" }, data: { text: "x" }, maxRedirects: 0 });
  expect(smsWrong.status()).toBe(401);
});

test("new user: five tabs, Subscriptions and History show empty states without NaN", async ({ page }) => {
  await signInFresh(page);
  const nav = page.getByRole("navigation", { name: "Sections" });
  await expect(nav.getByRole("link")).toHaveText(["Home", "Insights", "Report", "Subscriptions", "Budgets", "History"]);
  await nav.getByRole("link", { name: "Subscriptions" }).click();
  await expect(page).toHaveURL(/\/subscriptions$/);
  await expect(page.getByText("Tally spots them after two charges from the same service, or from renewal emails.")).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
  await nav.getByRole("link", { name: "History" }).click();
  await expect(page).toHaveURL(/\/history$/);
});

test("Subscriptions tab: hero, flags, confirm, edit and dismiss", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  let userId = "";
  for (let p = 1; !userId; p++) {
    const { data } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
    userId = data.users.find((u) => u.email === email)?.id ?? "";
    if (data.users.length < 200) break;
  }
  const next = (n: number) => new Date(Date.now() + n * 86_400_000 + 19_800_000).toISOString().slice(0, 10);
  const base = { user_id: userId, cycle: "monthly", status: "detected", last_charged_on: null };
  const { error } = await admin.from("subscriptions").insert([
    { ...base, merchant_key: "netflix", name: "Netflix", amount_paise: 64900, next_renewal: next(5) },
    { ...base, merchant_key: "hotstar", name: "Hotstar", amount_paise: 29900, next_renewal: next(9), previous_amount_paise: 19900 },
    { ...base, merchant_key: "notion", name: "Notion", amount_paise: 80000, status: "confirmed", next_renewal: next(3), trial_ends_on: next(3) },
  ]);
  expect(error).toBeNull();
  try {
    await page.goto("/subscriptions");
    await expect(page.getByRole("heading", { name: "₹20,976 a year on subscriptions" })).toBeVisible();
    await expect(page.getByText("Upcoming renewals")).toBeVisible();
    await expect(page.getByText("Price up from ₹199")).toBeVisible();
    await expect(page.getByText("Overlaps with Hotstar")).toBeVisible();
    await expect(page.locator(".pill", { hasText: /^Trial ends/ })).toBeVisible();
    expect(await page.locator("main").innerText()).not.toMatch(/NaN|Infinity/);

    const tile = (n: string) => page.locator(".stile").filter({ has: page.locator(".nm", { hasText: new RegExp(`^${n}$`) }) });
    const netflix = tile("Netflix");
    await netflix.getByRole("button", { name: "Confirm" }).click();
    await expect(netflix.getByRole("button", { name: "Confirm" })).toHaveCount(0);

    await netflix.getByRole("button", { name: "Edit" }).click();
    await netflix.getByLabel("Amount (₹)").fill("abc");
    await netflix.getByRole("button", { name: "Save" }).click();
    await expect(netflix.getByRole("alert")).toContainText("valid amount");
    await netflix.getByLabel("Amount (₹)").fill("799");
    await netflix.getByRole("button", { name: "Save" }).click();
    await expect(tile("Netflix").getByText("₹799", { exact: true })).toBeVisible();

    const hot = tile("Hotstar");
    await hot.getByRole("button", { name: "Dismiss" }).click();
    await hot.getByRole("button", { name: "Yes, dismiss" }).click();
    await expect(tile("Hotstar")).toHaveCount(0);
  } finally {
    await admin.auth.admin.deleteUser(userId);
  }
});

test("375px: no nav tab label overflows its tab", async ({ page }) => {
  await signInFresh(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/subscriptions");
  const nav = page.getByRole("navigation", { name: "Sections" });
  await expect(nav.getByRole("link")).toHaveCount(6);
  const overflow = await nav.getByRole("link").evaluateAll((els) =>
    els.map((e) => ({ text: e.textContent, over: e.scrollWidth > e.clientWidth })),
  );
  expect(overflow.filter((o) => o.over)).toEqual([]);
  await expect(nav.getByRole("link", { name: "Subscriptions" })).toBeVisible();
});

async function userIdOf(admin: SupabaseClient, email: string): Promise<string> {
  for (let p = 1; ; p++) {
    const { data } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
    const hit = data.users.find((u) => u.email === email);
    if (hit) return hit.id;
    if (data.users.length < 200) throw new Error(`no user ${email}`);
  }
}

test("new user: bell shows zero, empty inbox, no Worth a look or Coming up", async ({ page }) => {
  await signInFresh(page);
  await expect(page.getByRole("link", { name: "Notifications, 0 unread" })).toBeVisible();
  await expect(page.locator(".bell .badge")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Worth a look" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Coming up" })).toHaveCount(0);
  await page.getByRole("link", { name: "Notifications, 0 unread" }).click();
  await expect(page.getByText("Nothing new. Tally will tell you about renewals, budgets and anything unusual here.")).toBeVisible();
});

test("bell badge counts an unread notification, marking it read in the inbox drops it", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  try {
    const { error } = await admin.from("notifications").insert({
      user_id: userId, kind: "overlap", title: "Netflix and Hotstar overlap", body: "They cost ₹21,000 a year together.",
      href: "/subscriptions", dedupe_key: `e2e-${Date.now()}`,
    });
    expect(error).toBeNull();
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Notifications, 1 unread" })).toBeVisible();
    await expect(page.locator(".bell .badge")).toHaveText("1");

    await page.getByRole("link", { name: "Notifications, 1 unread" }).click();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.getByText("Netflix and Hotstar overlap")).toBeVisible();
    await page.getByRole("button", { name: "Mark all read" }).click();
    await expect(page.getByRole("link", { name: "Notifications, 0 unread" })).toBeVisible();
    await expect(page.locator(".bell .badge")).toHaveCount(0);

    await page.getByRole("button", { name: "Dismiss: Netflix and Hotstar overlap" }).click();
    await expect(page.getByText("Nothing new. Tally will tell you about renewals, budgets and anything unusual here.")).toBeVisible();
  } finally {
    await admin.auth.admin.deleteUser(userId);
  }
});

test("Home shows Coming up for a renewal in 3 days and Worth a look for it; dismissing hides the card", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  try {
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000 + 19_800_000).toISOString().slice(0, 10);
    const { error } = await admin.from("subscriptions").insert({
      user_id: userId, merchant_key: "netflix", name: "Netflix", amount_paise: 64900, cycle: "monthly", status: "confirmed",
      next_renewal: inDays(3), last_charged_on: inDays(-27),
    });
    expect(error).toBeNull();
    await page.goto("/");
    const coming = page.locator(".blk", { has: page.getByRole("heading", { name: "Coming up" }) });
    await expect(coming.getByText(/^Netflix · \w{3} \d{1,2} \w{3} · ₹649$/)).toBeVisible();
    const worth = page.locator(".blk", { has: page.getByRole("heading", { name: "Worth a look" }) });
    await expect(worth.getByText(/Netflix renews in 3 days/)).toBeVisible();
    await worth.getByRole("button", { name: /^Dismiss: Netflix renews/ }).click();
    await expect(page.getByRole("heading", { name: "Worth a look" })).toHaveCount(0);
    expect(await page.locator("main").innerText()).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);
  } finally {
    await admin.auth.admin.deleteUser(userId);
  }
});

test("a notification arriving while the app is open shows one toast and raises the badge", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  try {
    await page.clock.install();
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Notifications, 0 unread" })).toBeVisible();
    const { error } = await admin.from("notifications").insert([
      { user_id: userId, kind: "overlap", title: "First one", body: "b", href: null, dedupe_key: `e2e-a-${Date.now()}`, created_at: new Date(Date.now()).toISOString() },
      { user_id: userId, kind: "renewal", title: "Second one", body: "b", href: null, dedupe_key: `e2e-b-${Date.now()}`, created_at: new Date(Date.now() + 1000).toISOString() },
    ]);
    expect(error).toBeNull();
    await page.clock.fastForward(61_000);
    await expect(page.getByRole("link", { name: "Notifications, 2 unread" })).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Second one and 1 more");
  } finally {
    await admin.auth.admin.deleteUser(userId);
  }
});

test("History: empty state, recap archive, recap detail, search and a foreign id", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  try {
    await page.goto("/history");
    await expect(page.getByText("Your first weekly recap arrives on Sunday.")).toBeVisible();
    expect(await page.locator("main").innerText()).not.toMatch(/NaN|Infinity|-₹0(?![\d.,])/);

    const { data: cats } = await admin.from("categories").select("id, name").eq("user_id", userId);
    const food = cats!.find((c) => c.name === "Food delivery")!.id;
    const row = (merchant: string, paise: number, day: string) => ({
      user_id: userId, occurred_on: day, amount_paise: paise, counted_paise: paise, kind: "spend",
      merchant, merchant_key: merchant.toLowerCase(), category_id: food, source: "email",
    });
    expect((await admin.from("transactions").insert([
      row("Swiggy", 64900, "2026-12-08"),
      row("Zomato", 25000, "2026-12-09"),
      row("Swiggy Old", 11100, "2026-11-20"),
    ])).error).toBeNull();
    const data = {
      period: "week", start: "2026-12-07", end: "2026-12-13", totalPaise: 89900, usualPaise: 102000,
      top: [{ categoryId: food, name: "Food delivery", paise: 89900 }],
      standout: { kind: "biggest", text: "Biggest: Swiggy ₹649 on 8 Dec" }, renewed: [{ name: "Netflix", paise: 64900 }],
      txCount: 2,
    };
    const rec = await admin.from("recaps").insert({
      user_id: userId, period: "week", period_start: "2026-12-07", period_end: "2026-12-13", data, wording: "You spent less last week.",
    }).select("id").single();
    expect(rec.error).toBeNull();

    await page.goto("/history");
    const card = page.locator(".recapcard");
    await expect(card.getByRole("heading", { name: /Week of 7 Dec/ })).toContainText("12% below usual");
    await expect(card).toContainText("7–13 Dec 2026");
    await expect(card).toContainText("Biggest: Swiggy ₹649 on 8 Dec");
    await expect(card).toContainText("Renewed: Netflix ₹649");

    await card.getByRole("link", { name: /Week of 7 Dec/ }).click();
    await expect(page).toHaveURL(new RegExp(`/history/${rec.data!.id}$`));
    await expect(page.getByRole("heading", { name: "Transactions in this period" })).toBeVisible();
    await expect(page.getByText("Zomato")).toBeVisible();
    await expect(page.getByText("Swiggy Old")).toHaveCount(0);

    await page.goto("/history");
    await page.getByLabel("Search").fill("swag");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByText("No matches")).toBeVisible();
    await page.getByLabel("Search").fill("swiggy");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/history\?q=swiggy/);
    await expect(page.getByRole("heading", { name: "2 matches" })).toBeVisible();
    await expect(page.locator("a.row", { hasText: "Swiggy Old" })).toBeVisible();
    await page.getByLabel("From").fill("2026-12-01");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("heading", { name: "1 match" })).toBeVisible();
    await page.locator("a.row", { hasText: "Swiggy" }).click();
    await expect(page).toHaveURL(/\/\?tx=/);
    await expect(page.getByRole("dialog", { name: "Transaction details" })).toBeVisible();
    // Retry the key press until the page has hydrated and the handler is attached.
    await expect(async () => {
      await page.keyboard.press("Escape");
      await expect(page).toHaveURL(/\/history\?q=swiggy&from=2026-12-01/, { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await expect(page.getByRole("heading", { name: "1 match" })).toBeVisible();

    await page.goto("/history?from=0000-01-01");
    await expect(page.getByText("Ignored an invalid date.")).toBeVisible();
    await expect(page.locator(".recapcard")).toHaveCount(1);
    await page.goto("/?tx=nope&from=//evil.com");
    await expect(page).toHaveURL(/^http:\/\/localhost:3000\//);

    await page.goto("/history?q=%E2%82%B9649");
    await expect(page.getByRole("heading", { name: "1 match" })).toBeVisible();
    await page.goto("/history?q=a,b)%25*");
    await expect(page.getByRole("heading", { name: "No matches" })).toBeVisible();

    // Date words: the range shows under the box, the date fields stay empty, the merchant word still filters.
    await page.goto("/history");
    await page.getByLabel("Search").fill("swiggy dec 2026");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByTestId("search-range")).toHaveText("Showing 1–31 Dec 2026");
    await expect(page.getByRole("heading", { name: "1 match" })).toBeVisible();
    await expect(page.locator("a.row", { hasText: "Swiggy Old" })).toHaveCount(0);
    await expect(page.getByLabel("From")).toHaveValue("");

    // A bare number matches the amount or the merchant name.
    expect((await admin.from("transactions").insert([row("Chai", 9900, "2026-12-01"), row("99 Store", 45000, "2026-12-02")])).error).toBeNull();
    await page.getByLabel("Search").fill("99");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("heading", { name: "2 matches" })).toBeVisible();
    await expect(page.locator("a.row", { hasText: "Chai" })).toBeVisible();
    await expect(page.locator("a.row", { hasText: "99 Store" })).toBeVisible();

    expect((await page.goto("/history/not-a-uuid"))!.status()).toBe(404);
    expect((await page.goto("/history/00000000-0000-4000-8000-000000000000"))!.status()).toBe(404);
  } finally {
    await admin.auth.admin.deleteUser(userId);
  }
});

test("the privacy page works signed out and says who reads the text", async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto("/privacy");
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole("heading", { name: "How Tally uses your data" })).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).toContain("read-only");
  expect(text).toMatch(/Tally's AI reads the text of each money email or SMS/);
  expect(text).not.toMatch(/never keep|not allowed to keep|undefined|NaN/);
  await expect(page.getByText(/Ask the person who invited you|Write to /)).toBeVisible();
  await ctx.close();
});

test("login: the Google button stays disabled until the privacy box is ticked", async ({ page }) => {
  await page.goto("/login");
  const google = page.getByRole("button", { name: "Continue with Google" });
  test.skip((await google.count()) === 0, "Google sign-in is not switched on in this environment");
  await expect(google).toBeDisabled();
  await page.getByLabel("I've read how Tally uses my data").check();
  await expect(google).toBeEnabled();
  await expect(page.getByRole("link", { name: "how Tally uses my data" })).toHaveAttribute("href", "/privacy");
});

test("SMS setup waits for consent: Settings shows Review and agree, then the setup after I agree", async ({ page }) => {
  await signInFresh(page);
  await page.goto("/settings");
  await expect(page.getByTestId("consent-status")).toHaveText("Your consent: not given yet");
  await expect(page.getByRole("button", { name: "Create forwarding link" })).toHaveCount(0);
  await page.locator("#sms-h").locator("xpath=..").getByRole("link", { name: "Review and agree" }).click();
  await expect(page).toHaveURL(/\/consent\?next=%2Fsettings|\/consent\?next=\/settings/);
  await expect(page.getByRole("link", { name: "Read the full privacy page" })).toHaveAttribute("href", "/privacy");
  await page.getByRole("button", { name: "I agree" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId("consent-status")).toContainText(/^Your consent: given on \d{1,2} [A-Z][a-z]{2} 20\d\d \(IST\)$/);
  await expect(page.getByRole("link", { name: "How Tally uses your data" })).toHaveAttribute("href", "/privacy");
  await page.getByRole("button", { name: "Create forwarding link" }).click();
  await expect(page.getByText("Token (shown once, copy it now)")).toBeVisible();
});

test("a version bump asks again, and an unsafe next is ignored", async ({ page }) => {
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const email = await signInFresh(page);
  let userId = "";
  for (let p = 1; !userId && p < 20; p++) {
    const { data } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
    if (!data?.users.length) break;
    userId = data.users.find((u) => u.email === email)?.id ?? "";
  }
  expect(userId).not.toBe("");
  try {
    await admin.from("user_consents").insert({ user_id: userId, version: "2000-01-01" });
    await page.goto("/settings");
    await expect(page.getByTestId("consent-status")).toContainText("Please review it again");
    await expect(page.getByRole("button", { name: "Create forwarding link" })).toHaveCount(0);
    await page.goto("/consent?next=//evil.example");
    await page.getByRole("button", { name: "I agree" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("button", { name: "Create forwarding link" })).toBeVisible();
  } finally {
    await admin.auth.admin.deleteUser(userId);
  }
});

test("the demo user is already consented, so SMS setup is open", async ({ page }) => {
  execSync("npm run seed:sample", { stdio: "pipe", timeout: 120_000 });
  await signInAs(page, "demo@tally.test");
  await page.goto("/settings");
  await expect(page.getByTestId("consent-status")).toContainText("Your consent: given on");
  await expect(page.getByRole("button", { name: /forwarding link/ })).toBeVisible();
});

test("Report: totals, sections, search and CSV for a month", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  const { data: cats } = await admin.from("categories").select("id, name").eq("user_id", userId);
  const id = (n: string) => cats!.find((c) => c.name === n)!.id;
  const month = monthKey(lastCompleteMonths(todayIST(), 1)[0]);
  const base = { user_id: userId, source: "email", status: "active", needs_check: false, check_reason: null, has_alert: true, has_receipt: false, payment_method: null };
  const { error } = await admin.from("transactions").insert([
    { ...base, occurred_on: `${month}-03`, amount_paise: 40000, counted_paise: 40000, kind: "spend", merchant: "Zomato", category_id: id("Food delivery"), payment_method: "HDFC credit card ••1111" },
    { ...base, occurred_on: `${month}-05`, amount_paise: 100000, counted_paise: 70000, kind: "spend", merchant: "Myntra", category_id: id("Shopping") },
    { ...base, occurred_on: `${month}-08`, amount_paise: 30000, counted_paise: 0, kind: "refund", merchant: "Myntra", category_id: id("Shopping") },
    { ...base, occurred_on: `${month}-06`, amount_paise: 50000, counted_paise: 0, kind: "spend", status: "refunded", merchant: "Croma", category_id: id("Shopping") },
    { ...base, occurred_on: `${month}-07`, amount_paise: 200000, counted_paise: 0, kind: "cash_out", merchant: "ATM", category_id: id("Other") },
    { ...base, occurred_on: `${month}-10`, amount_paise: 9900, counted_paise: 9900, kind: "spend", merchant: "Apple", category_id: id("Other"), has_alert: false, has_receipt: true },
    { ...base, occurred_on: `${month}-11`, amount_paise: 5000, counted_paise: 5000, kind: "spend", merchant: "Unknown", category_id: id("Other"), needs_check: true, check_reason: "The email does not say who was paid" },
  ]);
  expect(error).toBeNull();
  const alert = await admin.from("mail_alerts").insert({
    user_id: userId, gmail_id: "e2e-failed", kind: "payment_failed", title: "Netflix: a payment did not go through",
    source: "Netflix", amount_paise: 64900, received_on: `${month}-12`,
  });
  expect(alert.error).toBeNull();

  await page.goto(`/report?m=${month}`);
  const heads = page.getByRole("region", { name: "Heads-up" });
  await expect(heads.getByText("Netflix: a payment did not go through")).toBeVisible();
  await expect(heads).toContainText("₹649");
  await heads.getByRole("button", { name: /^Hide: Netflix/ }).click();
  await expect(heads).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("region", { name: "Heads-up" })).toHaveCount(0);
  const main = page.locator("main");
  await expect(main.getByText("Spent (net)")).toBeVisible();
  // Net: 400 + 700 + 99 + 50; gross adds back the 300 refunded and the 500 cancelled.
  await expect(main.locator(".kpi").nth(0)).toContainText("₹1,249");
  await expect(main.locator(".kpi").nth(1)).toContainText("₹2,049");
  await expect(main.locator(".kpi").nth(2)).toContainText("₹800");
  expect(await main.innerText()).not.toMatch(/NaN|Infinity/);
  await expect(main.getByText("The email does not say who was paid")).toBeVisible();
  await expect(main.getByText("Unconfirmed: no payment alert").first()).toBeVisible();
  await expect(main.locator(".rtable tbody tr")).toHaveCount(5);

  await page.getByLabel("Search this month").fill("hdfc");
  await expect(main.locator(".rtable tbody tr")).toHaveCount(1);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`tally-${month}.csv`);
  const csv = await (await import("node:fs/promises")).readFile((await file.path())!, "utf8");
  expect(csv).toContain('"Zomato","400.00","400.00","Food delivery","spend","HDFC credit card ••1111"');
  expect(csv.trim().split("\r\n")).toHaveLength(2);
});

test("History: a misspelt shop name still finds it and says which name it used", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  const { data: cat } = await admin.from("categories").select("id").eq("user_id", userId).eq("name", "Shopping").single();
  const { error } = await admin.from("transactions").insert({
    user_id: userId, occurred_on: todayIST(), amount_paise: 499900, counted_paise: 499900, kind: "spend", status: "active",
    merchant: "Croma", merchant_key: "croma", category_id: cat!.id, source: "email", needs_check: false,
  });
  expect(error).toBeNull();
  await page.goto("/history?q=chroma");
  await expect(page.getByTestId("did-you-mean")).toHaveText("Nothing for “chroma”. Showing Croma.");
  await expect(page.getByText("₹4,999")).toBeVisible();
});

test("an email entry can be edited and deleted from its screen", async ({ page }) => {
  const email = await signInFresh(page);
  const admin = createClient(env.url, env.service, { auth: { persistSession: false } });
  const userId = await userIdOf(admin, email);
  const { data: cat } = await admin.from("categories").select("id").eq("user_id", userId).eq("name", "Other").single();
  const { data: tx, error } = await admin.from("transactions").insert({
    user_id: userId, occurred_on: todayIST(), amount_paise: 49900, counted_paise: 49900, kind: "spend", status: "active",
    merchant: "UPI-ABC123", merchant_key: "upi-abc123", category_id: cat!.id, source: "email", needs_check: false,
  }).select("id").single();
  expect(error).toBeNull();
  await page.goto(`/?tx=${tx!.id}`);
  const sheet = page.getByRole("dialog", { name: "Transaction details" });
  await sheet.getByRole("button", { name: "Edit name, amount or date" }).click();
  await sheet.getByLabel("Shop or person").fill("Chai Point");
  await sheet.getByLabel("Amount (₹)").fill("520");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Chai Point" })).toBeVisible();
  await expect(sheet).toContainText("₹520");

  await sheet.getByRole("button", { name: "Delete" }).click();
  await expect(sheet.getByText("Tally won't add it back from that email.")).toBeVisible();
  await sheet.getByRole("button", { name: "Yes, delete" }).click();
  await expect(page.getByText("Deleted.")).toBeVisible();
  expect((await admin.from("transactions").select("id").eq("id", tx!.id)).data).toEqual([]);
});

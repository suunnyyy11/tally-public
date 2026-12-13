# Tally Stage 1 (Foundation & Dashboard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working Tally web app with login, quick add, categories, budgets, and the Home / Insights / Budgets screens from the mockup, running on real data in a local database. Gmail comes in Stage 2.

**Architecture:** Next.js (App Router, TypeScript) talks to Supabase Postgres through `@supabase/ssr`, with Row Level Security on every table. All money maths lives in pure, unit-tested functions under `src/lib/money/` that work in paise (integer) and IST dates. Screens are server components that load a month of transactions and pass them to those functions; interactive parts (quick add, sheets, budget inputs) are small client components calling server actions.

**Tech Stack:** Node 26, npm, Next.js 15 (App Router), TypeScript strict, Supabase (local via CLI + Docker), `@supabase/ssr`, `@supabase/supabase-js`, Vitest, Playwright (one smoke test). No UI kit: plain CSS ported from the mockup.

**Spec:** `docs/superpowers/specs/2026-12-09-tally-design.md` · Visual reference: `mockup/index.html` (published at https://claude.ai/artifact/3MYp3yvw72LDzuCiCT9UbY)

## Build stages (one plan each)

| Stage | Delivers | Needs from the owner |
|---|---|---|
| **1 (this plan)** | App, local DB, dev login, quick add, categories, budgets, Home/Insights/Budgets screens, sample data | Nothing (Docker is installed) |
| 2 | Google sign-in, Gmail connection + weekly reconnect, fetch/clean/extract (Haiku 5.5), dedup, refunds, transfers, unknown merchants, sync job | Google Cloud OAuth client, Anthropic API key |
| 3 | Subscriptions detection + tab, suggestion rules + feed, notification bell, History tab (weekly/monthly recaps via Sonnet 5.5, search) | Nothing new |
| 4 | Deploy: hosted Supabase + Vercel, pg_cron schedule, add friends as Google test users | Supabase + Vercel accounts |

## Global Constraints

- Currency INR only. Store money as integer **paise** (`bigint`); never floats in storage or maths.
- Display format: Indian grouping, no decimals unless non-zero paise: `₹1,20,000`, `₹1,299`, `₹49.50`.
- "Today" and every transaction date are **Asia/Kolkata** calendar dates (`YYYY-MM-DD` strings), never UTC.
- Transactions that count as spending: `kind = 'spend'` and `status = 'active'`, using `counted_paise`. `transfer`, `income`, and `refunded` rows never count toward spending, budgets or safe-to-spend.
- Safe to spend today = (total budget − spent this month) ÷ days left including today; floor at ₹0; rounded down to whole rupees.
- "Usual" = average over the last **3 complete months** that have any data (fewer if less history); no history → usual is `null` and the UI shows no usual marker.
- Default categories (seeded per user, in this order): Food delivery, Groceries, Transport, Shopping, Going out, Bills, Subscriptions, People, Other; plus Income (kind `income`). The AI never creates categories; users can.
- Deleting a category moves its transactions, rules and budget to **Other**. Other and Income cannot be deleted.
- Style per the spec §6.7: Swiss timetable, white / near-black `#0e0e0e`, ink `#111`, grey, signal red `#e4002b` only for alerts and over-budget, Archivo (wdth 112, wght 800 for numerals/titles), every piece of info in its own rounded block (bento), light + dark.
- Phone: tabs at the bottom, red + quick-add button above them. Laptop: tabs at the top.
- Quick add must take under 5 seconds: amount field focused on open, category chips with last-used first.

## Review Focus

1. **Brand-new user, no transactions, no budgets:** every screen renders with empty states; no `NaN`, `Infinity`, or "₹-0"; safe to spend shows "Set a budget" instead of a number. → tests in Task 2 and Task 6.
2. **Month lengths and last day:** on 31 Mar the days-left is 1; "usual by day 30" uses a 28-day February's full total, not zero. → tests in Task 2.
3. **Messy amount input:** "1,299", "₹ 1299.5", "0", "-50", "abc", "10000001" → valid ones parse to paise, invalid ones show an inline error and add nothing. → test in Task 5.
4. **Late-night spend in IST:** a quick add at 23:45 IST on 9 Dec lands on 9 Dec, not 10 Dec (UTC would say 9 Dec 18:15, and 00:30 IST would wrongly be 8 Dec). → test in Task 2 and Task 5.
5. **Rows Stage 2 will create:** transfers, income and refunded purchases sitting in the month never change spent, budgets, pace or safe to spend. → tests in Task 2.

---

## File structure

```
tally/
  package.json, tsconfig.json, next.config.ts, vitest.config.ts, playwright.config.ts, .env.local.example
  supabase/
    config.toml                     (from `supabase init`)
    migrations/0001_core.sql        tables, RLS, default-category trigger
  scripts/seed-sample.ts            demo user + 5 months of sample data
  public/manifest.webmanifest, public/icon-192.png, public/icon-512.png
  src/
    middleware.ts                   refresh session, redirect signed-out users to /login
    lib/
      money/types.ts                Tx, Category, Budget types
      money/format.ts               formatINR, parseAmountToPaise
      money/dates.ts                todayIST, toISTDate, monthOf, daysInMonth, daysLeftInclusive, lastCompleteMonths
      money/totals.ts               countsAsSpending, spentInMonth, spentByCategory, cumulativeByDay
      money/usual.ts                usualByDay, usualCategoryByDay, usualMonthlyByCategory
      money/budget.ts               safeToSpend, budgetStatus
      merchant.ts                   merchantKey
      supabase/server.ts, supabase/client.ts
      data/transactions.ts          server-side queries and mutations
      data/categories.ts
      data/budgets.ts
    app/
      globals.css                   tokens + bento styles ported from mockup
      layout.tsx                    fonts, theme, manifest link
      login/page.tsx, login/actions.ts
      (app)/layout.tsx              top/bottom nav, FAB, toast host
      (app)/page.tsx                Home
      (app)/insights/page.tsx
      (app)/budgets/page.tsx
      (app)/categories/page.tsx
      (app)/actions.ts              server actions
    components/
      Block.tsx, Meter.tsx, PaceChart.tsx, Heatmap.tsx, TxList.tsx,
      QuickAddSheet.tsx, TxDetailSheet.tsx, CategoryBars.tsx, InOutBars.tsx, Toast.tsx, Nav.tsx
  tests/
    money/*.test.ts                 pure unit tests (Vitest)
    db/rls.test.ts                  RLS + trigger tests against local Supabase
    e2e/smoke.spec.ts               Playwright
```

---

### Task 1: Scaffold the project and local database

**Files:**
- Create: `tally/` via create-next-app, `tally/vitest.config.ts`, `tally/.env.local.example`, `tally/supabase/config.toml` (via `supabase init`)
- Test: `tally/tests/sanity.test.ts`

**Interfaces:**
- Produces: `npm test` (Vitest), `npm run db:start` (`supabase start`), `npm run db:reset` (`supabase db reset`), `npm run dev`. `.env.local` with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` from `supabase status`.

- [ ] **Step 1:** At the repository root, `git init` (if not already a repo). Then run `npx create-next-app@15 tally --ts --app --src-dir --eslint --no-tailwind --import-alias "@/*" --use-npm`.
- [ ] **Step 2:** In `tally/`, `npm i @supabase/ssr @supabase/supabase-js` and `npm i -D vitest supabase @playwright/test tsx`. Add the scripts above to `package.json`.
- [ ] **Step 3:** `npx supabase init`, then `npm run db:start`. Expected: Docker containers start and `supabase status` prints an API URL and keys. Copy them into `.env.local`, and put placeholder names in `.env.local.example`.
- [ ] **Step 4:** Write `tests/sanity.test.ts`: `expect(1 + 1).toBe(2)`. Run `npm test`. Expected: 1 passed.
- [ ] **Step 5:** Add a `.gitignore` entry for `.env.local`. Commit: `chore: scaffold Next.js app with local Supabase and Vitest`.

---

### Task 2: Money core (pure functions)

**Files:**
- Create: `src/lib/money/{types,format,dates,totals,usual,budget}.ts`
- Test: `tests/money/{format,dates,totals,usual,budget}.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type TxKind = 'spend' | 'income' | 'transfer' | 'refund' | 'cashback';
  type Tx = { id: string; date: string /* YYYY-MM-DD IST */; amountPaise: number; countedPaise: number;
              kind: TxKind; status: 'active' | 'refunded'; merchant: string; categoryId: string;
              source: 'email' | 'quick'; needsCheck: boolean; note: string | null };
  type Category = { id: string; name: string; kind: 'spend' | 'income'; sort: number; isSystem: boolean };
  type Budget = { categoryId: string; monthlyPaise: number };
  type Month = { year: number; month: number /* 1-12 */ };

  formatINR(paise: number): string
  parseAmountToPaise(input: string): { ok: true; paise: number } | { ok: false; error: string }
  todayIST(now?: Date): string
  toISTDate(instant: Date): string
  monthOf(date: string): Month
  daysInMonth(m: Month): number
  daysLeftInclusive(today: string): number
  lastCompleteMonths(today: string, n: number): Month[]           // most recent first
  countsAsSpending(tx: Tx): boolean
  spentInMonth(txs: Tx[], m: Month): number                        // paise
  spentByCategory(txs: Tx[], m: Month): Record<string, number>
  cumulativeByDay(txs: Tx[], m: Month, uptoDay: number): number[] // index 0 = day 1
  usualByDay(txs: Tx[], today: string): number[] | null            // length 31, cumulative usual
  usualCategoryByDay(txs: Tx[], today: string, day: number): Record<string, number> | null
  usualMonthlyByCategory(txs: Tx[], today: string): Record<string, number> | null
  safeToSpend(a: { budgetTotalPaise: number; spentPaise: number; today: string }): number | null // null when budgetTotal is 0
  budgetStatus(spentPaise: number, budgetPaise: number): { pct: number; over: boolean; leftPaise: number }
  ```

- [ ] **Step 1: Write the failing tests.** The key assertions:
  ```ts
  // format
  expect(formatINR(12000000)).toBe('₹1,20,000'); expect(formatINR(129900)).toBe('₹1,299');
  expect(formatINR(4950)).toBe('₹49.50'); expect(formatINR(0)).toBe('₹0'); expect(formatINR(-0)).toBe('₹0');
  expect(parseAmountToPaise('1,299')).toEqual({ ok: true, paise: 129900 });
  expect(parseAmountToPaise('₹ 1299.5')).toEqual({ ok: true, paise: 129950 });
  for (const bad of ['0', '-50', 'abc', '', '10000001', '12.345']) expect(parseAmountToPaise(bad).ok).toBe(false);
  // max allowed is ₹10,00,000 => '1000000' ok, '10000001' not

  // dates (IST)
  expect(todayIST(new Date('2026-12-09T18:15:00Z'))).toBe('2026-12-09'); // 23:45 IST
  expect(todayIST(new Date('2026-12-09T19:00:00Z'))).toBe('2026-12-10'); // 00:30 IST next day
  expect(daysLeftInclusive('2026-12-09')).toBe(23); expect(daysLeftInclusive('2027-03-31')).toBe(1);
  expect(lastCompleteMonths('2026-12-09', 3)).toEqual([{year:2026,month:11},{year:2026,month:10},{year:2026,month:9}]);
  expect(daysInMonth({year:2028,month:2})).toBe(29);

  // totals: a month containing spend 500, refunded spend 1000, transfer 20000, income 120000, partially refunded spend amount 2000 counted 1500
  expect(spentInMonth(txs, dec)).toBe(500*100 + 1500*100);
  expect(spentByCategory(txs, dec)).toEqual({ food: 50000, shop: 150000 });
  expect(cumulativeByDay(txs, dec, 9)).toHaveLength(9);

  // usual
  expect(usualByDay([], '2026-12-09')).toBeNull();
  // history: Nov total 30000 by day 30, Feb (28 days) total 28000 => usualByDay at index 29 (day 30) includes Feb's full 28000, not 0
  // budget
  expect(safeToSpend({ budgetTotalPaise: 4000000, spentPaise: 1963600, today: '2026-12-09' })).toBe(88500); // floor(20364/23)=885 rupees
  expect(safeToSpend({ budgetTotalPaise: 0, spentPaise: 0, today: '2026-12-09' })).toBeNull();
  expect(safeToSpend({ budgetTotalPaise: 100000, spentPaise: 500000, today: '2026-12-09' })).toBe(0);
  expect(budgetStatus(354300, 400000)).toEqual({ pct: 89, over: false, leftPaise: 45700 });
  ```
- [ ] **Step 2:** Run `npm test -- tests/money`. Expected: FAIL (modules not found).
- [ ] **Step 3:** Implement the functions in the files named above.
  - IST via `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })`.
  - `formatINR` via `Intl.NumberFormat('en-IN')`.
  - For `usualByDay`, when a past month is shorter than the day being looked up, use that month's full total. Average over the months returned by `lastCompleteMonths(today, 3)` that have at least one counted transaction.
- [ ] **Step 4:** Run `npm test -- tests/money`. Expected: all pass.
- [ ] **Step 5:** Commit: `feat: money core with IST dates and paise maths`.

---

### Task 3: Database schema, RLS, default categories

**Files:**
- Create: `supabase/migrations/0001_core.sql`, `src/lib/merchant.ts`
- Test: `tests/db/rls.test.ts`, `tests/money/merchant.test.ts`

**Interfaces:**
- Produces tables:
  - `categories(id uuid pk, user_id uuid → auth.users, name text, kind text check in ('spend','income'), sort int, is_system bool, unique(user_id,name))`
  - `transactions(id uuid pk, user_id, occurred_on date, amount_paise bigint check > 0, counted_paise bigint, kind text check in ('spend','income','transfer','refund','cashback'), status text default 'active' check in ('active','refunded'), merchant text, merchant_key text, category_id → categories, source text check in ('email','quick'), needs_check bool default false, note text, created_at timestamptz default now())`, with an index on `(user_id, occurred_on)`
  - `budgets(user_id, category_id, monthly_paise bigint check >= 0, primary key(user_id, category_id))`
  - `merchant_rules(user_id, merchant_key text, category_id, primary key(user_id, merchant_key))`
  - Trigger `on auth.users insert` → seed the 10 default categories (Other and Income have `is_system = true`).
  - RLS enabled on all four tables. Policy: `user_id = auth.uid()` for select/insert/update/delete.
- Produces `merchantKey(name: string): string`: lowercase, strip everything after `*` or ` - `, remove non-alphanumerics. Examples: `'SWIGGY*BANGALORE'` → `'swiggy'`, `'Zepto Marketplace Pvt Ltd'` → `'zeptomarketplacepvtltd'`. Smarter normalisation is Stage 2's job.

- [ ] **Step 1:** Write `tests/db/rls.test.ts`, which uses service-role admin to create users A and B and signs in as each with the anon client.
  - User A has exactly 10 categories after sign-up, including `Other` and `Income` with `is_system = true`.
  - B selecting transactions sees 0 rows of A's.
  - B inserting a row with `user_id = A` is rejected.

  Also write `merchant.test.ts` with the examples above.
- [ ] **Step 2:** `npm run db:reset && npm test -- tests/db tests/money/merchant`. Expected: FAIL.
- [ ] **Step 3:** Write the migration and `merchant.ts`.
- [ ] **Step 4:** `npm run db:reset && npm test -- tests/db tests/money/merchant`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: core schema with RLS and default categories`.

---

### Task 4: Login and app shell

**Files:**
- Create: `src/lib/supabase/{server,client}.ts`, `src/middleware.ts`, `src/app/login/{page.tsx,actions.ts}`, `src/app/globals.css`, `src/app/layout.tsx`, `src/app/(app)/layout.tsx`, `src/components/{Nav,Block,Meter,Toast}.tsx`, `public/manifest.webmanifest`, icons
- Test: `tests/e2e/smoke.spec.ts` (first case)

**Interfaces:**
- Consumes: Supabase env from Task 1.
- Produces:
  - `createServerSupabase()` and `createBrowserSupabase()`.
  - `<Block span={4|5|6|7|12} tone?="red"|"ink">`, `<Meter spentPaise budgetPaise usualPaise? />`.
  - `<Nav />` with tabs Home `/`, Insights `/insights`, Budgets `/budgets`. Stage 3 adds Subscriptions and History.
  - `useToast()` → `{ show(msg: string, undo?: () => void) }`.

- [ ] **Step 1:** Write the Playwright test `signed-out visitor is sent to /login and sees "Sign in to Tally"`.
- [ ] **Step 2:** `npx playwright install chromium && npx playwright test`. Expected: FAIL.
- [ ] **Step 3:** Implement the shell:
  - **Login:** Supabase email OTP (magic link). Locally it shows up in Inbucket at the URL `supabase status` prints. Stage 2 replaces this with Google sign-in.
  - **Middleware:** refresh the session and redirect signed-out users to `/login`.
  - **`globals.css`:** port tokens, bento grid (`.bento`, `.blk`, spans), meters, rows, sheet, toast, FAB and the 900px/700px/600px breakpoints from `mockup/index.html`. Light and dark via `light-dark()`.
  - **Layout:** Archivo from `next/font/google` (axes wdth, wght). Manifest with `name: "Tally"` and `theme_color: "#111111"`.
- [ ] **Step 4:** `npx playwright test`. Expected: PASS. Also sign in manually via Inbucket and check that the empty shell shows the three tabs and the red + button.
- [ ] **Step 5:** Commit: `feat: login, app shell and design tokens`.

---

### Task 5: Data layer and quick add

**Files:**
- Create: `src/lib/data/{transactions,categories,budgets}.ts`, `src/app/(app)/actions.ts`, `src/components/QuickAddSheet.tsx`
- Test: `tests/db/data.test.ts`

**Interfaces:**
- Consumes: `parseAmountToPaise`, `todayIST`, `merchantKey`, tables from Task 3.
- Produces:
  ```ts
  listTransactions(sb, fromDate: string, toDate: string): Promise<Tx[]>
  listCategories(sb): Promise<Category[]>
  listBudgets(sb): Promise<Budget[]>
  addQuickTransaction(sb, input: { amount: string; categoryId: string; note?: string; now?: Date }): Promise<{ ok: true; id: string } | { ok: false; error: string }>
  deleteTransaction(sb, id: string): Promise<void>
  // server actions wrapping these: quickAddAction, undoQuickAddAction
  lastUsedCategoryIds(sb, limit: number): Promise<string[]>
  ```
  `addQuickTransaction` sets `kind = 'spend'` (or `'income'` for the Income category), `source = 'quick'`, `counted_paise = amount_paise`, `merchant = note || category name`, and `occurred_on = todayIST(now)`.

- [ ] **Step 1:** Write the failing tests against local Supabase as a signed-in test user:
  - `addQuickTransaction({amount:'₹ 1299.5', categoryId: food})` → a row with `amount_paise 129950`.
  - Amount `'-50'` → `{ok:false}` and no row.
  - `now = new Date('2026-12-09T18:15:00Z')` → `occurred_on '2026-12-09'`.
  - `lastUsedCategoryIds` returns the most recent category first.
- [ ] **Step 2:** Run `npm test -- tests/db/data`. Expected: FAIL.
- [ ] **Step 3:** Implement the data functions and the server actions. Then build `QuickAddSheet`:
  - It opens from the FAB with the amount input focused (`inputmode="decimal"`).
  - Category chips are ordered by `lastUsedCategoryIds` first, then the rest.
  - There's an optional note field.
  - Errors show inline under the amount.
  - On success, close the sheet, show the toast "Added ₹X to <Category>" with Undo for 5 s, and call `router.refresh()`.
- [ ] **Step 4:** `npm test -- tests/db/data`. Expected: PASS. Then check manually that the quick add flow takes under 5 seconds on a phone-sized window.
- [ ] **Step 5:** Commit: `feat: quick add with undo`.

---

### Task 6: Home screen

**Files:**
- Create: `src/app/(app)/page.tsx`, `src/components/{PaceChart,TxList}.tsx`
- Test: `tests/e2e/smoke.spec.ts` (add cases)

**Interfaces:**
- Consumes: Task 2 functions, Task 5 `listTransactions`, `listCategories` and `listBudgets` (load the last 4 months up to today), `Block`, `Meter`.
- Produces:
  - `<PaceChart cumulative={number[]} usual={number[]|null} budgetPaise={number|null} today={string} />`: an SVG drawn at real pixel size with a ResizeObserver. Your line is a solid area, usual is dashed grey, budget is a red line. Labels sit on the right and must not collide; follow the mockup's offset rule.
  - `<TxList txs categories />`: grouped Today / Yesterday / `9 Dec`. Each row is a monogram, merchant, "Category · from email|quick add", and the amount. A red "Check category" appears when `needsCheck`. Rows link to `?tx=<id>`, which Task 7 uses.

Home blocks follow the mockup's order and spans (§6.7):
- safe to spend (span 5), with its status line and meter;
- pace chart (span 7);
- three KPI blocks (span 4): days left, money in this month, % logged automatically;
- recent (span 7, tall): the last 7 days.

The "Worth a look" and "Coming up" blocks are left out until Stage 3.

- [ ] **Step 1:** Add the Playwright cases:
  - A new user sees "Set a budget" in the safe-to-spend block. The page contains no "NaN" or "Infinity", and there's no usual marker.
  - After one quick add of ₹348 to Food delivery, Recent shows "₹348" under "Today".
- [ ] **Step 2:** `npx playwright test`. Expected: the new cases FAIL.
- [ ] **Step 3:** Implement the page and components. Status line copy:
  - ahead of usual: "You are **₹X ahead** of your usual pace for D Mon." (₹X in red)
  - otherwise: "On track: ₹X under your usual pace."
  - no history: "Tally learns your usual pace after your first full month."
- [ ] **Step 4:** `npx playwright test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: home screen`.

---

### Task 7: Transaction detail, category fixes, managing categories

**Files:**
- Create: `src/components/TxDetailSheet.tsx`, `src/app/(app)/categories/page.tsx`
- Modify: `src/lib/data/{transactions,categories}.ts`, `src/app/(app)/actions.ts`
- Test: `tests/db/categories.test.ts`

**Interfaces:**
- Produces:
  ```ts
  setTransactionCategory(sb, txId: string, categoryId: string): Promise<void> // also upserts merchant_rules(merchant_key → categoryId), clears needs_check
  categoryForMerchant(sb, merchant: string): Promise<string | null>          // Stage 2 uses this when inserting email transactions
  createCategory(sb, name: string): Promise<Category>
  renameCategory(sb, id: string, name: string): Promise<void>
  deleteCategory(sb, id: string): Promise<void>                              // moves txs, rules, budget to Other; refuses is_system
  ```

- [ ] **Step 1:** Write the failing tests:
  - After `setTransactionCategory(tx 'SWIGGY*BLR', groceries)`, `categoryForMerchant('Swiggy*Mumbai')` returns groceries.
  - `deleteCategory(pets)` moves pets' transactions to Other.
  - `deleteCategory(other)` throws.
  - Creating a duplicate name throws a readable error.
- [ ] **Step 2:** `npm test -- tests/db/categories`. Expected: FAIL.
- [ ] **Step 3:** Implement the data functions, plus the UI:
  - **Transaction detail sheet** (opened by `?tx=`): amount (large), merchant, date, source line (`quick add`, or "from email" with the excerpt slot left empty until Stage 2), category select, and Delete for quick adds.
  - **Categories page:** reached from a link on the Budgets page. It lists categories with rename and delete, plus an "Add category" input.
- [ ] **Step 4:** `npm test -- tests/db/categories`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: category corrections and management`.

---

### Task 8: Insights screen

**Files:**
- Create: `src/app/(app)/insights/page.tsx`, `src/components/{Heatmap,CategoryBars,InOutBars}.tsx`
- Test: `tests/money/insights.test.ts`

**Interfaces:**
- Consumes: Task 2 functions.
- Produces:
  ```ts
  headlineFinding(spentByCat, usualByCatToday, categories): { text: string; alert: boolean }
  dailyTotals(txs, endDate: string, days: number): { date: string; paise: number }[]
  monthlyInOut(txs, months: Month[]): { month: Month; inPaise: number; outPaise: number }[]
  topMerchants(txs, m: Month, n: number): { merchant: string; paise: number }[]
  ```
  `headlineFinding` picks the category with the highest spent ÷ usual-by-today ratio, counting only categories where usual is at least ₹300. Output:
  - above 1.1: "Spending on <Category> is running N% above your usual pace" (`alert: true`);
  - otherwise: "Every category is close to your usual pace";
  - `usualByCatToday` is `null` (no history): "Your first month with Tally". An empty object `{}` (history, but nothing spent by this day) is not first month and falls through to "Every category is close...".

- [ ] **Step 1:** Write the failing tests:
  - `headlineFinding` with food spent ₹3,543 vs usual ₹1,372 → "Spending on Food delivery is running 158% above your usual pace".
  - With no usual → "Your first month with Tally".
  - `dailyTotals` returns exactly `days` entries ending at `endDate`, filling gaps with 0.
- [ ] **Step 2:** `npm test -- tests/money/insights`. Expected: FAIL.
- [ ] **Step 3:** Implement the functions and the page, in the mockup's layout:
  - red headline block (span 12);
  - heatmap over the last 13 weeks (span 6). Tapping a day shows its transactions below via `?day=`;
  - category bars: spent, budget and a usual-by-today tick (span 6);
  - money in vs out for the last 6 months (span 4);
  - top merchants (span 4);
  - last month in short (ink block, span 4): spent, biggest day, most visited, % logged automatically.
- [ ] **Step 4:** `npm test -- tests/money/insights`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: insights screen`.

---

### Task 9: Budgets screen

**Files:**
- Create: `src/app/(app)/budgets/page.tsx`
- Modify: `src/lib/data/budgets.ts`, `src/app/(app)/actions.ts`
- Test: `tests/db/budgets.test.ts`

**Interfaces:**
- Produces:
  ```ts
  setBudget(sb, categoryId: string, monthlyPaise: number): Promise<void>
  suggestedBudgets(usualMonthlyByCategory: Record<string, number> | null): Record<string, number> // usual × 1.05 rounded to nearest ₹500, min ₹500; {} when null
  ```

- [ ] **Step 1:** Write the failing tests:
  - `setBudget(food, 400000)`, then `listBudgets` → food 400000.
  - Setting it again updates the row instead of duplicating it.
  - `suggestedBudgets({food: 381000})` → `{food: 400000}`.
  - `suggestedBudgets(null)` → `{}`.
- [ ] **Step 2:** `npm test -- tests/db/budgets`. Expected: FAIL.
- [ ] **Step 3:** Implement the functions and the page.
  - **Header (ink block):** total budget and the category count.
  - **One block per spend category:** editable rupee input that saves on blur or enter, meter, spent so far, left/over, and usual by today.
  - **Suggestions:** when the user has no budgets but has history, offer "Use suggested budgets" to fill them in one tap.
  - A link to manage categories.
- [ ] **Step 4:** `npm test -- tests/db/budgets`. Expected: PASS. Then check manually that changing a budget updates safe to spend on Home.
- [ ] **Step 5:** Commit: `feat: budgets screen`.

---

### Task 10: Sample data and final check

**Files:**
- Create: `scripts/seed-sample.ts`
- Modify: `package.json` (add `"seed:sample": "tsx scripts/seed-sample.ts"`), `tests/e2e/smoke.spec.ts`

**Interfaces:**
- Consumes: service-role key, tables from Task 3.
- Produces: the user `demo@tally.test`, with 1 Jul to today of sample data generated the same way as the mockup's generator:
  - seeded random merchants and amounts per category;
  - monthly salary as income;
  - bills on fixed days;
  - a few transfers and one refunded purchase, so the exclusion rules are visible;
  - budgets from `suggestedBudgets`.

  The script is idempotent: it deletes and recreates the demo user.

- [ ] **Step 1:** Add a Playwright case: sign in as the demo user and visit Home, Insights and Budgets. Each must show a number in its main block, with no "NaN" anywhere, at 375px and 1280px widths.
- [ ] **Step 2:** `npm run seed:sample && npx playwright test`. Expected: the new case FAILS before the script exists, and PASSES after Step 3.
- [ ] **Step 3:** Implement the script.
- [ ] **Step 4:** Run `npm test && npx playwright test && npm run build`. Expected: all pass, and the build completes with no type errors.
- [ ] **Step 5:** Commit: `feat: sample data seed`.

---

## Self-review notes

- Spec coverage for Stage 1 is listed below. Everything else in the spec is assigned to Stages 2–4 in the table at the top.

  | Spec section | Covered by |
  |---|---|
  | §6.4 quick add | Task 5 |
  | §6.6 budgets and safe to spend | Tasks 2 and 9 |
  | §6.7 Home, Insights, Budgets, transaction detail, phone/laptop navigation | Tasks 4, 6, 7, 8 |
  | §6.3 step 5 (merchant rules, user categories) | Tasks 3 and 7 |
  | §6.3 steps 7–8 (refund and transfer exclusion in maths) | Task 2 |
  | §6.8 data model (core tables) | Task 3 |
  | §6.9 privacy (RLS) | Task 3 |

- Offline quick add (spec §6.4) is deferred: Stage 1 is online-only. Revisit in Stage 4 with a service worker, if the owner wants it.

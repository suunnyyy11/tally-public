# Tally Stages 2–3 (Gmail, Subscriptions, Suggestions, Bell, History) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything in the spec except going live: Google sign-in + Gmail connection with weekly reconnect, the email → transaction pipeline (clean, extract with Haiku 5.5, dedup, refunds/cashback, transfers, categorise, flag), subscriptions, suggestions, the notification bell, and the History tab with weekly/monthly recaps.

**Architecture:** Every outside service sits behind a small interface with a real implementation and a fake: `GmailSource` (Gmail REST over `fetch`), `Extractor` (Claude Haiku 5.5 structured output), `RecapWriter` (Claude Sonnet 5.5). All decisions (what an email becomes, dedup, refunds, subscriptions, suggestions, recap numbers) are pure functions under `src/lib/ingest|subs|suggest|recap/`, unit-tested with a fixture set of real-looking Indian emails. Jobs (`syncUser`, `runDailyJobs`) run server-side with the service-role client, triggered by protected API routes; scheduling them is Stage 4.

**Tech Stack:** As Stage 1, plus `@anthropic-ai/sdk` and `zod` (structured outputs via `zodOutputFormat`), `node:crypto` AES-256-GCM for the Gmail refresh token. No googleapis package: Gmail and Google token endpoints via `fetch`.

**Spec:** `docs/superpowers/specs/2026-12-09-tally-design.md` (§6.2–6.7, 6.9). Builds on merged Stage 1 (`docs/superpowers/plans/2026-12-09-tally-stage-1-foundation.md`).

**Owner context:** No Google OAuth client and no Anthropic key exist yet. Everything must build, test and demo without them (fakes + fixture emails). Real calls are exercised only by `npm run eval:extract` and a real sign-in, which the owner does later.

## Global Constraints

- All Stage 1 Global Constraints still hold (paise, IST dates, `countsAsSpending`, formatting, style, red only for alerts, quick add < 5 s).
- Models: extraction `claude-haiku-5-5`; recap wording `claude-sonnet-5-5`. Exact ids, no others.
- Haiku request: `client.messages.parse({ model: "claude-haiku-5-5", max_tokens: 1024, thinking: { type: "disabled" }, output_config: { effort: "low", format: zodOutputFormat(ExtractionSchema) }, system, messages })`. `stop_reason === "refusal"` or `parsed_output === null` → email status `failed`, never a transaction.
- **AI never invents numbers:** amounts in the app come from the extraction's `amount_rupees` only after validation; recap/suggestion figures are computed in code; Sonnet only writes one sentence around figures it is given, and its output is rejected (template used instead) if it contains any number not in the input.
- **AI never creates categories:** an extracted category not exactly (case-insensitively) one of the user's category names → Other + `needs_check`.
- Gmail scope `https://www.googleapis.com/auth/gmail.readonly` only. Refresh token stored encrypted (`v1:<iv b64>:<tag b64>:<ciphertext b64>`, AES-256-GCM, key `TALLY_TOKEN_KEY` = 32 bytes base64), server-side only, never selected by any RLS-visible query.
- First sync covers the last **90 days**; later syncs fetch from `last_synced_at − 2 days`; already-processed Gmail ids are never re-read.
- Stored per email: Gmail id, sender, subject, received date, excerpt ≤ **300 chars**, status (`transaction` | `skipped` | `failed` | `hint`). Never the full body.
- Dedup: same amount, dates within **±2 days**, merchant keys match → one transaction with both emails linked. Same amount ±2 days but merchant differs, or more than one candidate → new row with `needs_check = true`.
- Refund full → original `status = 'refunded'` (stays visible, struck through, refund linked). Partial → original `counted_paise −= refund`. Unmatched refund → standalone `kind = 'refund'` row, `needs_check`, counts nowhere.
- Cashback with matching `order_ref` reduces that purchase's `counted_paise` (floor 0). Untied cashback → `kind = 'cashback'` row that reduces that month's **total** spent (not any category), floored at ₹0.
- Transfers (card bill payments, own-account transfers, wallet top-ups) → `kind = 'transfer'`. UPI to a person → `spend` in **People**. Any spend can be marked "Just a transfer".
- Subscriptions: recurring = same merchant key, amounts within **±10%**, gaps **26–35 days** (monthly) or **350–380 days** (yearly), **≥ 2** occurrences; or an email extraction with `recurring: true`/`subscription_renewal`.
- Notifications: at most **one suggestion-type notification per day**; renewals (≤ 3 days), trial converting, Gmail disconnected and recap-ready are exempt. Each has a `dedupe_key` so it is never created twice.
- Tabs: Home `/`, Insights `/insights`, Subscriptions `/subscriptions`, Budgets `/budgets`, History `/history` (five).
- Copy: Gmail disconnected block reads "Gmail disconnected" with button "Reconnect (5 seconds)". Yearly subscription line: "₹18,564 a year on subscriptions" format.
- Env vars added to `.env.local.example`: `TALLY_TOKEN_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_GOOGLE_SIGNIN` (`"true"` shows the Google button), `CRON_SECRET`.

## Review Focus

1. **Same purchase, two emails, arriving in either order** (Swiggy receipt then HDFC alert, or the reverse; or a UPI quick add then a bank alert) → exactly one transaction; spent counts it once. → tests in Task 4.
2. **Refund arrives in a later month than the purchase** → the purchase's month drops by the refund; the refund month is unchanged. → test in Task 4.
3. **Gmail access expires mid-week** (`invalid_grant`) → sync stops cleanly, connection `expired`, nothing half-written, and the next sync after reconnect catches up from the old sync point with no duplicates. → test in Task 5.
4. **The AI returns nonsense** (amount 0, negative, ₹5 crore, date next year, category "Crypto", malformed/refusal) → no transaction with a wrong number; flagged or skipped. → test in Task 3.
5. **A user with no Gmail and no history** opens Subscriptions, History, the bell → empty states, no NaN/₹-0, no errors. → tests in Tasks 10, 12, 13.

---

## File structure (new)

```
tally/
  supabase/migrations/0003_gmail.sql          gmail_connections, processed_emails, transaction_emails, tx columns
  supabase/migrations/0004_sms.sql            sms_tokens, sms_pending, ingest_locks, transactions.upi_ref
  supabase/migrations/0005_engage.sql         subscriptions, notifications, recaps
  scripts/sync-sample.ts                      runs fixture emails through the real pipeline for demo@tally.test
  scripts/eval-extract.ts                     real Haiku over fixtures, prints accuracy (needs ANTHROPIC_API_KEY)
  src/lib/crypto/token.ts                     encryptToken, decryptToken
  src/lib/ingest/types.ts                     RawEmail, Extraction, IngestAction
  src/lib/ingest/query.ts                     gmailQuery
  src/lib/ingest/clean.ts                     htmlToText, cleanBody, excerpt
  src/lib/ingest/gmail.ts                     GmailSource, GmailAuthError, parseGmailMessage, googleGmailSource
  src/lib/ingest/extract.ts                   ExtractionSchema, Extractor, claudeExtractor, validateExtraction
  src/lib/ingest/plan.ts                      planIngest (pure decision)
  src/lib/ingest/sync.ts                      syncUser (applies plans to DB)
  src/lib/data/gmail.ts                       connection read/write
  src/lib/subs/detect.ts                      detectSubscriptions, yearlyTotal, overlaps
  src/lib/suggest/rules.ts                    buildSuggestions
  src/lib/recap/build.ts                      weeklyRecap, monthlyRecap
  src/lib/recap/writer.ts                     RecapWriter, claudeRecapWriter, templateWriter, numbersAllowed
  src/lib/jobs/daily.ts                       runDailyJobs
  src/lib/data/{subscriptions,notifications,recaps,search}.ts
  src/app/api/sync/route.ts, src/app/api/cron/sync/route.ts, src/app/api/cron/daily/route.ts
  src/app/(app)/settings/page.tsx, subscriptions/page.tsx, history/page.tsx, history/[id]/page.tsx, notifications/page.tsx
  src/components/{GmailBlock,Bell,SubscriptionTile,SuggestionCard,RecapCard,SearchBox}.tsx
  tests/fixtures/emails/*.json                ~16 emails, each { raw: RawEmail, expected: Extraction }
  tests/ingest/*.test.ts, tests/subs/*.test.ts, tests/suggest/*.test.ts, tests/recap/*.test.ts
  tests/db/{gmail,sync,engage}.test.ts
```

---

### Task 1: Schema for Gmail data + token crypto

**Files:** Create `supabase/migrations/0003_gmail.sql`, `src/lib/crypto/token.ts`, `src/lib/data/gmail.ts`; modify `src/lib/money/types.ts`, `src/lib/data/transactions.ts` (COLUMNS/toTx), `.env.local.example`. Test: `tests/ingest/token.test.ts`, `tests/db/gmail.test.ts`.

**Interfaces:**
- Produces tables:
  - `gmail_connections(user_id pk → auth.users cascade, refresh_token_enc text not null, status text check in ('connected','expired','disconnected'), email text, connected_at timestamptz, last_synced_at timestamptz null)`. RLS: user may **select** only `user_id, status, email, connected_at, last_synced_at` → implement as a view `gmail_connection_status` (security_invoker) over the table, and **no** policies on the table itself for `authenticated` (service role only).
  - `processed_emails(id uuid pk, user_id, gmail_id text, sender text, subject text, received_on date, excerpt text, status text check in ('transaction','skipped','failed','hint'), hint jsonb null, created_at; unique(user_id, gmail_id))`. RLS select-own; writes by service role.
  - `transaction_emails(user_id, transaction_id → transactions on delete cascade, email_id → processed_emails on delete cascade, primary key (transaction_id, email_id))`. RLS select-own.
  - `transactions` gains `refund_of uuid null references transactions(id) on delete set null`, `order_ref text null`, `confidence text null check in ('high','medium','low')`.
- `Tx` gains optional `refundOf: string | null`, `orderRef: string | null`. Existing callers unchanged.
- `encryptToken(plain: string, keyB64: string): string`; `decryptToken(enc: string, keyB64: string): string` (throws on tamper / wrong key / key not 32 bytes).
- `src/lib/data/gmail.ts`: `saveGmailConnection(admin, userId, refreshToken, email)` (upsert, status connected, encrypts with `process.env.TALLY_TOKEN_KEY`), `getGmailStatus(sb): Promise<{status, email, lastSyncedAt} | null>` (via view), `loadRefreshToken(admin, userId): Promise<string | null>`, `setGmailStatus(admin, userId, status)`, `markSynced(admin, userId, at: string)`, `disconnectGmail(admin, userId)` (deletes the row).

- [ ] **Step 1: Failing tests.** token: round-trip; two encryptions of the same text differ; tampered ciphertext throws; 16-byte key throws. db: user A cannot select `gmail_connections` at all (empty/permission error) but sees own row in `gmail_connection_status` without any token column; user B sees nothing of A's; A can select own `processed_emails` and not B's; `authenticated` insert into `processed_emails` is rejected.
- [ ] **Step 2:** Run `npx vitest run tests/ingest/token tests/db/gmail` → FAIL.
- [ ] **Step 3:** Write the migration, crypto and data module. `npx supabase db reset`.
- [ ] **Step 4:** Tests pass; full `npm test` still green.
- [ ] **Step 5:** Commit `feat: gmail schema and encrypted token storage`.

### Task 2: Fixture emails, Gmail query, cleaning, Gmail message parsing

**Files:** Create `tests/fixtures/emails/*.json`, `src/lib/ingest/{types,query,clean,gmail}.ts`. Test: `tests/ingest/{query,clean,gmail}.test.ts`.

**Interfaces:**
- `type RawEmail = { gmailId: string; from: string; subject: string; date: string /* IST YYYY-MM-DD */; text: string; html: string | null }`.
- `gmailQuery(afterDate: string): string` → `after:YYYY/MM/DD ({from:… from:…} OR subject:(debited OR credited OR spent OR receipt OR invoice OR order OR payment OR refund OR cashback OR subscription OR renew OR renewal OR trial))`, with sender domains: hdfcbank.net, icicibank.com, axisbank.com, sbi.co.in, kotak.com, idfcfirstbank.com, yesbank.in, federalbank.co.in, paytm.com, phonepe.com, amazonpay.in, swiggy.in, zomato.com, zeptonow.com, blinkit.com, bigbasket.com, flipkart.com, amazon.in, myntra.com, uber.com, olacabs.com, rapido.bike, netflix.com, spotify.com, apple.com, google.com, hotstar.com, irctc.co.in, makemytrip.com.
- `htmlToText(html: string): string` (drop `<style>/<script>`, block tags → newlines, decode `&amp; &nbsp; &#8377; &lt; &gt; &quot;`, collapse whitespace). `cleanBody(email: RawEmail): string` → text (or htmlToText(html) when text is empty), footer lines dropped (lines from the first matching /unsubscribe|this is a system.generated|do not reply|privacy policy/i onward), capped at **4000** chars. `excerpt(body: string): string` → first **300** chars of cleaned body.
- `class GmailAuthError extends Error`. `interface GmailSource { listIds(query: string): Promise<string[]>; get(id: string): Promise<RawEmail> }`. `parseGmailMessage(json: unknown): RawEmail` (Gmail `format=full` payload: headers From/Subject/Date → IST date via `toISTDate`; walk parts, base64url-decode `text/plain` and `text/html`). `googleGmailSource(refreshToken: string): GmailSource` → token from `https://oauth2.googleapis.com/token` (`grant_type=refresh_token`, `GOOGLE_CLIENT_ID/SECRET`); `invalid_grant` or 401 → `GmailAuthError`; list paginates `users/me/messages?q=&maxResults=100&pageToken=` (cap 500 ids/run); get `users/me/messages/{id}?format=full`.
- Fixtures (each file `{ "raw": RawEmail, "expected": Extraction }`, Extraction shape from Task 3): HDFC card debit Swiggy; Swiggy order receipt (same order, same amount, next day); ICICI UPI debit to a person ("VPA rahul@okaxis"); Zepto order receipt; Amazon order + later Amazon full refund; Myntra order + partial refund; Paytm cashback on order id; untied "₹50 cashback credited" ; credit-card bill payment (transfer); salary credit; Netflix renewal; Spotify trial ending reminder; a newsletter (not money); OTP email (not money); Uber trip receipt; Hotstar renewal. Real-looking Indian formats; fake names/last4.

- [ ] **Step 1: Failing tests:** query contains `after:2026/09/11` for `"2026-09-11"` and `from:hdfcbank.net`; htmlToText turns `<p>Rs.&nbsp;1,299</p><style>x</style>` into `Rs. 1,299`; `&#8377;` → `₹`; cleanBody drops everything from "To unsubscribe" down; caps at 4000; excerpt ≤ 300; parseGmailMessage on a recorded payload (inline JSON fixture with base64url parts) returns subject, from, IST date (a `Date` header of `Tue, 9 Dec 2026 20:00:00 +0000` → `2026-12-10`), and decoded text; googleGmailSource maps a mocked `fetch` 400 `{"error":"invalid_grant"}` to `GmailAuthError` (stub global fetch).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Pass. **Step 5:** Commit `feat: gmail query, cleaning, message parsing, fixture emails`.

### Task 3: Extractor (Haiku 5.5) + validation

**Files:** Create `src/lib/ingest/extract.ts`, `scripts/eval-extract.ts`; add deps `@anthropic-ai/sdk`, `zod`; script `"eval:extract": "tsx scripts/eval-extract.ts"`. Test: `tests/ingest/extract.test.ts`.

**Interfaces:**
- `ExtractionSchema` (zod, every field required, nullable where noted): `is_money_event: boolean; kind: 'debit'|'credit'|'refund'|'cashback'|'receipt'|'invoice'|'subscription_renewal'|'trial_start'|'renewal_reminder'|'transfer'|'none'; amount_rupees: number|null; date: string|null (YYYY-MM-DD); merchant: string|null; category: string|null; payment_method: string|null; last4: string|null; order_ref: string|null; to_person: boolean; recurring: boolean; cycle: 'monthly'|'yearly'|'none'; next_renewal: string|null; trial_ends: string|null; confidence: 'high'|'medium'|'low'`. `type Extraction = z.infer<…>`.
- `interface Extractor { extract(email: RawEmail, body: string, categoryNames: string[]): Promise<Extraction | null> }` (null = failed/refused).
- `claudeExtractor(client: Anthropic): Extractor` — request exactly as Global Constraints; system prompt tells it: Indian bank/merchant emails, rupees, choose `category` only from the given list or null, `to_person` for UPI/IMPS to an individual, card bill payments/own-account/wallet top-ups are `transfer`, marketing/OTP/newsletters are `none`.
- `fixtureExtractor(byGmailId: Record<string, Extraction>): Extractor` (tests + sync-sample).
- `type Validated = { ok: true; amountPaise: number; date: string; merchant: string; categoryName: string | null; needsCheck: boolean; reasons: string[] } | { ok: false; reason: string }`.
- `validateExtraction(x: Extraction, email: RawEmail, categoryNames: string[]): Validated` — reject (`ok:false`) when amount null/≤0/> ₹1,00,00,000 (1 crore) or non-finite; amount rounded to paise; date null → email date; date > email date + 1 day or < email date − 120 days → email date + `needsCheck`; category not in list (case-insensitive) → `categoryName: null` + `needsCheck`; confidence `low` → `needsCheck`; merchant null/blank → `"Unknown"` + `needsCheck`.
- `scripts/eval-extract.ts`: loads fixtures, runs `claudeExtractor(new Anthropic())`, prints per-email match on kind/amount/merchantKey/category and a total; exits 1 if `ANTHROPIC_API_KEY` is unset with a clear message.

- [ ] **Step 1: Failing tests (Review Focus 4):** valid fixture → ok with paise `129900` for 1299; amount 0, −50, 50000000 (5 crore), null → `ok:false`; date `2027-06-01` on a 2026-12-09 email → email date + needsCheck; category "Crypto" → null + needsCheck; category "food DELIVERY" → "Food delivery"; confidence low → needsCheck. claudeExtractor with a stub client whose `messages.parse` returns `{ stop_reason: "refusal", parsed_output: null }` → `null`; with a valid parsed_output → that object; and the stub records `model === "claude-haiku-5-5"` and `output_config.effort === "low"`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat: haiku extractor with validation and eval script`.

### Task 4: Ingest planning (dedup, refunds, cashback, transfers, categories) + money-core cashback

**Files:** Create `src/lib/ingest/plan.ts`; modify `src/lib/money/totals.ts`. Test: `tests/ingest/plan.test.ts`, `tests/money/totals.test.ts` (add cases).

**Interfaces:**
- Input: `planIngest(args: { x: Extraction; v: Validated & {ok:true}; email: RawEmail; existing: Tx[] /* user's txs within ±180 days */; ruleCategoryId: string | null; categories: Category[] }): IngestAction`.
- `type IngestAction =`
  - `{ type: 'skip' }` (kind none / not money)
  - `{ type: 'hint'; hint: { merchantKey; merchant; amountPaise; cycle; nextRenewal; trialEnds } }` (trial_start, renewal_reminder)
  - `{ type: 'insert'; row: NewTxRow }` (`NewTxRow` = DB column names: occurred_on, amount_paise, counted_paise, kind, status, merchant, merchant_key, category_id, source:'email', needs_check, order_ref, refund_of, confidence)
  - `{ type: 'link'; txId: string; mergeMerchant?: string }` (dedup hit; `mergeMerchant` when the existing merchant is blank/"Unknown")
  - `{ type: 'refund'; insert: NewTxRow; update: { id: string; status?: 'refunded'; counted_paise?: number } | null }`
- Rules: debit/receipt/invoice/subscription_renewal → spend; `to_person` → People category; credit → income (Income category); transfer → kind transfer, category Other, counted 0; category: `ruleCategoryId` → else AI name → else Other (needsCheck already set by validation). Dedup and refund/cashback rules exactly as Global Constraints; refund match: same merchant key and (`order_ref` equal when both present, else amount ≤ original counted), original date ≤ refund date, most recent first, exact-amount match preferred. Cashback with matched `order_ref` → `{type:'refund'}` whose insert row is kind `cashback` with `counted_paise 0`, plus update reducing original; untied cashback → insert kind `cashback`, counted = amount.
- `merchantKey` reuse from `src/lib/merchant.ts`; keys "match" when equal or one is a prefix of the other with length ≥ 4.
- totals: `spentInMonth` subtracts active `cashback` rows' `countedPaise` in that month, floored at 0. `spentByCategory` and `cumulativeByDay`… `cumulativeByDay` also subtracts (so pace = total), floored per day at 0. `countsAsSpending` unchanged.

- [ ] **Step 1: Failing tests (Review Focus 1, 2):** alert-then-receipt → second is `link`; receipt-then-alert → `link`; quick add ₹250 "Zepto" + bank alert ₹250 "ZEPTO MARKETPLACE" next day → `link`; same amount ±1 day but merchant "Uber" vs "Swiggy" → insert with needs_check; two candidates → insert with needs_check; Amazon full refund in January for a December order → refund action updating original `status:'refunded'` and inserting kind refund; spentInMonth(December) drops by the amount and January unchanged; Myntra partial ₹400 of ₹1,999 → counted 159900; unmatched refund → insert kind refund needs_check, spentInMonth unchanged; order-tied cashback ₹50 → original counted −5000; untied cashback ₹50 reduces month total by 5000 but no category; card bill → transfer; UPI to person → People; merchant rule beats AI category; newsletter → skip; trial reminder → hint.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat: ingest planning with dedup, refunds, cashback, transfers`.

### Task 5: Sync job

**Files:** Create `src/lib/ingest/sync.ts`, `src/lib/supabase/admin.ts` (`createAdminSupabase()` with service role; throws if env missing). Test: `tests/db/sync.test.ts`.

**Interfaces:**
- `syncUser(deps: { admin: SupabaseClient; userId: string; gmail: GmailSource; extractor: Extractor; today: string; nowIso: string }): Promise<{ status: 'ok' | 'expired'; processed: number; added: number; linked: number; flagged: number }>`.
- Steps: read connection (`last_synced_at`) → `after` = today − 90 days if null else (last_synced date − 2 days) → `listIds(gmailQuery(after))` → drop ids already in `processed_emails` → for each (oldest first): `get`, `cleanBody`, `extractor.extract`, `validateExtraction`, load existing txs ±180 days (once per run, kept updated in memory), `categoryForMerchant`-equivalent lookup through `merchant_rules`, `planIngest`, apply (insert/update rows, insert `processed_emails` with excerpt and status, insert `transaction_emails` link). Each email is applied in one RPC-free sequence; if any write for an email fails, that email's `processed_emails` row is not written so it retries next time. After all: `markSynced(nowIso)`.
- `GmailAuthError` at any point → `setGmailStatus('expired')`, return `{status:'expired'}` **without** updating `last_synced_at` (Review Focus 3). Emails fully processed before the error stay processed.
- Extractor returns null → processed status `failed` (not retried automatically).

- [ ] **Step 1: Failing tests (local Supabase, fake GmailSource over fixtures, fixtureExtractor):** first sync of all fixtures for a fresh user → expected counts (Swiggy alert+receipt = 1 tx with 2 linked emails; Amazon order refunded; newsletter and OTP skipped; Netflix as spend in Subscriptions or via rule); running sync again → `processed: 0`, no new rows; a GmailSource that throws `GmailAuthError` on the 3rd `get` → status expired, 2 emails processed, `last_synced_at` unchanged; then a working source with the full set → remaining processed, no duplicates; `excerpt` length ≤ 300 for all rows; no `processed_emails` column contains a full body longer than 300.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat: gmail sync job`.

### Task 6: Google sign-in, connect/reconnect, sync routes, settings + delete account

**Files:** Modify `src/app/login/page.tsx`, `src/app/login/actions.ts`, `src/app/auth/callback/route.ts`, `supabase/config.jsonc` (google provider `enabled = env(NEXT_PUBLIC_GOOGLE_SIGNIN)`-equivalent, client id/secret from env), `src/middleware.ts` (allow `/api/cron/*` unauthenticated so the route checks its own secret). Create `src/app/api/sync/route.ts`, `src/app/api/cron/sync/route.ts`, `src/app/(app)/settings/page.tsx`, settings actions in `src/app/(app)/actions.ts`, `scripts/sync-sample.ts` (`"sync:sample"`). Test: `tests/ingest/routes.test.ts` (route handlers called directly), e2e in Task 14.

**Interfaces:**
- `signInWithGoogleAction()` → `supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: <origin>/auth/callback?gmail=1, scopes: 'https://www.googleapis.com/auth/gmail.readonly', queryParams: { access_type: 'offline', prompt: 'consent' } } })` then redirect to `data.url`. Button "Continue with Google" shown only when `process.env.NEXT_PUBLIC_GOOGLE_SIGNIN === "true"`; email-link login stays (local dev + demo).
- Callback: after `exchangeCodeForSession`, if `data.session.provider_refresh_token` present → `saveGmailConnection(admin, user.id, token, user.email)`; if `gmail=1` but no refresh token → redirect `/settings?gmail=missing`.
- Login page shows the privacy note (spec §6.2 last bullet): "Tally reads money-related emails only (bank alerts, receipts, invoices, subscriptions). It keeps the amount, merchant, date and a short excerpt, never the full email. Email text is sent to an AI service (Anthropic's Claude) to be read."
- `POST /api/sync` (signed-in user): runs `syncUser` with `googleGmailSource(loadRefreshToken)` and `claudeExtractor`; 409 `{error:"not_connected"}` when no connection; returns the result JSON.
- `POST /api/cron/sync`: requires `Authorization: Bearer ${CRON_SECRET}` (401 otherwise, and 401 when `CRON_SECRET` is unset); runs `syncUser` for every `connected` user, sequentially, collecting per-user results; one user's failure doesn't stop others.
- Settings page: Gmail status (connected as email, last synced "10 Dec, 14:05" IST / expired / not connected), buttons Sync now, Reconnect / Connect Gmail (Google sign-in action), Disconnect; "Delete account" requiring typing `delete` → `admin.auth.admin.deleteUser(id)` → sign out → `/login`. Link to Settings from the top bar (gear text link "Settings").
- `scripts/sync-sample.ts`: local only (same host guard as seed-sample); ensures `demo@tally.test` has a fake connection row, runs `syncUser` with a fixture GmailSource (dates shifted so fixtures fall in the last 30 days) and `fixtureExtractor` — lets the owner see email-logged rows without keys.

- [ ] **Step 1: Failing tests:** cron route → 401 without header, 401 with wrong secret, 401 when env unset, 200 with right secret (fake sync injected via a module-level `setSyncDepsForTest`); `/api/sync` → 409 when not connected.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm run build` passes. **Step 5:** Commit `feat: google sign-in, gmail connect, sync routes, settings`.

### Task 7: Email-aware UI (Home Gmail block, detail sheet, list markers)

**Files:** Create `src/components/GmailBlock.tsx`; modify `src/app/(app)/page.tsx`, `src/components/TxDetailSheet.tsx`, `src/components/TxList.tsx`, `src/lib/data/transactions.ts`, `src/app/(app)/actions.ts`, `globals.css`. Test: `tests/db/data.test.ts` (new data fns), e2e in Task 14.

**Interfaces:**
- `getTransactionEmails(sb, txId): Promise<{ sender: string; subject: string; date: string; excerpt: string }[]>`; `markTransfer(sb, txId)` (spend/refund → kind transfer, counted 0; rejects income); `confirmTransaction(sb, txId)` (needs_check false).
- Actions `markTransferAction(id)`, `confirmTxAction(id)` (same try/catch + `{ok,error}` shape as Stage 1 actions).
- Home: GmailBlock (span 12 when expired/not connected, otherwise omitted): expired → red-free alert style block "Gmail disconnected" + "Spending since <last sync date> may be missing." + button "Reconnect (5 seconds)" (Google sign-in action); never connected → "Connect Gmail to log spending automatically" + Connect. "% logged automatically" KPI adds footnote "may be incomplete" when expired.
- Detail sheet: source line "from email" lists each linked email (sender, subject, date, excerpt in a quoted block); refunded tx shows amount struck through + "Refunded" and the refund row link; `needs_check` shows "Tally isn't sure about this one" + "Looks right" button; spend shows "Just a transfer" button.
- TxList: refunded rows struck through; `needs_check` rows show a "check" marker (text "check", grey, never red).

- [ ] **Step 1: Failing db tests:** markTransfer turns a spend into transfer and it stops counting in spentInMonth; rejects income; confirmTransaction clears needs_check; getTransactionEmails returns linked emails only for own tx.
- [ ] **Step 2–4:** FAIL → implement → PASS; build passes. **Step 5:** Commit `feat: email sources, check flags, refunds and transfers in the UI`.

### Task 7b: UPI debit SMS forwarding (owner request, 2026-12-10)

Owner wants UPI debits that only arrive by SMS logged automatically, from iPhone (Shortcuts automation) and Android (an SMS-forwarder app). Only UPI debits; every other SMS is ignored.

**Files:** Create `supabase/migrations/0003b_sms.sql` (named `0003_1_sms.sql` if ordering needs it), `src/lib/ingest/sms.ts`, `src/app/api/ingest/sms/route.ts`; modify `src/app/(app)/settings/page.tsx`, actions, `src/middleware.ts` (exempt `/api/ingest/sms` from the session check; it authenticates by token). Test: `tests/ingest/sms.test.ts`, `tests/db/sms.test.ts`.

**Interfaces:**
- Table `sms_tokens(user_id pk → auth.users cascade, token_hash text unique not null, created_at)`; service role only (no grants to authenticated). Token = 32 random bytes base64url shown once; only its SHA-256 is stored.
- `processed_emails` reused for SMS: `gmail_id` = `sms:<sha256 of normalised text + received date>` (dedupe of re-forwarded texts), `sender` = `"SMS"`, subject = first 60 chars.
- `isUpiDebitSms(text: string): boolean` — true only when the text mentions UPI (UPI, VPA, UPI Ref, "@ok", "@ybl", "@paytm", "@upi" style handles) AND a debit word (debited, sent, paid, deducted, "Dr"), and NOT credit/refund/OTP/"will be debited"/mandate-registration/collect-request texts. Fixtures: 12 real-looking SMS from HDFC, ICICI, SBI, Axis, Kotak, PhonePe-style; 6 positives, 6 negatives (credit, OTP, autopay mandate created, collect request, failed txn "could not be processed", promo).
- `POST /api/ingest/sms` body `{ text: string, receivedAt?: string }` with header `Authorization: Bearer <token>` → 401 unknown token; 413 when text > 1000 chars; 200 `{ logged: false, reason: "not_upi_debit" }` when filtered; otherwise runs the same pipeline as one email (`RawEmail` with `from: "SMS"`, date = IST of receivedAt or now, text) through `claudeExtractor` (or the injected fake), `validateExtraction`, `planIngest` with the user's existing txs, and applies it with the same write path as sync (factor the per-email apply out of sync.ts into an exported `applyOne(...)` so both share it). Dedup means an SMS + the later bank email for the same payment end up one transaction. Rate limit: max 60 SMS per user per hour (count processed rows with sender SMS), else 429.
- Settings: "UPI SMS" block — "Create forwarding link" (shows the URL `<origin>/api/ingest/sms` and the token once, with copy buttons), "Turn off" (deletes token); short steps for iPhone (Shortcuts → Automation → Message → Message contains "UPI" → Run Immediately → Get Contents of URL, POST, JSON body text = Shortcut Input) and Android (any SMS forwarder app → webhook → filter "UPI" → POST JSON `{"text":"%text%"}` with the Authorization header).

- [ ] Step 1: Failing tests: isUpiDebitSms on all 12 fixtures; route 401 / 413 / filtered 200 / logged 200 with fake extractor; the same SMS forwarded twice → one transaction; SMS then matching HDFC email → one transaction with two sources; 61st SMS in an hour → 429; token stored only as hash.
- [ ] Step 2–4: FAIL → implement → PASS; build.
- [ ] Step 5: Commit `feat: forward UPI debit SMS into Tally`.

### Task 8: Engagement schema + subscription detection

**Files:** Create `supabase/migrations/0005_engage.sql`, `src/lib/subs/detect.ts`. Test: `tests/subs/detect.test.ts`, `tests/db/engage.test.ts`.

**Interfaces:**
- Tables (all RLS own, all `for all to authenticated` except notifications insert which is service role only):
  - `subscriptions(id, user_id, merchant_key, name, amount_paise, cycle check in ('monthly','yearly'), next_renewal date, last_charged_on date, previous_amount_paise bigint null, trial_ends_on date null, status check in ('detected','confirmed','dismissed'), unique(user_id, merchant_key))`.
  - `notifications(id, user_id, kind check in ('renewal','trial','price_rise','overlap','pace','budget80','budget100','unusual','double_charge','recap','gmail'), title, body, href text null, dedupe_key text, created_at, read_at null, dismissed_at null, unique(user_id, dedupe_key))`. Users may update `read_at`/`dismissed_at` of own rows only (column-level grant or policy + trigger rejecting other column changes).
  - `recaps(id, user_id, period check in ('week','month'), period_start date, period_end date, data jsonb, wording text, created_at, unique(user_id, period, period_start))`.
- `type DetectedSub = { merchantKey; name; amountPaise; cycle: 'monthly'|'yearly'; lastChargedOn; nextRenewal; previousAmountPaise: number | null; trialEndsOn: string | null }`.
- `detectSubscriptions(txs: Tx[], hints: Hint[], today: string): DetectedSub[]` (Global Constraints rule; next renewal = last + 1 month / 1 year, same day clamped to month end; price rise when last amount > previous by ≥ ₹1; hints with `trialEnds` create/annotate a sub; a hint with `subscription_renewal`-style `cycle` and one charge counts).
- `yearlyTotal(subs): number` (monthly × 12 + yearly; excludes dismissed). `overlapGroups(subs): string[][]` using fixed group `video: netflix, primevideo|amazonprime, hotstar|jiohotstar, sonyliv, zee5, jiocinema` and `music: spotify, youtubemusic|youtubepremium, applemusic, gaana, wynk` (match by merchantKey prefix); a group with ≥ 2 active subs is an overlap.
- `upsertDetected(admin, userId, detected)`: inserts new as `detected`; updates amount/dates of existing; never revives `dismissed`, never overwrites a `confirmed` sub's user-edited name/amount except `last_charged_on`/`next_renewal`/`previous_amount_paise`.

- [ ] **Step 1: Failing tests:** Netflix ₹649 on 5 Sep/5 Oct/5 Nov → monthly, next 5 Dec→ 5 Jan relative to today; one charge only → none; gaps 20 days → none; ₹199 then ₹249 → price rise previous 19900; yearly 12 Jan 2025 + 10 Jan 2026 → yearly; 31 Jan charge → next 28/29 Feb; amounts 649 vs 800 (>10%) → not grouped; yearlyTotal of ₹649 monthly + ₹1,499 yearly = 9287 rupees; Netflix+Hotstar → one video overlap group; db: dismissed sub stays dismissed after `upsertDetected`; user cannot insert notifications; user can set read_at on own notification but not change title.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat: subscription detection and engagement schema`.

### Task 9: Suggestion rules + recaps (pure) + recap writer

**Files:** Create `src/lib/suggest/rules.ts`, `src/lib/recap/build.ts`, `src/lib/recap/writer.ts`. Test: `tests/suggest/rules.test.ts`, `tests/recap/{build,writer}.test.ts`.

**Interfaces:**
- `type Suggestion = { kind: NotificationKind; dedupeKey: string; title: string; body: string; href: string | null; priority: number; exempt: boolean }`.
- `buildSuggestions(input: { today: string; txs: Tx[]; subs: SubRow[]; budgets: Budget[]; categories: Category[]; usualByCatToday: Record<string, number> | null }): Suggestion[]` — rules (priority high→low): renewal within 3 days (`renewal:<subId>:<nextRenewal>`, exempt) "Netflix renews in 2 days · ₹649"; trial converting within 3 days (exempt); budget100 (`budget100:<cat>:<YYYY-MM>`) "Food delivery is over budget"; double charge = same merchant key + same amount, two rows within 2 days, both email-sourced (`double:<id1>:<id2>`); unusual = amount ≥ 3× median of ≥ 3 earlier charges at that merchant (`unusual:<txId>`); budget80; pace = category spent ≥ 1.25× usual-by-today and ≥ ₹500 over (`pace:<cat>:<YYYY-MM>`), skipped when that category has a budget (budget rules cover it); price rise (`price:<subId>:<amount>`); overlap (`overlap:<group>:<sorted keys>`). All text templated; figures via `formatINR`. No generic advice copy.
- `pickNotifications(sugs: Suggestion[], alreadySentTodayNonExempt: number): Suggestion[]` → all exempt + at most `1 − alreadySent` highest-priority non-exempt.
- `type RecapData = { period: 'week'|'month'; start; end; totalPaise; usualPaise: number | null; top: { categoryId; name; paise }[] /* 3 */; standout: { kind: 'biggest'|'category_up'|'quiet'; text: string } ; renewed: { name; paise }[]; txCount: number; highlights?: string[] }`.
- `weeklyRecap(txs, categories, subs, weekStart /* Monday */, usualWeekPaise): RecapData` (Mon–Sun); `monthlyRecap(txs, categories, subs, month, usualMonthPaise): RecapData` with `highlights` (e.g. "Busiest day: Sat 14 Nov · ₹4,210", "Top merchant: Swiggy · 11 orders"). Standout = largest single spend unless a category ran ≥ 25% above usual.
- `interface RecapWriter { write(data: RecapData): Promise<string> }`; `templateWriter` (deterministic sentence from data); `claudeRecapWriter(client)` → `client.messages.create({ model: "claude-sonnet-5-5", max_tokens: 300, output_config: { effort: "low" }, system: "...one friendly sentence, no advice, use only these figures...", messages:[{role:'user', content: JSON of data}] })`; result passes `numbersAllowed(text, data)` (every digit run in the output, ignoring commas, must appear in the formatted figures of the input) else falls back to `templateWriter`; any API error → template.

- [ ] **Step 1: Failing tests:** each rule fires on a minimal fixture and not on a near-miss (2.9× not unusual; 1.2× pace not flagged; renewal in 4 days not flagged); dedupe keys stable across two runs; pickNotifications with 4 non-exempt + 1 renewal and 0 sent → 2 items; with 1 already sent → 1 (the renewal); weeklyRecap of an empty week → totalPaise 0, top [], no NaN in any string; monthlyRecap highlights; numbersAllowed rejects "You spent ₹9,999" when ₹9,999 isn't in data and accepts "₹4,210"; claudeRecapWriter with stub returning invented number → template text; stub records model `claude-sonnet-5-5`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat: suggestion rules, recaps and recap writer`.

### Task 10: Subscriptions tab

**Files:** Create `src/app/(app)/subscriptions/page.tsx`, `src/components/SubscriptionTile.tsx`, `src/lib/data/subscriptions.ts`; modify `src/components/Nav.tsx` (five tabs in Global Constraints order), actions. Test: `tests/db/engage.test.ts` (data fns).

**Interfaces:**
- `listSubscriptions(sb): Promise<SubRow[]>` (excludes dismissed), `confirmSubscription(sb, id)`, `dismissSubscription(sb, id)`, `editSubscription(sb, id, { name?, amountPaise?, cycle?, nextRenewal? })` (validates amount via `parseAmountToPaise`, cycle enum, date `YYYY-MM-DD`).
- Page (bento): hero block "₹18,564 a year on subscriptions" (+ "₹1,547 a month"); "Upcoming renewals" block (next 30 days, nearest first); one SubscriptionTile per sub: name, price, cycle, next renewal, flags as small labels — "Price up from ₹199" , "Trial ends 12 Dec" (red, it's an alert), "Overlaps with Hotstar"; buttons Confirm (only when detected), Edit, Dismiss. Empty state: "No subscriptions found yet. Tally spots them after two charges from the same service, or from renewal emails." Tapping a sub's price → Home `?tx=` of its last charge.

- [ ] **Step 1: Failing db tests:** edit rejects amount "abc" and cycle "weekly"; dismiss hides from list; another user's id → no change.
- [ ] **Step 2–4:** FAIL → implement → PASS; build. **Step 5:** Commit `feat: subscriptions tab`.

### Task 11: Daily job + notifications data

**Files:** Create `src/lib/jobs/daily.ts`, `src/lib/data/notifications.ts`, `src/lib/data/recaps.ts`, `src/app/api/cron/daily/route.ts`. Test: `tests/db/daily.test.ts`.

**Interfaces:**
- `runDailyJobs(deps: { admin; userId; today: string; writer: RecapWriter }): Promise<{ subs: number; notified: number; recaps: number }>`: load txs (last 13 months) + hints (`processed_emails.status='hint'`), `detectSubscriptions` → `upsertDetected`; `buildSuggestions` → `pickNotifications` (count of today's non-exempt already created) → insert with `on conflict (user_id, dedupe_key) do nothing`; if Gmail status expired → notification kind `gmail` dedupe `gmail:expired:<connected_at>`, title "Gmail disconnected", href `/settings`; recaps: for the most recent completed week (Mon–Sun, available once that Sunday has arrived — i.e. `today` is Sunday or later) and the previous month (from the 1st), create missing rows with `writer.write`, plus notification kind `recap` ("Your weekly recap is ready", href `/history/<id>`).
- `listNotifications(sb, { limit })`, `unreadCount(sb)`, `markRead(sb, id)`, `markAllRead(sb)`, `dismissNotification(sb, id)`, `activeSuggestions(sb, limit)` (undismissed, kinds other than recap/gmail, newest first).
- `listRecaps(sb)`, `getRecap(sb, id)`.
- `POST /api/cron/daily` (Bearer `CRON_SECRET`, same rules as cron sync) runs `runDailyJobs` for every user (all users with any transaction), writer = `claudeRecapWriter` when `ANTHROPIC_API_KEY` set, else `templateWriter`.

- [ ] **Step 1: Failing tests:** running daily twice the same day creates no duplicate notifications or recaps; at most one non-exempt notification per day across two runs; a renewal tomorrow is notified even when the daily non-exempt slot is used; Sunday 13 Dec creates week 7–13 Dec recap; Wednesday 9 Dec creates week 30 Nov–6 Dec (not 7–13); 1 Dec creates November monthly recap; brand-new user → no rows, no errors (Review Focus 5).
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5:** Commit `feat: daily job for subscriptions, notifications and recaps`.

### Task 12: Bell, inbox, Home "Worth a look" and "Coming up"

**Files:** Create `src/components/Bell.tsx`, `src/components/SuggestionCard.tsx`, `src/app/(app)/notifications/page.tsx`, `src/app/api/notifications/unread/route.ts`; modify `src/app/(app)/layout.tsx`, `src/app/(app)/page.tsx`, actions. Test: e2e in Task 14; db test for actions' ownership.

**Interfaces:**
- Bell (top bar, right of nav): bell icon (inline SVG) + unread count badge (hidden at 0; "9+" above 9), links to `/notifications`. Client component polls `GET /api/notifications/unread` → `{ count, newest: { id, title } | null }` every 60 s while `document.visibilityState === 'visible'`; when count rises above the last seen value, shows a toast with `newest.title`.
- Inbox page: newest first; unread in ink, read in grey; each item tappable to `href` (marks read); "Mark all read"; per-item Dismiss. Empty: "Nothing new. Tally will tell you about renewals, budgets and anything unusual here."
- Home: "Worth a look" block (span 5) with up to 3 `activeSuggestions` as SuggestionCards (dismiss ×); hidden when none. "Coming up" block (span 7): renewals in the next 7 days from `listSubscriptions` ("Netflix · Fri 12 Dec · ₹649"); hidden when none. Positions per mockup (after KPIs, before recent transactions).

- [ ] **Step 1: Failing tests:** dismissing another user's notification is a no-op; unread route returns 401 when signed out and `{count:0,newest:null}` for a new user.
- [ ] **Step 2–4:** FAIL → implement → PASS; build. **Step 5:** Commit `feat: notification bell, inbox, worth-a-look and coming-up`.

### Task 13: History tab (recap archive, recap detail, search)

**Files:** Create `src/app/(app)/history/page.tsx`, `src/app/(app)/history/[id]/page.tsx`, `src/components/RecapCard.tsx`, `src/components/SearchBox.tsx`, `src/lib/data/search.ts`. Test: `tests/db/search.test.ts`.

**Interfaces:**
- `parseSearch(params: { q?; category?; from?; to? }): SearchFilter` (pure; `q` numeric like "649" or "₹1,299" → amount filter in paise, else merchant text; invalid dates dropped) and `searchTransactions(sb, filter, limit = 100): Promise<Tx[]>` (merchant `ilike %q%` escaped for `%`/`_`, amount equality, category id, date range; newest first).
- History page: SearchBox at top (text field + category select + from/to dates, GET form to `/history?q=…`); when any filter → results list (TxList) with count; otherwise recap archive newest first: weekly RecapCards ("Week of 7 Dec · ₹8,420 · 12% below usual" + top 3 + standout + renewed) and monthly cards ("November in short" with highlights). Empty: "Your first weekly recap arrives on Sunday."
- Recap detail `/history/[id]`: the card in full + that period's transactions (TxList with txHref to Home `?tx=`). Unknown/other user's id → `notFound()`.

- [ ] **Step 1: Failing tests:** parseSearch("₹1,299") → amount 129900; parseSearch("swi") → text; search "50%" escapes and matches only literal; category filter; date range inclusive; another user's rows never returned.
- [ ] **Step 2–4:** FAIL → implement → PASS; build. **Step 5:** Commit `feat: history tab with recaps and search`.

### Task 14: Demo data, e2e, README, owner checklist

**Files:** Modify `scripts/seed-sample.ts` (after seeding, run `sync-sample` logic and `runDailyJobs` with `templateWriter` for each of the last 5 Sundays/month starts so History and the bell have content; add recurring Netflix/Spotify/Hotstar charges), `tests/e2e/smoke.spec.ts`, `README.md`, `.env.local.example`.

- [ ] **Step 1:** e2e additions: demo user sees five tabs; Subscriptions shows the yearly total and a Netflix tile; bell shows a count and inbox lists items; History shows at least one weekly recap and its detail page lists transactions; search "swiggy" returns rows; a new user sees empty states on Subscriptions/History/inbox with no `NaN|Infinity|-₹0` (Review Focus 5); a detail sheet of an email transaction shows the excerpt; Settings shows "Not connected".
- [ ] **Step 2:** README: "Stage 2–3 setup" listing each env var, how to run `npm run sync:sample`, `npm run eval:extract`, and the cron routes with curl examples; "What the owner needs to do" checklist (Google Cloud project + OAuth client with redirect `http://127.0.0.1:54321/auth/v1/callback`, add test users, enable Gmail API, put ids in `.env.local`, set `NEXT_PUBLIC_GOOGLE_SIGNIN=true`; Anthropic key; generate `TALLY_TOKEN_KEY` and `CRON_SECRET` with the given `node -e` one-liners; run `eval:extract` once with their key).
- [ ] **Step 3:** `npm test`, `npx playwright test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` all pass.
- [ ] **Step 4:** Commit `feat: stage 2-3 demo data, e2e and setup docs`.

---

## Self-review notes

- Spec coverage: §6.2 (Tasks 1, 6, 7), §6.3 steps 1–8 (2–5, 7), §6.5 (8, 10), §6.6 suggestions + weekly recap (9, 11, 12, 13), §6.7 Subscriptions/bell/History/detail (7, 10, 12, 13), §6.9 (1, 6). Offline quick add stays online-only (Stage 1 ruling stands). pg_cron scheduling, hosted Supabase, Vercel, Google "test users" → Stage 4.
- Search box lives on History per §6.7.
- `Tx` gains only optional fields so Stage 1 code compiles unchanged.

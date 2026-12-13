# Tally — design

Date: 2026-12-09 · Status: approved by owner 2026-12-09
Mockup (look and feel, sample data): https://claude.ai/artifact/3MYp3yvw72LDzuCiCT9UbY

## 1. Intent

People don't log their spending because logging is tedious. Tally logs it for them: it reads the money-related emails already arriving in their Gmail (bank alerts, card alerts, order receipts, invoices, subscription mails), turns each into a transaction, and shows a dashboard good enough to open every day. A one-tap quick add covers what email misses (many UPI payments only arrive as SMS, plus cash).

On top of the data it tracks subscriptions automatically, tracks budgets, and sends short, useful suggestions.

**Who:** the owner first, then up to ~10–20 friends and family, each connecting their own Gmail and seeing only their own money. If everyone likes it, it may be published later. Build so that publishing isn't blocked, but don't pay for it now.

**Market:** India. Rupees only. Indian bank and merchant email formats first.

## 2. Goals

1. Zero-effort logging: most spending appears without typing (target: ≥75% of transactions read from email).
2. Quick add in under 5 seconds on a phone, for UPI and cash.
3. Automatic subscription tracking: detect recurring charges, renewal dates, free trials about to convert, price rises.
4. Per-category monthly budgets the user sets, with a daily "safe to spend" figure.
5. Suggestions that change behaviour (see §6.6).
6. A "crazy good" dashboard: the mockup is the reference for content and style.
7. Cost about ₹20–40 per user per month, all of it AI usage; hosting on free tiers.

## 3. Non-goals (for v1)

- Linking bank accounts directly (Account Aggregator, screen scraping).
- Reading SMS (possible later as an Android helper).
- Investments, net worth, loans, tax.
- Multiple currencies.
- Splitting expenses or shared/household accounts.
- Native iOS/Android apps or app-store presence.
- Public launch, Google's restricted-scope security audit, payments/pricing.
- Outgoing email (recaps) and push notifications.
- Generic financial advice and investment tips.

## 4. Anti-goals (failure even if it "works")

- **Confidently wrong numbers.** A duplicated or misread transaction shown as fact destroys trust. Every number must trace back to its source email or quick add, and uncertain reads are flagged for the user to confirm.
- **AI inventing numbers.** All figures in suggestions and recaps are computed by code. The AI only writes wording around numbers it is given.
- **Needing manual work to be useful.** If the user has to categorise everything, it failed.
- **Preachy or spammy.** No "try cooking at home!", no more than one notification a day outside renewals.
- **Hoarding inbox data.** Only money-related emails are fetched, and full bodies are not kept.

## 5. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Next.js web app installable on phone (PWA) + Supabase (auth, Postgres) + Gmail API + Claude, hosted on Vercel | Friends join with a link and Google sign-in; Google "testing" mode allows up to 100 users with no audit; same stack works if published. Email content passes through the Claude API. |
| B | Local-only script + localhost dashboard | Most private and fastest, but no phone quick add, friends can't use it, dead end for publishing. |
| C | Native mobile app | Android could read bank SMS (catches UPI), but much more work, Play Store restricts SMS permission, iOS can't read SMS at all. |

The owner picked A. SMS import can be added later as a small Android helper if UPI turns out to be most spending.

## 6. Decided design

### 6.1 Stack and hosting

- **App:** Next.js (App Router, TypeScript) as a PWA (installable, works on phone and laptop). Hosted on Vercel's free plan.
- **Backend:** Supabase free plan: Postgres, Auth (Google sign-in), Row Level Security on every table, Vault for secrets.
- **Scheduled jobs:** Supabase pg_cron (Vercel's free plan only allows daily crons). Jobs call the app's protected API routes or Supabase Edge Functions.
- **Email reading:** Gmail API, read-only scope, through the Google sign-in. The Google Cloud project stays in "testing" mode with friends added as test users (limit 100).
- **AI:** Claude Haiku 5.5 to extract transactions from emails (cheap, high volume). Claude Sonnet 5.5 to write the weekly recap and suggestion wording (low volume).
- **No outgoing email in v1 (owner's decision).** The recap lives in the app. Email recaps come later, once there's a domain to send from.

### 6.2 Accounts and Gmail connection

- Sign in with Google. One Tally account = one Gmail account in v1.
- Offline access is requested so syncing works while the user is away. The refresh token is stored encrypted, server-side only, never sent to the browser.
- **Weekly reconnect (owner's decision).** While the Google project stays in "testing" mode, Google expires Gmail access after 7 days. The owner accepts this for now, so the app must make reconnecting painless:
  - When access expires, sync pauses and Home shows a clear block: "Gmail disconnected, reconnect (5 seconds)". One tap re-runs Google sign-in.
  - On reconnect, sync catches up from the last sync point, so nothing spent during the gap is lost.
  - Quick add, the dashboard and budgets keep working while disconnected. The "% logged automatically" figure and the suggestion feed note when data may be incomplete.
  - Moving the project to "production" (unverified) later removes the weekly expiry with no code change. That's a setting in Google Cloud, done when the owner chooses.
- The user can disconnect Gmail and delete their account; deleting removes all their data.
- A plain-language note at sign-up says what is read (money-related emails only), what is kept, and that email text is sent to an AI service to be read.

### 6.3 Ingestion pipeline

1. **Fetch:** Gmail search limited to money-related mail (known bank and merchant senders plus keywords such as debited, credited, receipt, invoice, order, payment, subscription, renew, trial). First sync covers the last 3 months; afterwards incremental, every ~3 hours.
2. **Clean:** convert HTML to text, drop footers and boilerplate, cap length.
3. **Extract (Haiku 5.5, structured output):** whether it is a money event, and if so: kind (debit, credit/income, refund, receipt, invoice, subscription renewal, trial start, renewal reminder), amount, date, merchant, suggested category, payment method and card/account last 4 digits if present, recurring hint, and a confidence level. Non-money emails are recorded as skipped so they're never re-read.
4. **Deduplicate:** one purchase often produces both a merchant receipt and a bank alert. Records with the same amount, within ±2 days and a matching merchant are merged into one transaction with both sources linked. Ambiguous matches are flagged, not silently merged or doubled.
5. **Categorise:** the user's own merchant → category corrections win over the AI's guess. When a user changes a category, future transactions from that merchant follow it.
   - **Unknown merchants** (an app Tally has never seen) are created automatically from the email; no merchant list is needed. The search in step 1 relies on keywords as well as known senders, and the bank's debit alert names the merchant anyway, so a new app's spending is still caught.
   - The AI only ever assigns one of the user's **existing categories**. It never creates categories on its own. If it can't tell, the transaction goes to "Other" with a check flag.
   - Users can create, rename and delete their own categories and move merchants between them.
6. **Flag:** low-confidence reads and possible duplicate charges show a "check" marker in the UI.
7. **Refunds and cashback cancel the original spend (owner's decision).** A refund is matched to the purchase it reverses (same merchant, order id or amount, earlier date).
   - **Full refund:** the original purchase is marked *refunded* and drops out of every total, in the month it was spent. It isn't hard-deleted: it stays visible, struck through, with the refund email linked, so history still adds up.
   - **Partial refund:** the original's counted amount is reduced by the refund.
   - **Cashback tied to an order** (e.g. "₹50 cashback on order #123") reduces that purchase. Cashback not tied to any purchase reduces that month's spending as a single "Cashback" line.
   - If no original can be found (e.g. bought before the first sync), the refund appears as a flagged standalone credit for the user to match or dismiss.
8. **Transfers aren't spending (builder check decision).** Credit card bill payments, transfers between the user's own accounts, and wallet top-ups are tagged *transfer*. They're shown separately and excluded from spending, budgets and safe-to-spend. UPI payments to people count as spending under a "People" category, and the user can mark any one as "just a transfer" to exclude it.

What is stored per email: Gmail message id, sender, subject, date, and a short excerpt (enough for the "see source email" view). Full bodies are not stored.

### 6.4 Quick add

A red floating + button on every screen. Big amount field, category chips (last used first), optional note, Add. Undo for a few seconds after. Works offline on the phone and syncs when back online (builder may simplify to online-only if offline adds real complexity; tell the owner).

### 6.5 Subscriptions

- Detected from: emails the AI marks as subscription/renewal/trial, plus recurring charges from the same merchant at a similar amount and steady cadence (monthly or yearly, at least 2 occurrences).
- Each subscription shows price, cycle, next renewal date, and flags: price rise, trial converting soon, overlapping services (e.g. several streaming apps).
- The user can confirm, edit, or dismiss a detected subscription.
- Yearly total shown prominently ("₹18,564 a year on subscriptions").

### 6.6 Budgets and suggestions

**Budgets:** a monthly limit per category, set by the user (pre-filled near their usual spending once there's history). **Safe to spend today** = (total budget − spent this month) ÷ days left including today. Where a category has no budget, it's compared with the user's usual spending instead.

**Suggestions (v1):** rules in code produce the signal and numbers; wording is templated or written by Sonnet:
- Subscriptions: renewal in the next 3 days, trial converting, price rise, overlapping services.
- Pace: a category or the total running well ahead of usual or of budget for this point in the month.
- Unusual spends: a charge ≥3× that merchant's typical amount; identical charges close together (possible double charge).
- Budget thresholds: 80% and 100% of a category budget.
- Weekly recap every Sunday: total, top 3 categories, one thing that stood out. Shown as a recap block in the app.

Delivered as an in-app feed (dismissable cards). Recap emails and web push notifications are later additions.

### 6.7 Dashboard

The published mockup is the reference. Keep its content and style:

- **Style:** "Swiss timetable": white (near-black at night), black ink, one grey, signal red only for alerts and over-budget. Archivo font, big numerals. Every piece of information in its own rounded block (bento grid). Light and dark themes.
- **Home:** safe to spend today (hero number) with progress against budget and a usual-pace marker; chart of this month's cumulative spending against usual pace and the budget line; small blocks for days left, money in, % logged automatically; suggestion cards; renewals in the next 7 days; recent transactions grouped by day.
- **Insights:** headline stating the main finding; 13-week spending calendar (tap a day for its transactions); categories (spent, budget, usual by today); money in vs out by month; top merchants; last month's recap.
- **Subscriptions:** yearly total, upcoming renewals, a tile per subscription with flags.
- **Budgets:** a block per category with editable limit, bar, and left/over.
- **Notifications (in-app):** a bell in the top bar with an unread count. It opens an inbox with everything Tally wants to tell you: suggestions, renewals due, "your weekly recap is ready", "Gmail disconnected". Items can be marked read or dismissed. If the app is open when something new arrives, a short toast also shows.
- **History tab (fifth tab):** the recap archive, newest first.
  - A **weekly recap** card every Sunday: total spent vs usual, top 3 categories, the one thing that stood out, subscriptions that renewed.
  - A **monthly recap** at month end, in the style of the mockup's "November in short", plus a "Wrapped"-style highlight or two.
  - Tap any recap to see that week's or month's transactions.
  - A search box over all transactions (merchant, amount, category, date range).
- **Transaction detail:** amount, merchant, source (email excerpt or "quick add"), category picker that teaches the merchant rule.
- Phone: tabs at the bottom, quick-add button above them. Laptop: tabs at the top.
- Every number is tappable down to the transactions behind it.

### 6.8 Data model (outline)

Users and settings; Gmail connection (encrypted token, last sync point); processed emails (id, status, excerpt); transactions (amount, direction, date, merchant, category, source(s), confidence, flags); categories; merchant rules; budgets (per category per month, with a default); subscriptions; insights/suggestions (with dismissed state). Row Level Security so each user only ever reads their own rows.

### 6.9 Privacy and safety

- Read-only Gmail access; only money-related searches.
- Tokens encrypted; service keys never in the browser.
- Email text sent to the Claude API for extraction; this is disclosed to every user.
- Delete account = delete everything, including the stored token.

### 6.10 Cost envelope

Per user per month: ~₹10–20 extraction (Haiku 5.5, ~300 emails), ~₹15 recap/suggestions (Sonnet 5.5), one-time ~₹15–25 for the first 3-month sync. Hosting ₹0 at friends-and-family scale. Going public later would need paid hosting (~₹4,000/month) and Google's security audit.

## 7. Left to the builder

- Exact Gmail sender list and search query, prompt wording and extraction schema details.
- Chart and UI libraries, component structure, table and column names.
- How sync jobs are split (Edge Functions vs API routes) within the free-plan limits.
- Merchant name normalisation (e.g. "SWIGGY*BANGALORE" → Swiggy).
- Default category list (starting point: Food delivery, Groceries, Transport, Shopping, Going out, Bills, Subscriptions, Other, plus Income).
- Testing approach, including a set of real-looking sample emails to check extraction accuracy.

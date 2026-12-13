# Tally

A calm, dark-themed money tracker for India. Tally reads the bank, card and shopping emails already
in your Gmail and turns them into a running picture of where your money goes: what's safe to spend
today, how this month compares with your usual pace, and a clean monthly report.

<p>
  <img src="docs/screenshots/home.png" alt="Home: safe to spend today, spending against your usual pace, and money in" width="100%">
</p>

## What it does

- **Reads your money emails for you.** Alerts from HDFC, ICICI, SBI and Axis, plus Swiggy, Zomato, Uber, IRCTC,
  redBus, Apple and Amazon Pay emails, are read with fixed patterns; anything else goes to Claude Haiku.
  Tally keeps the amount, merchant, date and payment method, never the email itself.
- **Counts each purchase once.** A bank alert and the shop's receipt for the same spend are matched
  (±₹1, ±2 days). Refunds net to zero, and transfers between your own accounts aren't spending.
- **Safe to spend today.** Your budget left, spread over the days left in the month.
- **Your usual pace.** After a full month, Tally knows what you normally spend by each day and flags
  categories running ahead.
- **Monthly report.** Net vs gross spend, refunds, spending by category and payment method, top shops,
  and a CSV export.
- **Quick add** for cash and anything email misses, with one-tap Undo.
- **Paisa**, a small coin mascot who's happy, worried or upset depending on how the month is going.

## Screenshots

| Insights | Monthly report |
| --- | --- |
| <img src="docs/screenshots/insights.png" alt="Insights: a category running above usual pace, a 13-week heatmap and category bars against budget"> | <img src="docs/screenshots/report.png" alt="Report for November 2026: under budget, net and gross spend, and spend by category and payment method"> |

| Budgets | Sign in |
| --- | --- |
| <img src="docs/screenshots/budgets.png" alt="Budgets: monthly total and per-category budgets with spent so far"> | <img src="docs/screenshots/login.png" alt="Sign in to Tally"> |

On a phone:

<p>
  <img src="docs/screenshots/phone-home.png" alt="Home on a phone with the bottom tab bar" width="280">
  &nbsp;
  <img src="docs/screenshots/phone-quick-add.png" alt="Quick add sheet on a phone: amount, category chips and note" width="280">
</p>

All screenshots use the built-in sample account, not real data.

## Built with

- [Next.js 15](https://nextjs.org) (App Router) and TypeScript
- [Supabase](https://supabase.com): Postgres with row-level security, auth, and `pg_cron` for syncing
  every 15 minutes
- Gmail API (read-only) for money emails
- [Claude](https://www.anthropic.com/claude) Haiku 5.5 to read unfamiliar emails, Sonnet 5.5 for weekly recaps
- Vitest and Playwright for tests

Money is stored as integer paise and dates are in IST.

## Run it yourself

The app lives in [`tally/`](tally/). Setup is in [`tally/README.md`](tally/README.md), and deploying
to Vercel and Supabase is in [`tally/DEPLOY.md`](tally/DEPLOY.md). With Docker running:

```
cd tally
npm install
npm run db:start
npm run seed:sample   # sample account: demo@tally.test
npm run dev
```

Design notes and build plans are in [`docs/`](docs/).

## License

[MIT](LICENSE)

This repository is a public snapshot of a private working repository, refreshed from time to time.

# Tally Stage 4: Go-live readiness — Implementation Plan

> **For agentic workers:** Use the run-stage skill (subagent-driven). Steps use checkbox syntax.

**Goal:** Everything in the repo that a live friends-and-family beta needs, so that going live is only the owner's account setup and a deploy.

**Architecture:** Scheduled jobs move into Postgres (pg_cron + pg_net, secret read from Supabase Vault at run time). The live site can reach the owner's PC Ollama through a Cloudflare Tunnel guarded by a Cloudflare Access service token (extra request headers). A consent gate and a plain-language privacy page come before any Gmail or SMS connection. A production preflight script, a health route and security headers make a wrong deploy loud.

**Tech Stack:** Next.js 15, Supabase (Postgres 17, pg_cron, pg_net, Vault), vitest, Playwright. Code under `tally/`.

**Spec:** docs/superpowers/specs/2026-12-09-tally-design.md (§6.1 hosting and pg_cron, §6.9 privacy).

## Global Constraints

- No secret value is ever committed, logged, printed by a script, returned by a route, or stored in `cron.job.command`. Scripts print variable NAMES only.
- No paid API calls in tests or scripts. No deploy, push, or cloud account action by helpers.
- Schedules (UTC): sync `*/15 * * * *` (job name `tally-sync`); daily `40 15 * * *` = 21:10 IST, ten minutes after the 21:00 IST sync (job name `tally-daily`).
- Vault secret name: `tally_cron_secret`. Jobs POST `<app_url>/api/cron/sync` and `<app_url>/api/cron/daily` with `Authorization: Bearer <secret>`, timeout 290000 ms.
- `app_url` must be `https://` (only `http://localhost`/`http://127.0.0.1` allowed for local tests), no path, no trailing slash.
- `OLLAMA_HEADERS`: optional JSON object of string → string, server-only, at most 8 headers, names match `^[A-Za-z0-9-]{1,64}$`, values ≤ 512 chars, no CR/LF. A non-local `OLLAMA_BASE_URL` must be `https://`.
- `CONSENT_VERSION = "2026-12-10"`. Consent is required before: connecting Gmail, and creating an SMS forwarding link.
- Contact address on the privacy page comes from `NEXT_PUBLIC_CONTACT_EMAIL`; if unset the page says "the person who invited you". Never hard-code any email.
- Plain, friendly English copy; no legal jargon. Indian context (₹, IST).

## Review Focus

1. Cron secret visible in `cron.job` or job history → Task 2 test reads `cron.job.command` and asserts the secret is absent.
2. Gmail connected without consent via a hand-typed callback URL → Task 3 test on the OAuth callback route.
3. `OLLAMA_HEADERS` value leaking into an error, Settings, logs or `/api/health` → Task 1 and Task 4 tests.
4. `/api/health` exposing configuration (URLs, model names, provider keys) to anyone → Task 4 test asserts the exact body shape.
5. A production misconfig (http Supabase URL, short CRON_SECRET, missing Google keys, `TALLY_LLM=ollama` pointing at 127.0.0.1 on Vercel) passing the preflight → Task 4 tests.

---

### Task 1: Local AI over a secure tunnel

**Files:** Modify `src/lib/ai/config.ts`, `src/lib/ai/ollama.ts`, `src/lib/ai/status.ts`, `.env.local.example`, `README.md`. Tests in `tests/ai/`.

**Interfaces:** `llmConfig().ollama.headers: Record<string,string>` (empty object when unset). Every Ollama request (`/api/chat`, `/api/tags`) sends them.

- [ ] Failing tests: parse valid JSON headers; reject non-object, >8 headers, bad name, CR/LF in value, value >512 — each error message names the variable only, never a value; non-local `http://` base URL rejected; request body/headers of a fake fetch include the configured headers; status probe sends them; no error/Settings string contains a header value.
- [ ] Implement. README section "Use your PC's AI from the live site": install `cloudflared`, create a tunnel to `http://localhost:11434`, add a Cloudflare Access application with a service token, then set `OLLAMA_BASE_URL=https://<tunnel host>` and `OLLAMA_HEADERS={"CF-Access-Client-Id":"…","CF-Access-Client-Secret":"…"}` in Vercel. Note the PC must stay on and awake; Claude covers when it's off (if a key is set).
- [ ] Commit `feat: Ollama over a Cloudflare tunnel with Access headers`.

### Task 2: Scheduled jobs in Postgres

**Files:** Create `supabase/migrations/0008_schedule.sql`, `scripts/schedule-jobs.ts` (`npm run schedule:jobs`). Tests `tests/db/schedule.test.ts`.

**Interfaces:** SQL `public.tally_schedule_jobs(app_url text) returns void` and `public.tally_unschedule_jobs() returns void`: security definer, `search_path = ''`, execute revoked from public/anon/authenticated, granted to service_role. The job command reads the secret with a sub-select from `vault.decrypted_secrets` at run time.

- [ ] Failing tests (local Supabase): extensions present; calling twice leaves exactly two jobs with the exact names and schedules; `cron.job.command` contains the URL paths but not the secret value; bad `app_url` (http non-local, path, trailing slash, empty) raises; anon/authenticated calls refused; unschedule removes both.
- [ ] Script: reads `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `APP_URL`; upserts the vault secret (`vault.create_secret` / `vault.update_secret` via a service-role-only SQL helper in the same migration), then calls `tally_schedule_jobs`. Refuses a non-local Supabase unless `--prod` is passed; prints only names and "done".
- [ ] Commit `feat: pg_cron schedule for sync and daily jobs with the secret in Vault`.

### Task 3: Privacy page and consent gate

**Files:** Create migration `supabase/migrations/0009_consent.sql` (table `public.user_consents(user_id pk → auth.users on delete cascade, version text, consented_at timestamptz)`, RLS select/insert own), `src/app/privacy/page.tsx` (public), `src/app/(app)/consent/page.tsx`, `src/lib/consent.ts`. Modify Gmail connect action, `src/app/auth/callback/route.ts`, SMS token action, middleware public paths, Settings (link to privacy, "Your consent: given on <date>"), login page (privacy link). Tests: unit, db, e2e.

**Interfaces:** `CONSENT_VERSION`, `hasConsent(sb, userId): Promise<boolean>`, server action `giveConsent()`.

- [ ] Privacy page copy covers: what Tally reads (money emails only via read-only Gmail, forwarded UPI SMS); what it never does (send email, read other mail, sell data); where text goes (the AI that reads it: the owner's own computer, or Claude by Anthropic as backup — shown from config, worded for users); what is stored (transactions, a 300-character excerpt, encrypted Gmail token; queued SMS text until processed); how to stop (Disconnect Gmail, Delete account deletes everything); contact.
- [ ] Failing tests: connect Gmail and create SMS link redirect to `/consent?next=…` without consent; callback route refuses to save a token without consent (redirects to `/consent`); consent page records version and returns to a validated `next` (use `safeFrom`); a version bump requires consent again; delete account removes the consent row; `/privacy` works logged out.
- [ ] Commit `feat: privacy page and consent before connecting Gmail or SMS`.

### Task 4: Production preflight, health and headers

**Files:** Create `scripts/check-prod-env.ts` (`npm run check:prod-env`), `src/app/api/health/route.ts`, `vercel.json`, `DEPLOY.md`. Modify `next.config.ts`, middleware public paths. Tests `tests/deploy/`.

- [ ] Preflight checks (reads a given env file or process env; prints a pass/fail list of NAMES): Supabase URL https and not local; anon and service keys present and different; `TALLY_TOKEN_KEY` decodes to 32 bytes; `CRON_SECRET` ≥ 32 chars; Google ID/secret present when `NEXT_PUBLIC_GOOGLE_SIGNIN=true`; AI: resolved provider; if ollama/auto then `OLLAMA_BASE_URL` set, https, not localhost; `APP_URL` https. Exit 1 on any failure.
- [ ] `/api/health` GET → `{"ok":true,"db":true|false}` only, `Cache-Control: no-store`, no auth; never more fields.
- [ ] Security headers on all routes: `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
- [ ] `vercel.json`: region `bom1`.
- [ ] `DEPLOY.md`: numbered owner steps with exact click-paths — Supabase project (Mumbai), `npx supabase link` + `npx supabase db push`, Auth URL config (site URL + exact redirect), Google provider in Supabase, Google Cloud production redirect + test users, Vercel deploy via `npx vercel` (no GitHub needed) and env vars, run preflight, run `npm run schedule:jobs -- --prod`, open `/api/health`, first sign-in. Secrets typed into the dashboards, never into chat.
- [ ] Failing tests first for preflight cases (each Review Focus #5 case), health body shape and db-down → `db:false` with 503, headers present on a page and an API route.
- [ ] Commit `feat: production preflight, health check, security headers and deploy guide`.

Deferred (ruling): newest-first first sync — processing refunds before their originals needs reverse refund matching; follow-up.

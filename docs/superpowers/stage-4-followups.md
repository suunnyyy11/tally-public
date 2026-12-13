# Stage 4 (go-live readiness): follow-ups

Stage 4 adds:

- The live site can use the owner's own Ollama (gpt-oss:20b) through a Cloudflare tunnel.
- Supabase pg_cron runs the sync every 15 minutes and the daily job at 21:10 IST.
- A privacy page, with consent required before Gmail or SMS is connected.
- A production settings check (`npm run check:prod-env`) and an `/api/health` page.
- Security headers, with Vercel set to Mumbai (bom1).
- A step-by-step guide: `tally/DEPLOY.md`.

## What only the owner can do: going live

Follow `tally/DEPLOY.md` from step 1 to step 14. In short:

1. Create a Supabase project in Mumbai, then `npx supabase link` and `npx supabase db push`. This loads migrations 0001–0009.
2. Copy the Supabase keys: Project Settings → API.
3. Run `npx vercel link` and note the site address under Settings → Domains.
4. In Google Cloud:
   - Enable the Gmail API.
   - Set up the consent screen and add test users.
   - Create a Web OAuth client with the redirect `https://<project-ref>.supabase.co/auth/v1/callback`.
5. In Supabase, switch on Google, set the Site URL, and set the Redirect URL to `https://<your-app>/auth/callback**`.
6. Choose the AI. For the PC, set up a Cloudflare tunnel with:
   - Host header `localhost:11434`;
   - an Access service token;
   - `OLLAMA_KEEP_ALIVE=24h` on the PC.
7. Write `.env.production.local` (UTF-8), with a new CRON_SECRET and TALLY_TOKEN_KEY. Copy each line into Vercel.
8. Run `npm run check:prod-env -- .env.production.local` until it shows no FAIL.
9. Deploy with `npx vercel --prod`. Then run `npm run schedule:jobs -- --prod --env .env.production.local`.
10. Check `/api/health` and the `net._http_response` check in step 14. Then do the first sign-in.
11. Turn on Vercel Fluid Compute (Project → Settings → Functions), or confirm the plan allows about 300 s per function. Check Vercel's current limits page.
12. Optional: set NEXT_PUBLIC_CONTACT_EMAIL so the privacy page shows a contact address.
13. Beyond 100 Google users, Google's app verification is needed for the Gmail scope.

## Watch-outs

- If Ollama answers 403 through the tunnel, check the Host header first, then the Access token. Settings shows "refused" for a 401 or 403. A missing Access token may show as "not running", because Access answers with a login redirect.
- The pg_cron history always says "succeeded". The real result is in `net._http_response`, which keeps rows only for a few hours. Don't share output from the `net` schema.
- Cloudflare cuts requests at about 100 s. Tally caps remote Ollama calls at 95 s. Keeping the model loaded (`OLLAMA_KEEP_ALIVE`) avoids slow cold starts.
- Raising CONSENT_VERSION does not pause syncs that are already connected.

## Deferred minors

- Consent retry after a DB error drops `next` and `gmail=1`. The user lands on Settings and must press Connect Gmail again.
- DEPLOY.md step 14 needs two more lines:
  - An unresolvable APP_URL shows an empty status_code with an error message, not a 404.
  - A 401 can also come from Vercel deployment protection.
- DEPLOY.md step 8: "Do not leave out any line" should say "every line you filled in". Mark OLLAMA_HEADERS and the API keys Sensitive in Vercel.
- Preflight gaps:
  - It doesn't catch an empty CF-Access header value.
  - It doesn't catch fe80:: or ::ffff: addresses.
  - It wrongly fails host names like `10.example.com`.
  - It doesn't catch stray quotes pasted into Vercel.
- The `isLocal` helper is duplicated in ollama.ts and privacy-copy.ts. The Settings "refused" line has no `role="status"`.
- There is no automated test that a real cron fires against a running app, or of `--prod` against a hosted project. Verify by hand after deploy, at step 14.
- The privacy line "does not sell your data" is a policy promise. Keep it true.
- The Anthropic "no training by default" note is an external claim. Re-check it against Anthropic's current API terms before enabling Claude.

## Later ideas

- Newest-first first sync, deferred from this stage. The 90-day backfill currently goes oldest to newest.
- Show a "last sync succeeded at …" line in Settings, so the owner doesn't need SQL.
- Pause syncing until users re-agree after a CONSENT_VERSION bump.

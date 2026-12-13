# Tally

Personal money tracker for India (Next.js 15 + Supabase). Money is stored as integer paise and dates are IST.

## Setup

1. `npm install`
2. Start Docker Desktop, then start the local database: `npm run db:start`
3. Copy `.env.local.example` to `.env.local` and fill it from `npx supabase status`
   (API URL, anon key, service role key). Never commit `.env.local`.

`npm run db:reset` rebuilds the local database from migrations.

## Run Stage 1 locally

1. Start the database: `npm run db:start` (Docker must be running).
2. Start the app: `npm run dev`, then open http://localhost:3000.
   The dev script does not use `--turbopack`: Turbopack panics with a path-length error when the
   project sits in a deeply nested folder on Windows.
3. Sign in: enter any email on the login page. Local Supabase does not send real mail. The magic link
   lands in Mailpit at http://127.0.0.1:54324. Open the message there and click the link.
   The local auth email rate limit is set to 100 per hour in `supabase/config.jsonc`. If you change
   it, restart the stack (`npx supabase stop && npx supabase start`).
4. Optional sample data: `npm run seed:sample`, then sign in as `demo@tally.test` (the magic link
   arrives in Mailpit as above).

## Tests

- `npm test` runs Vitest (unit and database tests). The database tests need the local stack running.
- `npx playwright test` runs the end-to-end smoke tests. It needs the local stack running and starts the
  dev server itself.

## Google sign-in and Gmail (Stages 2-3)

Env names live in `.env.local.example`: `TALLY_TOKEN_KEY` (32 bytes, base64), `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `NEXT_PUBLIC_GOOGLE_SIGNIN` (`"true"` shows "Continue with Google"), `CRON_SECRET`.

- Local email-link login keeps working with none of these set; the local stack starts without Google credentials.
- To try Google locally: create a Google OAuth client (redirect URI `http://127.0.0.1:54321/auth/v1/callback`), enable the
  Gmail API, export `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in the shell that runs `npx supabase start`, and set
  `auth.external.google.enabled` to `true` in `supabase/config.jsonc` (Supabase config does not accept `env()` for
  booleans, so the owner flips this by hand). Then set `NEXT_PUBLIC_GOOGLE_SIGNIN=true` and restart.
- `POST /api/cron/sync` needs `Authorization: Bearer $CRON_SECRET` (the schedule comes from Supabase pg_cron, set up by `npm run schedule:jobs`, not from Vercel Cron).
- `npm run sync:sample` (after `npm run seed:sample`) loads fixture emails for demo@tally.test through the real sync code
  with no Google or Anthropic calls. Local database only.

## Stage 2-3 setup (for developers)

| Env var | What it is | Where it comes from |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Local Supabase | `npx supabase status` |
| `TALLY_TOKEN_KEY` | 32 random bytes, base64 or base64url. Encrypts the stored Gmail refresh token (AES-256-GCM). | Generate it (step 4 below) |
| `ANTHROPIC_API_KEY` | Lets Tally read emails (Claude Haiku) and word recaps (Claude Sonnet). Without it, Tally uses your local Ollama model instead. | Claude Console |
| `TALLY_LLM` | `auto` (Claude first, local Ollama when Claude is out of credit, its key stopped working or it is down), `anthropic` (Claude only) or `ollama` (local only). Unset: `ollama` without a key; with a key, `auto` when a local Ollama is plausible (not on Vercel, or `OLLAMA_BASE_URL` set), otherwise `anthropic`. | You set it |
| `OLLAMA_BASE_URL`, `TALLY_OLLAMA_MODEL` | Local Ollama address and model. Defaults `http://127.0.0.1:11434` and `gpt-oss:20b`. No username or password in the URL. Anything other than localhost, 127.0.0.1 or ::1 must be `https://`. | You set them (optional) |
| `OLLAMA_HEADERS` | Optional JSON object of extra headers sent to Ollama (at most 8; names are letters, digits and dashes; values up to 512 characters). Used for the Cloudflare Access token, see below. Server-only. | You set it (optional) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client for sign-in and Gmail | Google Cloud Console |
| `NEXT_PUBLIC_GOOGLE_SIGNIN` | `true` shows "Continue with Google" | You set it |
| `CRON_SECRET` | Password the scheduled routes require | Generate it (step 4 below) |

Demo data and fixtures (local database only, no Google or Anthropic calls):

- `npm run seed:sample` deletes and recreates `demo@tally.test`, then runs the real pipeline on it: fixture emails through
  the sync code, one UPI SMS, and the daily job for the last five Sundays and each month start (recaps, notifications,
  subscriptions). Running it twice gives the same result. It refuses to run against a non-local Supabase.
- `npm run sync:sample` runs only the fixture-email sync again for the demo user.
- `npm run eval:extract` runs the configured AI (`TALLY_LLM`) over the 19 fixture emails and prints the provider, the model
  and how many it got right. With Claude it needs `ANTHROPIC_API_KEY` and costs a few cents; with `TALLY_LLM=ollama` it runs
  on your own machine for free. Do not run it in CI.

The scheduled routes take `Authorization: Bearer $CRON_SECRET` (POST or GET). Without it they answer 401. Try them locally
with `npm run dev` running:

```
curl -X POST http://localhost:3000/api/cron/sync  -H "Authorization: Bearer $CRON_SECRET"
curl -X POST http://localhost:3000/api/cron/daily -H "Authorization: Bearer $CRON_SECRET"
```

`/api/cron/sync` reads new emails for every connected user. `/api/cron/daily` detects subscriptions, creates
notifications and writes the weekly and monthly recaps, then drains any queued SMS. `/api/sync` (sync for the signed-in user)
needs a signed-in session and answers 401 JSON without one. `/api/ingest/sms` needs the per-user token from Settings.

## Testing locally with Ollama

Tally can run on a local model instead of Claude, so you can try it for a few days without an Anthropic key.

1. Start Ollama (the Ollama app, or `ollama serve`). The default model `gpt-oss:20b` should already be present; on another
   machine run `ollama pull gpt-oss:20b`. (Compared on the 19 sample emails, gpt-oss's type mistakes were receipt versus
   debit, and both count as spends, while `qwen3-coder:30b` misread an OTP email as a payment and named refunds after
   products. To use qwen instead set `TALLY_OLLAMA_MODEL=qwen3-coder:30b`.)
2. In `.env.local` set `TALLY_LLM=ollama` (or leave `ANTHROPIC_API_KEY` empty: Tally then picks the local model by itself).
3. `npm run dev`, open http://localhost:3000. Settings shows which AI is active, for example "AI: Local (gpt-oss:20b)".
4. Read new email: press Sync in Settings, or run `npm run sync:now` (drains queued SMS, then syncs every connected Gmail).
5. In the evening run `npm run daily:now`: subscriptions, suggestions and the weekly and monthly recaps for every user.
   There is no cron locally, so nothing runs by itself. Both scripts refuse to run against a non-local Supabase.
6. Optional, SMS forwarding from your phone on the same Wi-Fi: start the app with `npm run dev -- -H 0.0.0.0`, and use
   `http://<your PC's LAN IP>:3000/api/ingest/sms` as the URL in the Shortcut or forwarder app (find the IP with
   `ipconfig`). Allow port 3000 in Windows Firewall for **private** networks only. This is plain http on your home network
   only; the per-user token still protects it. A slow local reply queues the SMS (the phone gets 202); queued SMS are
   processed by the next `npm run sync:now` (not by `daily:now`).

What to expect: the local model is slower (the first email after a pause waits while the model loads, up to two minutes)
and may mis-read more emails than Claude. Anything it is unsure of, or reads as an unknown category, lands under
"Needs a check" so you can fix it. To see how it scores on the sample emails, set
`TALLY_LLM=ollama` in `.env.local` and run `npm run eval:extract`, or for one run in PowerShell:
`$env:TALLY_LLM='ollama'; npm run eval:extract` (then `Remove-Item Env:TALLY_LLM`).

**Adding a Claude key later.** Put `ANTHROPIC_API_KEY` in `.env.local` and remove `TALLY_LLM` (or set it to `auto`). Tally
then uses Claude first and keeps the local model as a backup: if Claude's credit runs out or the key stops working, Tally
switches to the local model for 6 hours at a time and sends you one notice; after an outage it retries Claude after 10
minutes. When you add credit, Tally switches back by itself. If the local model is not running either, emails wait and
SMS stay queued, the notice says email reading resumes when you add credits, and Tally retries Claude every 10 minutes.
Settings shows the live state ("AI: Claude (local backup ready)", "AI: Local — Claude paused until 21:40", "AI: Claude
paused until 21:40 — local AI not running"). Each read email and recap records which model produced it
(`processed_emails.model`, `recaps.model`). Set `TALLY_LLM=anthropic` to use Claude only.

## Use your PC's AI from the live site

The live site runs on Vercel, which cannot reach `127.0.0.1` on your PC. A Cloudflare tunnel gives Ollama a private https
address, and a Cloudflare Access service token makes sure only Tally can use it.

1. Install `cloudflared` (`winget install Cloudflare.cloudflared`) and sign in: `cloudflared tunnel login`.
2. Create a tunnel to Ollama: `cloudflared tunnel create tally-ollama`, route a hostname to it
   (`cloudflared tunnel route dns tally-ollama ollama.<your domain>`), and point it at `http://localhost:11434`
   (in the tunnel's config, or as a Public Hostname in Cloudflare Zero Trust). Run it with `cloudflared tunnel run tally-ollama`
   (or install it as a Windows service so it starts with the PC).
   **You must also override the Host header to `localhost:11434`**, or Ollama answers 403 (it only accepts local host names). Either:
   - in `cloudflared`'s `config.yml`, under the ingress rule: `originRequest: { httpHostHeader: "localhost:11434" }`; or
   - in the Zero Trust dashboard: the tunnel's **Public Hostname** > **Additional application settings** > **HTTP Settings** > **HTTP Host Header** = `localhost:11434`.
3. In Cloudflare Zero Trust, add an **Access application** for that hostname, create a **service token**
   (Access > Service Auth) and add a policy with action "Service Auth" that allows that token. Copy the Client ID and Secret.
4. In Vercel (Project > Settings > Environment Variables) set:
   - `OLLAMA_BASE_URL=https://<tunnel host>`
   - `OLLAMA_HEADERS={"CF-Access-Client-Id":"...","CF-Access-Client-Secret":"..."}`
   - `TALLY_LLM=auto` if you also have an Anthropic key (Claude first, your PC as backup), or `ollama` for local only.
5. Redeploy. Settings should show "AI: Local (gpt-oss:20b)", or "AI: Claude (local backup ready)" with a key.

Notes:
- Set `OLLAMA_KEEP_ALIVE=24h` on the PC (a Windows environment variable, then restart Ollama) so the model stays loaded and the first email of the day is not slow.
- Troubleshooting, **403 from Ollama**: check the Host header setting first, then the Access token.
- Requests over the tunnel give up after 95 s (Cloudflare closes them at 100 s).
- The PC must stay on and awake (and `cloudflared` and Ollama running) for the local AI to answer. When it is off, Claude
  covers if an `ANTHROPIC_API_KEY` is set; without one, emails wait and SMS stay queued until the PC is back.
- `http://` is allowed only for localhost, 127.0.0.1 and ::1. Any other address, including a LAN address such as
  `192.168.x.x`, must be `https://`, so LAN http is not allowed for the live site.
- The header values are secrets. Keep them only in Vercel and your own `.env.local`; Tally never shows them in Settings,
  logs or error messages.

## What the owner needs to do

Everything in Stages 2-3 is built and works with fake data today. These steps connect the real services. Do them in order.
Never commit `.env.local` and never paste its values into chat, email or a screenshot.

1. **Google Cloud (about 20 minutes).** Go to https://console.cloud.google.com.
   1. Create a new project (any name, for example "Tally").
   2. APIs & Services > Library > search "Gmail API" > Enable.
   3. APIs & Services > OAuth consent screen: user type **External**, publishing status **Testing**. Under "Test users" add
      your own Gmail address and anyone else who will try Tally (up to 100).
   4. On the same screen, add these scopes: `openid`, `email`, `profile` and
      `https://www.googleapis.com/auth/gmail.readonly`.
   5. APIs & Services > Credentials > Create credentials > OAuth client ID > type **Web application**. Under
      "Authorized redirect URIs" add `http://127.0.0.1:54321/auth/v1/callback` (local use). When Tally goes live
      you will add your Supabase cloud project's callback here too.
   6. Copy the client ID and client secret. Google shows the secret once in full; you can create a new one later.
2. **Put the Google values in place.**
   1. In `tally/.env.local` set `GOOGLE_CLIENT_ID=...`, `GOOGLE_CLIENT_SECRET=...` and `NEXT_PUBLIC_GOOGLE_SIGNIN=true`.
   2. In `supabase/config.jsonc`, under `auth.external.google`, change `"enabled": false` to `"enabled": true`.
   3. Export the same two Google values in the terminal that starts Supabase, then restart it:
      `npx supabase stop` then `npx supabase start`. Restart `npm run dev` too.
   4. Open http://localhost:3000/login. "Continue with Google" should appear. Google will warn that the app is
      unverified while it is in Testing mode; choose Continue.
3. **Anthropic key.** Sign in at https://console.anthropic.com (the Claude Console), create an API key, and put it in
   `.env.local` as `ANTHROPIC_API_KEY=...`. Add a few dollars of credit; a month of normal use costs very little.
4. **Secrets.** Generate each with this command (run it twice, once for each):
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
   - `CRON_SECRET`: paste the result into `.env.local`.
   - `TALLY_TOKEN_KEY`: generate one with the same command for your local setup. Production needs its own value made
     the same way, and it must be a base64 or base64url string of 32 bytes. If you lose or change it, saved Gmail connections stop working and
     people must reconnect.
5. **Check the AI once.** With the key set, run `npm run eval:extract`. It reads the 19 sample emails with the real model
   and prints a line per email plus totals. It costs a few cents. The project has no fixed pass mark, so use this bar:
   amount should be right on every email, and kind, merchant and category right on at least 17 of the 19. If an amount is
   wrong, stop and tell the developer before connecting a real inbox.
6. **Optional: UPI SMS forwarding.** In Settings > UPI SMS, press "Create forwarding link" and follow the steps shown for iPhone
   (Shortcuts app automation) or Android (an SMS-forwarder app). The phone posts each bank SMS to `/api/ingest/sms` with
   your token. This only works once the app is reachable from your phone (Stage 4 hosting, or a tunnel).
7. **Go live.** See `DEPLOY.md` for the step-by-step guide (Supabase, Google, Vercel, the schedule and the health check).
   Two things are not part of that guide:
   - Google OAuth verification for the restricted Gmail scope. It is needed before more than 100 test users can use
     Gmail, and Google's review takes weeks.
   - Rotate secrets (new `CRON_SECRET`, new Google client secret, new `TALLY_TOKEN_KEY` and reconnect Gmail) if any value
     was ever pasted somewhere it should not have been.

### Known limits

- Search reads month names as dates. Use quotes to search a shop named like a month, e.g. "March Bakery".
- In auto mode the Claude pause is shared by the whole install (it is one key). With both Claude and the local model down,
  emails wait for the next sync and SMS stay queued, as before.
- If an SMS arrives while a sync is running, or the AI is down, it is queued and processed by the next SMS, the next
  Gmail sync or the next daily cron (locally: the next `npm run sync:now`). It is not lost, but it can show up late.

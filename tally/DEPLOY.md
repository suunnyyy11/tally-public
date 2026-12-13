# Putting Tally on the internet

This guide is for the owner. You do not need to write code. Every step says exactly where to click.
Work through the steps in order and tick them off as you go.

**One rule for the whole guide: never paste a secret into chat** (with Claude or anyone). Secrets are passwords and keys:
the Supabase service key, `CRON_SECRET`, `TALLY_TOKEN_KEY`, the Google client secret, `ANTHROPIC_API_KEY` and
`OLLAMA_HEADERS`. Type or paste them only into the Supabase, Google or Vercel web pages, or into a file on your own PC.
It is fine to share variable *names*, and the check in step 10 prints names only.

Use the same machine for the whole guide, and open a terminal in the `tally` folder (the one with `package.json`).
You need **Node 20.12 or newer** (check with `node -v`).

Two choices to make once, because they are hard to change later:

- **Supabase region: Mumbai (ap-south-1).** It is closest to you and your data stays in India.
- **Vercel region: `bom1` (Mumbai).** This is already set in `vercel.json`, so there is nothing to do.

---

## 1. Create the Supabase project

1. Go to https://supabase.com/dashboard and sign in.
2. Click **New project**. Pick your organisation.
3. Name: `tally`. Set a **Database password** (save it in your password manager, not in chat).
4. **Region: South Asia (Mumbai)** (`ap-south-1`). Click **Create new project** and wait a couple of minutes.
5. Note the **project ref**: it is the part of the dashboard address after `/project/`, and also the first part of your
   project URL `https://<project-ref>.supabase.co`.

## 2. Load the database tables

In the terminal, in the `tally` folder:

```powershell
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push --remote
```

`link` asks for the database password from step 1. `db push --remote` must say **Target: … (your project ref)**, not "local stack"; it lists the migrations and asks to confirm: type `Y`. Run these in the `tally` folder, not your home folder.
This also switches on the schedule tools (`pg_cron`, Vault) that step 11 uses.

## 3. Get your Supabase keys

In the Supabase dashboard open your project, then **Project Settings** (gear icon) → **API Keys**
(older dashboards: **API**). You need three values for step 8:

- **Project URL** → `NEXT_PUBLIC_SUPABASE_URL`
- **anon / publishable key** → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- **service_role / secret key** (click Reveal) → `SUPABASE_SERVICE_ROLE_KEY`. This one is powerful. It only ever goes into Vercel and your private env file.

## 4. Create the Vercel project and find your web address

**Easiest: deploy from GitHub.** If the code is in a (private) GitHub repository:

1. Make an account at https://vercel.com (the free plan is fine; the schedule runs from Supabase, not Vercel. See the note on function time in step 11).
2. **Add New → Project → Import Git Repository**, connect GitHub and pick the repository.
3. **Root Directory → Edit → `tally`** (the app sits in that folder; the build fails without this). Vercel detects Next.js by itself.
4. Your address is under **Settings → Domains** (for example `https://tally-sunny.vercel.app`). It is called `<your-app>` below.
   From now on every push to `main` that changes the `tally` folder deploys automatically. You can also start one by hand: **Deployments → Create Deployment → branch `main`**.

**Without GitHub: deploy from your PC** with the Vercel command line instead:

1. Make an account at https://vercel.com.
2. In the terminal:

   ```powershell
   npx vercel login
   npx vercel link
   ```

   Answer the questions: scope = your account, link to existing project **N**, project name `tally`, directory `./`.
   This only creates the project. It does not put anything online yet.
3. Find your address in the Vercel dashboard: your project → **Settings → Domains**. It looks like `tally-xxxx.vercel.app`
   (or add your own domain there and use that). Your address is `https://` plus that name. It is called `<your-app>` below.
   If **Domains** is still empty after `npx vercel link`, the address will be `https://<project-name>.vercel.app`. Confirm it after the first `--prod` deploy in step 11 (the deploy prints it). If it differs, update `APP_URL` in your file and Vercel, and the Supabase Site URL and Redirect URL (step 6).
   The first real deploy (`npx vercel --prod`) happens in step 11, after the settings are in.

## 5. Set up Google sign-in (Google Cloud)

1. Go to https://console.cloud.google.com and pick (or create) a project for Tally.
2. **APIs & Services → Library** → search **Gmail API** → **Enable**.
3. **APIs & Services → OAuth consent screen** (may be called **Google Auth Platform**): choose **External**, fill in the app name `Tally`
   and your email. Under **Scopes** add `.../auth/gmail.readonly`, `openid`, `email` and `profile`.
   Leave **Publishing status = Testing**.
4. **Audience → Test users → Add users**: add the Gmail address of every person who will sign in (including yours).
   Only these people can sign in while the app is in Testing. Add friends the same way later.
5. **APIs & Services → Credentials → Create credentials → OAuth client ID**. Application type **Web application**.
   Under **Authorised redirect URIs** add exactly:

   `https://<project-ref>.supabase.co/auth/v1/callback`

   Click **Create**. Copy the **Client ID** and **Client secret** somewhere private (not chat).

## 6. Switch on Google in Supabase, and set the Auth URLs

1. Supabase dashboard → **Authentication → Sign In / Providers** (older dashboards: **Providers**) → **Google**.
2. Turn **Enable Sign in with Google** on. Paste the **Client ID** and **Client secret** from step 5. Click **Save**.
3. **Authentication → URL Configuration**:
   - **Site URL**: `https://<your-app>`
   - **Redirect URLs** → **Add URL**: `https://<your-app>/auth/callback**`
     (the two stars at the end cover both the sign-in return and the Gmail connect return, `/auth/callback?gmail=1`). Click **Save**.

## 7. Choose your AI: Claude key, your PC, or both

Tally needs an AI to read each money email. Pick one (you can change it later):

- **Claude only (simplest):** get a key at https://console.anthropic.com and add a few dollars of credit. You will paste it as `ANTHROPIC_API_KEY` in step 8. Set `TALLY_LLM=anthropic`.
- **Your own PC only (free, but your PC must stay on):** follow the README section **Use your PC's AI from the live site**
  (Cloudflare tunnel, Host header, Access token). Set `TALLY_LLM=ollama`, plus `OLLAMA_BASE_URL` and `OLLAMA_HEADERS` from that section.
  Two things that matter: the tunnel needs the Host header setting from README step 2, and the PC needs `OLLAMA_KEEP_ALIVE=24h` so the model stays loaded.
- **Both (Claude first, your PC as backup):** do both of the above and set `TALLY_LLM=auto`.

The safety check in step 10 will tell you if something here is missing. If Settings later shows "Your PC's AI refused the request", fix the tunnel's Host header and Access token.

## 8. Write your settings to a private file first

Create a file called `.env.production.local` in the `tally` folder with Notepad and **save it as UTF-8**. It is ignored by git, so it is never uploaded.
**Never share this file or paste its contents anywhere.** Put one `NAME=value` per line.

Make the two generated secrets first. Run each command once and copy the printed line straight into the file:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # use as TALLY_TOKEN_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"      # use as CRON_SECRET
```

Keep `TALLY_TOKEN_KEY` safe forever: if you lose or change it, every connected Gmail has to be reconnected.

| Name | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | from step 3 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | from step 3 |
| `SUPABASE_SERVICE_ROLE_KEY` | from step 3 |
| `TALLY_TOKEN_KEY` | the first generated value |
| `CRON_SECRET` | the second generated value |
| `APP_URL` | `https://<your-app>` (no slash at the end) |
| `NEXT_PUBLIC_GOOGLE_SIGNIN` | `true` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | from step 5 |
| `ANTHROPIC_API_KEY` | your key from https://console.anthropic.com (Claude reads the emails). Needed for Claude (step 7); skip it if you use only your own PC |
| `TALLY_LLM` | `anthropic`, `ollama` or `auto` (step 7) |
| `OLLAMA_BASE_URL` | only for your own PC: `https://<your tunnel host>` (step 7) |
| `OLLAMA_HEADERS` | only for your own PC: one line of JSON, `{"CF-Access-Client-Id":"...","CF-Access-Client-Secret":"..."}` |
| `TALLY_OLLAMA_MODEL` | optional: the model name. Default `gpt-oss:20b` |
| `NEXT_PUBLIC_CONTACT_EMAIL` | optional: the address shown on the privacy page. If you skip it the page says "the person who invited you" |

## 9. Copy the settings into Vercel

In Vercel: your project → **Settings → Environment Variables**. For each line in your file click **Add**, tick **Production**,
paste the name and the value from the file, and **Save**. Do not leave out any line.

## 10. Run the safety check

```powershell
npm run check:prod-env -- .env.production.local
```

It prints each setting name with `PASS` or `FAIL` and a short reason. It never prints values. Fix every `FAIL` (in Vercel and in the file),
then run it again until you see `All checks passed.`

## 11. Deploy for real, then start the schedule

1. Deploy the live version (it now picks up your settings):
   - **GitHub route:** Vercel → **Deployments → Create Deployment → branch `main`** (or push a change to `main`). Wait for **Ready**.
   - **Command-line route:** `npx vercel --prod`

   Whenever you change an environment variable in Vercel, deploy again (Deployments → the latest → **⋯ → Redeploy**) so the app picks it up.
2. Set up the automatic jobs (email sync every 15 minutes, daily summary at 9:10 pm IST). This reads your private file, stores the
   secret in Supabase's Vault and schedules the calls. Nothing secret is typed into the terminal:

   ```powershell
   npm run schedule:jobs -- --prod --env .env.production.local
   ```

   With `--env` it reads only that file (never `.env.local`). You should see `Stored the secret in Vault ... and scheduled tally-sync and tally-daily`.
   Run it again any time the secret or the address changes.

**Function time:** each scheduled call can take up to about 290 seconds (the app asks Vercel for 300). Vercel's free (Hobby) plan has
allowed up to 300 seconds with its default setting called **Fluid Compute**. In Vercel go to **Project → Settings → Functions** and make sure
**Fluid Compute** is on (or use the Pro plan). If it is off, long syncs are cut off early and show as failed runs. (Vercel changes plan limits now and then: if in doubt check Vercel's "Functions" limits page.)

## 12. Check it is alive

Open `https://<your-app>/api/health` in a browser. You should see exactly:

```json
{"ok":true,"db":true}
```

If you see `"db":false` the app cannot reach Supabase: re-check the three Supabase values in Vercel and redeploy.

## 13. First sign-in

1. Open `https://<your-app>`, click **Continue with Google**, and sign in with a Gmail address you added as a test user in step 5.
2. Accept the short consent screen, connect Gmail from **Settings**, and wait for the next 15-minute sync (or look at **Today** after a few minutes).
3. Google may show "This app isn't verified". While the app is in Testing, click **Advanced → Go to Tally (unsafe)**. It is your own app.
   Note: in Testing mode Google signs everyone out of Gmail access after about 7 days, so reconnect Gmail in **Settings** if emails stop arriving.

## 14. Final checks

- `https://<your-app>/api/health` shows `{"ok":true,"db":true}`.
- You can sign in and see Settings.
- Supabase dashboard → **Database → Cron Jobs** → `tally-sync` shows a run within 15 minutes. That only means the job *fired*. To check the app answered, open **SQL Editor**, paste this and click **Run**:

  ```sql
  select created, status_code, timed_out, error_msg from net._http_response order by created desc limit 5;
  ```

  You want `status_code` **200**. A **401** means `CRON_SECRET` does not match (look for stray quotes or spaces around the value in Vercel). A **404**, or no rows at all, means `APP_URL` is wrong.
  Do not share output from the `net` schema with anyone.

---

## If something does not work

- **Emails are not syncing / nothing happens on schedule:** Supabase dashboard → **Database → Cron Jobs** shows whether the job *fired*.
  To see whether the app answered, run the SQL check in step 14 (expect 200; 401 = `CRON_SECRET` mismatch, 404 or no rows = wrong `APP_URL`). Then run step 11.2 again.
  Do not share output from the `net` schema.
- **"redirect_uri_mismatch" from Google:** the redirect in step 5 must be exactly `https://<project-ref>.supabase.co/auth/v1/callback`.
- **Sign-in bounces back to the login page:** the Redirect URL in step 6 must be `https://<your-app>/auth/callback**`.
- **"403 from Ollama" or "Your PC's AI refused the request":** check the tunnel's Host header setting first, then the Access token (README, step 2 and 3 of the PC AI section).
- **Vercel build or runtime logs:** Vercel → your project → **Deployments** → the deployment → **Logs**.
- **Never paste a secret into chat when asking for help.** Describe what you see and share names only.

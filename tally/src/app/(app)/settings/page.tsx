import Link from "next/link";
import { createServerSupabase } from "@/lib/supabase/server";
import { getGmailStatus } from "@/lib/data/gmail";
import { syncLine } from "@/lib/sync-line";
import { signInWithGoogleAction } from "@/app/login/actions";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { hasSmsToken } from "@/lib/ingest/sms";
import { llmConfig } from "@/lib/ai/config";
import { dbPauseStore } from "@/lib/ai/fallback";
import { aiStatusLine, ollamaState, REFUSED_LINE } from "@/lib/ai/status";
import { formatConsentDate, getConsent } from "@/lib/consent";
import { DeleteAccount, DisconnectButton, ReadFromPicker, SmsControls, SyncNowButton } from "./SettingsControls";
import { monthLabel, olderMonths } from "@/lib/ingest/read-from";
import { todayIST } from "@/lib/money/dates";

const NOTES: Record<string, string> = {
  connected: "Gmail connected.",
  missing: "Google did not share Gmail access. Try again and tick the Gmail permission.",
  error: "Gmail connected at Google, but saving the connection failed. Try again.",
};

/** "AI: Claude", "AI: Local (gpt-oss:20b)", "AI: Local — Claude paused until 21:40"... Never shows a key. */
async function aiLine(): Promise<{ line: string; refused: boolean }> {
  try {
    const cfg = llmConfig();
    let refused = false;
    const line = await aiStatusLine(cfg, {
      pause: () => dbPauseStore(createAdminSupabase()).get(),
      now: new Date(),
      localUp: async () => {
        const st = await ollamaState(cfg.ollama.baseUrl, cfg.ollama.headers);
        refused = st === "refused";
        return st === "up";
      },
    });
    return { line, refused };
  } catch (e) {
    return { line: `AI: not set up (${e instanceof Error ? e.message : "check TALLY_LLM"})`, refused: false };
  }
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ gmail?: string }> }) {
  const sp = await searchParams;
  const sb = await createServerSupabase();
  const gmail = await getGmailStatus(sb);
  const { data: auth } = await sb.auth.getUser();
  const [smsOn, ai, consent] = await Promise.all([
    auth.user ? hasSmsToken(createAdminSupabase(), auth.user.id) : false,
    aiLine(),
    auth.user ? getConsent(sb, auth.user.id) : null,
  ]);
  const agreed = consent?.current === true;
  const googleOn = process.env.NEXT_PUBLIC_GOOGLE_SIGNIN === "true";
  const note = sp.gmail ? NOTES[sp.gmail] : undefined;
  const connected = gmail?.status === "connected";
  const expired = gmail?.status === "expired";
  const older = gmail?.readFrom ? olderMonths(gmail.readFrom, todayIST()) : [];
  const { data: lastRun } = await sb
    .from("sync_runs")
    .select("emails_read, by_parser, by_ai, added, error")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return (
    <div className="settings">
      <h1>Settings</h1>
      <p className="sub" data-testid="ai-status">{ai.line}</p>
      {ai.refused && <p className="flag" data-testid="ai-refused">{REFUSED_LINE}</p>}
      {note && (
        <p className={sp.gmail === "connected" ? "sub" : "flag"} role="status">
          {note}
        </p>
      )}
      <section className="blk" aria-labelledby="gmail-h">
        <h2 id="gmail-h" className="lab">Gmail</h2>
        {connected && (
          <>
            <p>Connected as {gmail.email ?? "your Google account"}. {syncLine(gmail.lastSyncedAt)}</p>
            {gmail.readFrom && (
              <p className="sub">
                {gmail.backfillFrom
                  ? `Reading emails from ${monthLabel(gmail.readFrom)} onwards. ${monthLabel(gmail.backfillFrom).split(" ")[0]} is being added now.`
                  : `Reading emails from ${monthLabel(gmail.readFrom)} onwards.`}
              </p>
            )}
            {lastRun && lastRun.emails_read > 0 && (
              <p className="sub" data-testid="last-run">
                Last sync read {lastRun.emails_read} email{lastRun.emails_read === 1 ? "" : "s"}: {lastRun.by_parser} by fixed bank and shop patterns,{" "}
                {lastRun.by_ai} by AI. {lastRun.added} added.
              </p>
            )}
            {older.length > 0 && <ReadFromPicker options={older.map((m) => ({ value: m, label: monthLabel(m) }))} />}
            <div className="btns">
              <SyncNowButton />
              {googleOn && (
                <form action={signInWithGoogleAction}>
                  <button className="btn" type="submit">Reconnect</button>
                </form>
              )}
              <DisconnectButton />
            </div>
          </>
        )}
        {expired && (
          <>
            <p className="flag">Gmail access expired{gmail.email ? ` for ${gmail.email}` : ""}.</p>
            <div className="btns">
              {googleOn && (
                <form action={signInWithGoogleAction}>
                  <button className="btn solid" type="submit">Reconnect (5 seconds)</button>
                </form>
              )}
              <DisconnectButton />
            </div>
          </>
        )}
        {!connected && !expired && (
          <>
            <p>Not connected. Tally reads money-related emails (bank alerts, receipts, invoices) and logs them for you.</p>
            {googleOn ? (
              <form action={signInWithGoogleAction}>
                <button className="btn solid" type="submit">Connect Gmail</button>
              </form>
            ) : (
              <p className="sub">Google sign-in is not switched on for this install.</p>
            )}
          </>
        )}
        <p className="sub">
          Disconnecting stops Tally reading your email and deletes the stored access. You can also revoke access at{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">myaccount.google.com/permissions</a>.
        </p>
      </section>
      <section className="blk" aria-labelledby="sms-h">
        <h2 id="sms-h" className="lab">UPI SMS</h2>
        <p>
          {smsOn
            ? "Forwarding is on. Bank texts about UPI payments you made are logged automatically."
            : "Some UPI payments only arrive as a text. Forward those texts to Tally and they are logged for you. Only UPI debits are read; every other message is ignored."}
        </p>
        {agreed ? (
          <>
            <SmsControls enabled={smsOn} />
            <details>
              <summary>iPhone (Shortcuts)</summary>
              <ol className="sub">
                <li>Shortcuts, Automation, New Automation, Message.</li>
                <li>Message Contains: UPI. Choose Run Immediately.</li>
                <li>Add the action Get Contents of URL. URL: the link above. Method: POST.</li>
                <li>Headers: Authorization = Bearer and your token. Request Body: JSON, with text set to Shortcut Input.</li>
              </ol>
            </details>
            <details>
              <summary>Android (SMS forwarder app)</summary>
              <ol className="sub">
                <li>Install any SMS forwarder app that can call a webhook.</li>
                <li>Rule: message contains UPI. Action: webhook (POST) to the link above.</li>
                <li>Header: Authorization: Bearer and your token. Body (JSON): {`{"text":"%text%"}`}</li>
              </ol>
            </details>
          </>
        ) : (
          <>
            <p className="sub">Before you forward texts, please read and agree to how Tally uses your data.</p>
            <div className="btns">
              <Link className="btn solid" href="/consent?next=/settings">Review and agree</Link>
            </div>
            {smsOn && <SmsControls enabled />}
          </>
        )}
        <p className="sub">Only the bank text is sent to Tally. The token works for your account only; create a new one any time to replace it.</p>
      </section>
      <section className="blk" aria-labelledby="privacy-h">
        <h2 id="privacy-h" className="lab">Privacy</h2>
        <p data-testid="consent-status">
          {consent?.current
            ? `Your consent: given on ${formatConsentDate(consent.consentedAt)} (IST)`
            : consent
              ? `Your consent: given on ${formatConsentDate(consent.consentedAt)} (IST), before the privacy page changed. Please review it again.`
              : "Your consent: not given yet"}
        </p>
        <p className="sub">
          <Link href="/privacy">How Tally uses your data</Link>
          {!agreed && (
            <>
              {" · "}
              <Link href="/consent?next=/settings">Review and agree</Link>
            </>
          )}
        </p>
      </section>
      <section className="blk" aria-labelledby="del-h">
        <h2 id="del-h" className="lab">Delete account</h2>
        <p className="sub">
          Permanently deletes your account and all your transactions, budgets and email records. This cannot be undone.
        </p>
        <DeleteAccount />
      </section>
    </div>
  );
}

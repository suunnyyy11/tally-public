"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LOST_CONNECTION, SYNC_CONTINUES, reach } from "@/lib/client/reach";
import { createSmsTokenAction, deleteAccountAction, disconnectGmailAction, readFromMonthAction, readOlderMonthAction, syncNowAction, turnOffSmsAction } from "../actions";

export function SyncNowButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  return (
    <>
      <button
        className="btn solid"
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setMsg(null);
            const r = await reach(() => syncNowAction());
            if (!r) setMsg({ text: SYNC_CONTINUES, bad: false });
            else if (!r.ok) setMsg({ text: r.error, bad: true });
            else if (r.status === "expired") setMsg({ text: "Gmail access expired. Reconnect to continue.", bad: true });
            else
              setMsg({
                text: `Checked ${r.processed} new email${r.processed === 1 ? "" : "s"}: ${r.added} added, ${r.linked} matched, ${r.flagged} to check.${r.warning ? " Some emails will retry next time." : ""}`,
                bad: false,
              });
            router.refresh();
          })
        }
      >
        {pending ? "Syncing…" : "Sync now"}
      </button>
      {msg && (
        <p className={msg.bad ? "flag" : "sub"} role="status">
          {msg.text}
        </p>
      )}
    </>
  );
}

/** Read older email: pick how far back, from the month before the one already read to 12 months ago. */
export function ReadFromPicker({ options }: { options: { value: string; label: string }[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [month, setMonth] = useState(options[0]?.value ?? "");
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  return (
    <div className="readfrom">
      <label>
        <span className="sub">Also read from</span>
        <select value={month} onChange={(e) => setMonth(e.target.value)} disabled={pending}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </label>
      <button
        className="btn"
        type="button"
        disabled={pending || !month}
        onClick={() =>
          start(async () => {
            setMsg(null);
            const r = await reach(() => readFromMonthAction(month));
            if (!r) setMsg({ text: LOST_CONNECTION, bad: true });
            else if (!r.ok) setMsg({ text: r.error, bad: true });
            else setMsg({ text: `Emails from ${r.month} onwards will be read in the next few syncs.`, bad: false });
            router.refresh();
          })
        }
      >
        {pending ? "Adding…" : "Read these too"}
      </button>
      {msg && (
        <p className={msg.bad ? "flag" : "sub"} role="status">
          {msg.text}
        </p>
      )}
    </div>
  );
}

export function ReadOlderButton({ label }: { label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  return (
    <>
      <button
        className="btn"
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setMsg(null);
            const r = await reach(() => readOlderMonthAction());
            if (!r) setMsg({ text: LOST_CONNECTION, bad: true });
            else if (!r.ok) setMsg({ text: r.error, bad: true });
            else setMsg({ text: `${r.month} will be read in the next few syncs.`, bad: false });
            router.refresh();
          })
        }
      >
        {pending ? "Adding…" : label}
      </button>
      {msg && (
        <p className={msg.bad ? "flag" : "sub"} role="status">
          {msg.text}
        </p>
      )}
    </>
  );
}

export function DisconnectButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        className="btn"
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await reach(() => disconnectGmailAction());
            if (!r) setErr(LOST_CONNECTION);
            else if (!r.ok) setErr(r.error);
            else router.refresh();
          })
        }
      >
        {pending ? "Disconnecting…" : "Disconnect"}
      </button>
      {err && <p className="flag" role="status">{err}</p>}
    </>
  );
}

export function DeleteAccount() {
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await reach(() => deleteAccountAction(text));
          // On success the action redirects and never returns.
          if (r === null) setErr(LOST_CONNECTION);
          else if (r && !r.ok) setErr(r.error);
        });
      }}
    >
      <label className="lab" htmlFor="confirm-delete">Type delete to confirm</label>
      <input
        className="field"
        id="confirm-delete"
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoComplete="off"
      />
      <button className="btn" type="submit" disabled={pending || text.trim().toLowerCase() !== "delete"}>
        {pending ? "Deleting…" : "Delete my account"}
      </button>
      {err && <p className="flag" role="status">{err}</p>}
    </form>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn"
      type="button"
      aria-label={`Copy ${label}`}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

export function SmsControls({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [token, setToken] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [needsConsent, setNeedsConsent] = useState(false);
  const url = typeof window === "undefined" ? "/api/ingest/sms" : `${window.location.origin}/api/ingest/sms`;
  return (
    <>
      {token && (
        <div className="sms-secret">
          <p className="lab">Link</p>
          <p className="mono-line"><code>{url}</code> <CopyButton value={url} label="link" /></p>
          <p className="lab">Token (shown once, copy it now)</p>
          <p className="mono-line"><code>{token}</code> <CopyButton value={token} label="token" /></p>
        </div>
      )}
      <div className="btns">
        <button
          className={enabled || token ? "btn" : "btn solid"}
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setErr(null);
              const r = await reach(() => createSmsTokenAction());
              if (!r) setErr(LOST_CONNECTION);
              else if (!r.ok) {
                if (r.needsConsent) setNeedsConsent(true);
                else setErr(r.error ?? "Could not create the link. Try again.");
              } else {
                setToken(r.token);
                router.refresh();
              }
            })
          }
        >
          {pending ? "Working…" : enabled || token ? "Create a new link (old one stops working)" : "Create forwarding link"}
        </button>
        {(enabled || token) && (
          <button
            className="btn"
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setErr(null);
                const r = await reach(() => turnOffSmsAction());
                if (!r) setErr(LOST_CONNECTION);
                else if (!r.ok) setErr(r.error);
                else {
                  setToken(null);
                  router.refresh();
                }
              })
            }
          >
            Turn off
          </button>
        )}
      </div>
      {err && <p className="flag" role="status">{err}</p>}
      {needsConsent && (
        <p className="flag" role="status">
          Please agree to how Tally uses your data first. <Link href="/consent?next=/settings">Review and agree</Link>
        </p>
      )}
    </>
  );
}

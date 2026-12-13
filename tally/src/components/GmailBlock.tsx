import { Block } from "./Block";
import { signInWithGoogleAction } from "@/app/login/actions";
import { formatDayMon, toISTDate } from "@/lib/money/dates";
import type { GmailStatus } from "@/lib/data/gmail";

/** Home status block. Shown only when Gmail is expired or was never connected; omitted when connected. */
export function GmailBlock({
  gmail,
}: {
  gmail: { status: GmailStatus; email: string | null; lastSyncedAt: string | null } | null;
}) {
  const status = gmail?.status ?? "disconnected";
  if (status === "connected") return null;
  const googleOn = process.env.NEXT_PUBLIC_GOOGLE_SIGNIN === "true";

  const cta = (label: string) =>
    googleOn ? (
      <form action={signInWithGoogleAction}>
        <button className="linkbtn" type="submit">
          {label}
        </button>
      </form>
    ) : (
      <a className="linkbtn" href="/settings">
        {label}
      </a>
    );

  if (status === "expired") {
    const since = gmail?.lastSyncedAt ? formatDayMon(toISTDate(new Date(gmail.lastSyncedAt))) : null;
    return (
      <Block span={12} className="alertblk">
        <h2>Gmail disconnected</h2>
        <p className="sub" style={{ margin: "0 0 14px" }}>
          {since ? `Spending since ${since} may be missing.` : "Recent spending may be missing."}
        </p>
        {cta("Reconnect (5 seconds)")}
      </Block>
    );
  }
  return (
    <Block span={12}>
      <h2>Connect Gmail to log spending automatically</h2>
      <p className="sub" style={{ margin: "0 0 14px" }}>Read-only. Tally never sends or deletes mail.</p>
      {cta("Connect Gmail")}
    </Block>
  );
}

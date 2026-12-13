import Link from "next/link";
import { giveConsent } from "./actions";
import { safeFrom } from "@/lib/nav";

export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ next?: string; gmail?: string; error?: string }> }) {
  const sp = await searchParams;
  const next = safeFrom(sp.next) ?? "/settings";
  return (
    <div className="settings">
      <h1>Before we start</h1>
      {sp.error === "1" && <p className="flag" role="status">Sorry, we could not save that. Please try again.</p>}
      <section className="blk" aria-labelledby="consent-h">
        <h2 id="consent-h" className="lab">How Tally uses your data</h2>
        <ul>
          <li>Tally reads money emails only (bank alerts, receipts, invoices), and UPI texts you forward. Gmail access is read-only.</li>
          <li>It keeps the amount, shop, date and how you paid, never the email itself.</li>
          <li>The text of each message is sent to an AI to read it. The privacy page says which one.</li>
          <li>You can disconnect Gmail or delete your account and everything with it, any time in Settings.</li>
        </ul>
        <p>
          <Link href="/privacy">Read the full privacy page</Link>
        </p>
        <form action={giveConsent}>
          <input type="hidden" name="next" value={next} />
          {sp.gmail === "1" && <input type="hidden" name="gmail" value="1" />}
          <div className="btns">
            <button className="btn solid" type="submit">I agree</button>
            <Link className="btn" href="/settings">Not now</Link>
          </div>
        </form>
      </section>
    </div>
  );
}

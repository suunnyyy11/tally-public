import { Block } from "@/components/Block";
import { SubscriptionTile } from "@/components/SubscriptionTile";
import { listSubscriptions } from "@/lib/data/subscriptions";
import { listTransactions } from "@/lib/data/transactions";
import { addDays, formatDayMon, todayIST } from "@/lib/money/dates";
import { formatINR } from "@/lib/money/format";
import { lastChargeTxId, subFlags, subsSummary, upcomingRenewals } from "@/lib/subs/view";
import { createServerSupabase } from "@/lib/supabase/server";
import { cleanLabel } from "@/lib/text";

export default async function SubscriptionsPage() {
  const sb = await createServerSupabase();
  const today = todayIST();
  const subs = await listSubscriptions(sb);

  if (subs.length === 0) {
    return (
      <div className="band bento">
        <Block span={12}>
          <p className="lab">Subscriptions</p>
          <h1>No subscriptions found yet</h1>
          <p className="sub" style={{ marginTop: 10 }}>
            No subscriptions found yet. Tally spots them after two charges from the same service, or from renewal emails.
          </p>
        </Block>
      </div>
    );
  }

  // Last charges are at most a year old (yearly cycle), plus a few days of slack.
  const txs = await listTransactions(sb, addDays(today, -400), today);
  const { yearlyPaise, monthlyPaise, count } = subsSummary(subs);
  const upcoming = upcomingRenewals(subs, today);

  return (
    <div className="band bento">
      <Block span={5} tone="ink">
        <p className="lab">You pay for subscriptions</p>
        <h1>{formatINR(yearlyPaise)} a year on subscriptions</h1>
        <p className="lab" style={{ marginTop: 10 }}>
          {formatINR(monthlyPaise)} a month across {count} {count === 1 ? "subscription" : "subscriptions"}
        </p>
      </Block>
      <Block span={7}>
        <h2>Upcoming renewals</h2>
        {upcoming.length === 0 ? (
          <p className="sub">Nothing renews in the next 30 days.</p>
        ) : (
          <ul className="list">
            {upcoming.map(({ sub, date }) => (
              <li key={sub.id} className="row">
                <span className="when">{formatDayMon(date)}</span>
                <span className="nm">{cleanLabel(sub.name)}</span>
                <span className="amt">{formatINR(sub.amountPaise)}</span>
              </li>
            ))}
          </ul>
        )}
      </Block>
      {subs.map((s) => {
        const txId = lastChargeTxId(s, txs);
        return (
          <SubscriptionTile key={s.id} sub={s} flags={subFlags(s, subs, today)} chargeHref={txId ? `/?tx=${txId}&from=${encodeURIComponent("/subscriptions")}` : null} />
        );
      })}
    </div>
  );
}

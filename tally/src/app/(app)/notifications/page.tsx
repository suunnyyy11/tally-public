import { Block } from "@/components/Block";
import { InboxList, type InboxItem } from "@/components/InboxList";
import { createServerSupabase } from "@/lib/supabase/server";
import { listNotifications } from "@/lib/data/notifications";
import { formatDayMon, toISTDate } from "@/lib/money/dates";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const sb = await createServerSupabase();
  const items: InboxItem[] = (await listNotifications(sb, { limit: 100 })).map((n) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    href: n.href,
    when: formatDayMon(toISTDate(new Date(n.createdAt))),
    read: n.readAt !== null,
  }));
  return (
    <div className="band bento">
      <Block span={12}>
        {items.length === 0 ? (
          <>
            <h1>Notifications</h1>
            <p className="status">Nothing new. Tally will tell you about renewals, budgets and anything unusual here.</p>
          </>
        ) : (
          <InboxList items={items} />
        )}
      </Block>
    </div>
  );
}

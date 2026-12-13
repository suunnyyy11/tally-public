"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  dismissNotificationAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/app/(app)/actions";
import { NOTIFICATIONS_CHANGED } from "@/components/Bell";
import { safeInternalHref } from "@/lib/notify/poll";

export type InboxItem = {
  id: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  when: string;
  read: boolean;
};

const changed = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

export function InboxList({ items }: { items: InboxItem[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setError(r.error ?? "Something went wrong. Try again.");
        return;
      }
      changed();
      router.refresh();
      after?.();
    });
  }

  const open = (it: InboxItem) => {
    const href = safeInternalHref(it.href);
    if (it.read) {
      if (href) router.push(href);
      return;
    }
    run(() => markNotificationReadAction(it.id), () => {
      if (href) router.push(href);
    });
  };

  const anyUnread = items.some((i) => !i.read);

  return (
    <>
      <div className="inbox-head">
        <h1>Notifications</h1>
        <button type="button" className="btn" disabled={pending || !anyUnread} onClick={() => run(() => markAllNotificationsReadAction())}>
          Mark all read
        </button>
      </div>
      {error && <p role="alert" className="s">{error}</p>}
      <ul className="list inbox">
        {items.map((it) => (
          <li key={it.id} className={`nrow${it.read ? " read" : ""}${it.kind === "gmail" ? " alert" : ""}`}>
            <button type="button" className="nmain" disabled={pending} onClick={() => open(it)}>
              <span className="nt clamp">{it.title}</span>
              <span className="ns clamp">{it.body}</span>
              <span className="nw">{it.when}</span>
            </button>
            <button type="button" className="ndis" aria-label={`Dismiss: ${it.title}`} disabled={pending} onClick={() => run(() => dismissNotificationAction(it.id))}>
              Dismiss
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

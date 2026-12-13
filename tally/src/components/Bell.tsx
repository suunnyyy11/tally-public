"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { backoffMs, shouldToast, toastMessage } from "@/lib/notify/poll";

export const NOTIFICATIONS_CHANGED = "tally:notifications-changed";

type Unread = { count: number; newest: { id: string; title: string; createdAt: string } | null; newCount?: number };

/** Top-bar bell. `initialSince` (newest unread created_at, or now) comes from the server, so what was already there is never toasted. */
export function Bell({ initialCount, initialSince }: { initialCount: number; initialSince: string }) {
  const [count, setCount] = useState(initialCount);
  const since = useRef(initialSince);
  const failures = useRef(0);
  const stopped = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inflight = useRef(false);
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const poll = useCallback(async (): Promise<void> => {
    if (stopped.current || inflight.current) return;
    inflight.current = true;
    try {
      const res = await fetch(`/api/notifications/unread?since=${encodeURIComponent(since.current)}`, { cache: "no-store", headers: { Accept: "application/json" } });
      if (res.status === 401) {
        stopped.current = true;
        return;
      }
      if (!res.ok) throw new Error(`status ${res.status}`);
      const data = (await res.json()) as Unread;
      if (typeof data.count !== "number") throw new Error("bad response");
      failures.current = 0;
      const fresh = data.newCount ?? 0;
      if (shouldToast(fresh) && data.newest) {
        toastRef.current.show(toastMessage(data.newest.title, fresh));
        since.current = data.newest.createdAt;
      }
      setCount(data.count);
    } catch {
      failures.current += 1;
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const schedule = () => {
      clearTimeout(timer.current);
      if (stopped.current || cancelled) return;
      timer.current = setTimeout(async () => {
        if (document.visibilityState === "visible") await poll();
        if (!cancelled) schedule();
      }, backoffMs(failures.current));
    };
    const now = async () => {
      if (document.visibilityState !== "visible") return;
      await poll();
      if (!cancelled) schedule();
    };
    const onVisible = () => void now();
    const onChanged = () => void poll();
    schedule();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
    return () => {
      cancelled = true;
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
    };
  }, [poll]);

  return (
    <Link href="/notifications" className="bell" aria-label={`Notifications, ${count} unread`}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.7 21a2 2 0 0 1-3.4 0" />
      </svg>
      {count > 0 && (
        <span className="badge" aria-hidden="true">
          {count > 9 ? "9+" : count}
        </span>
      )}
    </Link>
  );
}

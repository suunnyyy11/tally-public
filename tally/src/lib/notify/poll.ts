/** Pure helpers for the notification bell. */

export const POLL_MS = 60_000;
export const MAX_BACKOFF_MS = 5 * 60_000;

/** Delay before the next poll after `failures` errors in a row: 1, 2, 4 ... minutes, at most 5. */
export function backoffMs(failures: number): number {
  const n = Math.max(0, Math.min(failures, 10));
  return Math.min(POLL_MS * 2 ** n, MAX_BACKOFF_MS);
}

/** A toast when at least one unread item is newer than the newest one already seen. */
export function shouldToast(newCount: number): boolean {
  return newCount >= 1;
}

/** One toast per poll: the newest title, plus how many others came in at the same time. */
export function toastMessage(title: string, arrived: number): string {
  const t = title.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
  return arrived > 1 ? `${t} and ${arrived - 1} more` : t;
}

/** Notification links are in-app paths only. */
export function safeInternalHref(href: string | null): string | null {
  return href !== null && href.startsWith("/") && !href.startsWith("//") && !href.includes("\\") ? href : null;
}

const SINCE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** A strict ISO-8601 timestamp with a zone, as Postgres returns created_at (up to microseconds). */
export function isValidSince(v: string): boolean {
  return SINCE_RE.test(v) && !Number.isNaN(Date.parse(v.replace(" ", "T")));
}

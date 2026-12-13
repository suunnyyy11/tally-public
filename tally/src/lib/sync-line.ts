import { formatDayMon } from "@/lib/money/dates";

const CATCHING_UP_MS = 2 * 24 * 3600_000;

function ist(iso: string): { date: string; time: string } {
  const s = new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
}

/**
 * The Gmail line in Settings. `last_synced_at` is the sync point: during a first or older-month read it sits at the
 * newest email read so far, so an old value means "still catching up", not "stopped".
 */
export function syncLine(lastSyncedAt: string | null, now: Date = new Date()): string {
  if (!lastSyncedAt) return "Not synced yet. The first sync starts within 15 minutes.";
  const { date, time } = ist(lastSyncedAt);
  if (now.getTime() - new Date(lastSyncedAt).getTime() >= CATCHING_UP_MS) {
    return `Reading your older emails: done up to ${formatDayMon(date)} so far. This carries on every 15 minutes by itself.`;
  }
  return `Last synced ${formatDayMon(date)}, ${time} IST.`;
}

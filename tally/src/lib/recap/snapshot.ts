import { formatDayMon, toISTDate } from '@/lib/money/dates';

/**
 * Stored recaps are snapshots: their figures are not recomputed when a refund arrives later.
 * The detail page says so, with the IST date the recap was written.
 */
export function recapSnapshotNote(createdAt: string): string {
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return "Figures as of when this recap was written; later refunds aren't reflected.";
  const ist = toISTDate(d);
  return `Figures as of ${formatDayMon(ist)} ${ist.slice(0, 4)}; later refunds aren't reflected.`;
}

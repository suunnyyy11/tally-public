import type { SupabaseClient } from "@supabase/supabase-js";
import type { RecapData } from "../recap/build";

export type RecapRow = {
  id: string;
  period: "week" | "month";
  periodStart: string;
  periodEnd: string;
  data: RecapData;
  wording: string;
  createdAt: string;
};

const COLUMNS = "id, period, period_start, period_end, data, wording, created_at";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Stored recap JSON is trusted only after this: missing or odd fields become empty or zero, never NaN or a throw. */
export function normalizeRecapData(raw: unknown, fallback?: { period?: "week" | "month"; start?: string; end?: string }): RecapData {
  const d: Record<string, unknown> = isObj(raw) ? raw : {};
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const so = isObj(d.standout) ? d.standout : null;
  const kind = so?.kind === "biggest" || so?.kind === "category_up" || so?.kind === "quiet" ? so.kind : "quiet";
  return {
    period: d.period === "month" || d.period === "week" ? d.period : (fallback?.period ?? "week"),
    start: str(d.start) || fallback?.start || "",
    end: str(d.end) || fallback?.end || "",
    totalPaise: num(d.totalPaise) ?? 0,
    usualPaise: num(d.usualPaise),
    top: list(d.top).flatMap((t) => {
      const paise = isObj(t) ? num(t.paise) : null;
      return isObj(t) && typeof t.name === "string" && paise != null ? [{ categoryId: str(t.categoryId) || t.name, name: t.name, paise }] : [];
    }),
    standout: { kind, text: str(so?.text) },
    renewed: list(d.renewed).flatMap((t) => {
      const paise = isObj(t) ? num(t.paise) : null;
      return isObj(t) && typeof t.name === "string" && paise != null ? [{ name: t.name, paise }] : [];
    }),
    txCount: num(d.txCount) ?? 0,
    highlights: list(d.highlights).filter((h): h is string => typeof h === "string"),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toRecap(r: any): RecapRow {
  const period = r.period === "month" ? "month" : "week";
  return {
    id: r.id, period, periodStart: r.period_start, periodEnd: r.period_end,
    data: normalizeRecapData(r.data, { period, start: r.period_start, end: r.period_end }),
    wording: str(r.wording), createdAt: r.created_at,
  };
}

/** The signed-in user's recaps, newest period first (RLS-scoped client). */
export async function listRecaps(sb: SupabaseClient): Promise<RecapRow[]> {
  const { data, error } = await sb.from("recaps").select(COLUMNS).order("period_start", { ascending: false }).order("period", { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toRecap);
}

/** One recap by id, or null when it does not exist or is not yours. */
export async function getRecap(sb: SupabaseClient, id: string): Promise<RecapRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const { data, error } = await sb.from("recaps").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? toRecap(data) : null;
}

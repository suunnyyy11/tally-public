import type { SupabaseClient } from "@supabase/supabase-js";
import { closestName } from "../money/fuzzy";
import { addDays, daysInMonth, formatDateRange, todayIST } from "../money/dates";
import { MAX_PAISE, parseAmountToPaise } from "../money/format";
import type { Tx } from "../money/types";
import { TX_COLUMNS, toTx, viaOf } from "./transactions";

export const SEARCH_MAX_LEN = 100;
const MAX_RESULTS = 200;

export type SearchFilter = {
  /** Merchant text (case-insensitive substring). */
  text?: string;
  /**
   * A quoted phrase given with other terms ('"Jan Aushadhi" 99'): the merchant must contain it, always, on top of
   * whatever the rest of the query asks (including an `either` amount-or-text).
   */
  phrase?: string;
  /** Exact amount in paise. */
  amountPaise?: number;
  /** Inclusive bounds in paise. */
  minPaise?: number;
  maxPaise?: number;
  categoryId?: string;
  /** Inclusive IST dates, YYYY-MM-DD. */
  from?: string;
  to?: string;
  /**
   * The query was a bare number (or a number then words, or a two-number range): match its amount
   * filter OR its merchant text, not both. Comparisons (>1000) stay amount-only.
   */
  either?: true;
};

type Param = string | string[] | undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AMT = String.raw`₹?\s*\d[\d,]*(?:\.\d{1,2})?`;
const RANGE = new RegExp(String.raw`^(${AMT})\s*[-–—]\s*(${AMT})$`);
const COMPARE = new RegExp(String.raw`^(>=|<=|>|<)\s*(${AMT})$`);
const SINGLE = new RegExp(String.raw`^${AMT}$`);
/** A number then words: "99 store". */
const LEADING = new RegExp(String.raw`^(${AMT})\s+\S`);

const MIN_YEAR = 1900;
const MAX_YEAR = 2100;
const first = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : "");

function cleanText(raw: string): string {
  const spaced = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  return [...spaced].slice(0, SEARCH_MAX_LEN).join("").trim();
}

function validDate(s: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  const year = Number(s.slice(0, 4));
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

function paiseOf(s: string): number | null {
  const r = parseAmountToPaise(s);
  return r.ok && r.paise <= MAX_PAISE ? r.paise : null;
}

// ---- date words ----------------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};
type Range = { from: string; to: string };

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const monthRange = (y: number, m: number): Range => ({ from: iso(y, m, 1), to: iso(y, m, daysInMonth({ year: y, month: m })) });
const yearOf = (t: string | undefined) => (t && /^\d{4}$/.test(t) && Number(t) >= MIN_YEAR && Number(t) <= MAX_YEAR ? Number(t) : null);
const dayOf = (t: string | undefined) => (t && /^\d{1,2}$/.test(t) && Number(t) >= 1 && Number(t) <= 31 ? Number(t) : null);
const monthOfToken = (t: string | undefined) => (t ? (MONTHS[t] ?? null) : null);

function dayRange(y: number, m: number, d: number): Range | null {
  if (d > daysInMonth({ year: y, month: m })) return null;
  const s = iso(y, m, d);
  return { from: s, to: s };
}

/** A day and month with no year: the most recent such date not after today. */
function recentDay(m: number, d: number, today: string): Range | null {
  const y = Number(today.slice(0, 4));
  const r = dayRange(y, m, d);
  if (r && r.from <= today) return r;
  return dayRange(y - 1, m, d);
}

/** A month with no year: the most recent such month not in the future. */
function recentMonth(m: number, today: string): Range {
  const y = Number(today.slice(0, 4));
  return m <= Number(today.slice(5, 7)) ? monthRange(y, m) : monthRange(y - 1, m);
}

function mondayOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((dow + 6) % 7));
}

/**
 * Tries a date expression starting at token i. Returns the range and how many tokens it used, or `invalid` for
 * a day and month that do not exist ("31 feb"): the query is then plain text.
 */
function dateAt(tok: string[], i: number, today: string): { range: Range; used: number } | { invalid: true } | null {
  const [a, b, c] = [tok[i], tok[i + 1], tok[i + 2]];
  if (a === "today") return { range: { from: today, to: today }, used: 1 };
  if (a === "yesterday") {
    const y = addDays(today, -1);
    return { range: { from: y, to: y }, used: 1 };
  }
  if ((a === "this" || a === "last") && b === "week") {
    const mon = addDays(mondayOf(today), a === "last" ? -7 : 0);
    return { range: { from: mon, to: addDays(mon, 6) }, used: 2 };
  }
  if ((a === "this" || a === "last") && b === "month") {
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    if (a === "this") return { range: monthRange(y, m), used: 2 };
    return { range: m === 1 ? monthRange(y - 1, 12) : monthRange(y, m - 1), used: 2 };
  }
  if (a === "last" && b && /^\d{1,4}$/.test(b) && (c === "days" || c === "day") && Number(b) >= 1) {
    return { range: { from: addDays(today, -(Number(b) - 1)), to: today }, used: 3 };
  }
  // 12 dec [2025]
  const da = dayOf(a);
  const mb = monthOfToken(b);
  if (da !== null && mb !== null) {
    const y = yearOf(c);
    const r = y !== null ? dayRange(y, mb, da) : recentDay(mb, da, today);
    return r ? { range: r, used: y !== null ? 3 : 2 } : { invalid: true };
  }
  // dec 12 [2025] | dec 2025 | dec
  const ma = monthOfToken(a);
  if (ma !== null) {
    const db = dayOf(b);
    if (db !== null) {
      const y = yearOf(c);
      const r = y !== null ? dayRange(y, ma, db) : recentDay(ma, db, today);
      return r ? { range: r, used: y !== null ? 3 : 2 } : { invalid: true };
    }
    const y = yearOf(b);
    if (y !== null) return { range: monthRange(y, ma), used: 2 };
    // A month word alone is a date only at either end of the query: "big may sale" is a shop.
    if (i !== 0 && i !== tok.length - 1) return null;
    return { range: recentMonth(ma, today), used: 1 };
  }
  return null;
}

/**
 * Finds the first date expression among the standalone words of `q` (case-insensitive; "Mayur" or
 * "decathlon" never match) and returns it with the remaining words.
 */
function extractDates(q: string, today: string): { range: Range | null; rest: string; plain?: true } {
  if (q === "") return { range: null, rest: q };
  const words = q.split(" ");
  const tok = words.map((w) => w.toLowerCase().replace(/,$/, ""));
  for (let i = 0; i < tok.length; i++) {
    const hit = dateAt(tok, i, today);
    if (hit && "invalid" in hit) return { range: null, rest: q, plain: true };
    if (hit) return { range: hit.range, rest: [...words.slice(0, i), ...words.slice(i + hit.used)].join(" ").trim() };
  }
  return { range: null, rest: q };
}

/** Splits out "quoted phrases": they are always merchant text, never dates or amounts. */
function splitQuoted(q: string): { quoted: string[]; rest: string } {
  const quoted: string[] = [];
  const rest = q.replace(/"([^"]*)"/g, (_, inner: string) => {
    if (inner.trim()) quoted.push(inner.trim());
    return " ";
  });
  return { quoted, rest: rest.replace(/\s+/g, " ").trim() };
}

/** Amount/text part of the query. */
function parseQuery(q: string, out: SearchFilter): void {
  let m: RegExpExecArray | null;
  if ((m = RANGE.exec(q))) {
    const x = paiseOf(m[1]);
    const y = paiseOf(m[2]);
    if (x != null && y != null) {
      out.minPaise = Math.min(x, y);
      out.maxPaise = Math.max(x, y);
      out.text = q; // "7-11" is also a shop name
      out.either = true;
    } else out.text = q;
  } else if ((m = COMPARE.exec(q))) {
    const p = paiseOf(m[2]);
    if (p == null) out.text = q;
    else if (m[1] === ">") out.minPaise = p + 1;
    else if (m[1] === ">=") out.minPaise = p;
    else if (m[1] === "<") out.maxPaise = p - 1;
    else out.maxPaise = p;
  } else if (SINGLE.test(q) || LEADING.test(q)) {
    const p = paiseOf(SINGLE.test(q) ? q : LEADING.exec(q)![1]);
    out.text = q;
    if (p != null) {
      out.amountPaise = p;
      out.either = true; // "99" is a price or the "99 Store"
    }
  } else out.text = q;
}

type ParseOpts = { ignored?: true; today?: string };

/**
 * Pure: turns the History form's query-string values into a filter. Invalid parts are dropped, never thrown.
 * Date words in `q` ("dec", "12 dec 2025", "last week", "last 7 days"...) become from/to, relative to
 * `opts.today` (IST, default today), and leave the text; explicit from/to fields win over them.
 */
export function parseSearch(params: { q?: Param; category?: Param; from?: Param; to?: Param }): SearchFilter;
export function parseSearch(
  params: { q?: Param; category?: Param; from?: Param; to?: Param },
  opts: ParseOpts & { ignored: true },
): SearchFilter & { ignoredDate: boolean };
export function parseSearch(params: { q?: Param; category?: Param; from?: Param; to?: Param }, opts: ParseOpts): SearchFilter;
export function parseSearch(
  params: { q?: Param; category?: Param; from?: Param; to?: Param },
  opts: ParseOpts = {},
): SearchFilter & { ignoredDate?: boolean } {
  const out: SearchFilter & { ignoredDate?: boolean } = {};
  const today = opts.today ?? todayIST();
  const { quoted, rest: unquoted } = splitQuoted(cleanText(first(params.q)));
  const { range: words, rest, plain } = extractDates(unquoted, today);
  if (plain || (quoted.length > 0 && !rest)) {
    const text = [...quoted, rest].filter(Boolean).join(" ");
    if (text) out.text = text;
  } else {
    if (quoted.length > 0) out.phrase = quoted.join(" ");
    if (rest) parseQuery(rest, out);
  }
  const cat = first(params.category).trim();
  if (UUID.test(cat)) out.categoryId = cat;
  const rawFrom = first(params.from).trim();
  const rawTo = first(params.to).trim();
  let from = validDate(rawFrom);
  let to = validDate(rawTo);
  if (opts.ignored) out.ignoredDate = (rawFrom !== "" && !from) || (rawTo !== "" && !to);
  if (from && to && from > to) [from, to] = [to, from];
  if (!from && !to && words) {
    from = words.from;
    to = words.to;
  }
  if (from) out.from = from;
  if (to) out.to = to;
  return out;
}

/** "Showing 1–31 Dec 2026" for the dates in effect, or null when there are none. */
export function describeRange(f: SearchFilter): string | null {
  if (f.from && f.to) return `Showing ${formatDateRange(f.from, f.to)}`;
  if (f.from) return `Showing from ${formatDateRange(f.from, f.from)}`;
  if (f.to) return `Showing up to ${formatDateRange(f.to, f.to)}`;
  return null;
}

export function hasFilter(f: SearchFilter): boolean {
  return Object.keys(f).some((k) => k !== "ignoredDate");
}

/**
 * ILIKE pattern for a substring match: `%` `_` and `\` in the text are escaped so they match literally.
 * PostgREST turns `*` into `%` before it reaches Postgres and offers no way to escape it, so `*` becomes `_`
 * (one-character wildcard, which still matches a literal star).
 */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_")}%`;
}

type Row = Tx & { createdAt: string };

async function runQuery(sb: SupabaseClient, filter: SearchFilter, cap: number): Promise<Row[]> {
  let q = sb.from("transactions").select(`${TX_COLUMNS}, created_at, transaction_emails(processed_emails(sender))`);
  if (filter.phrase) q = q.ilike("merchant", likePattern(filter.phrase));
  if (filter.text) q = q.ilike("merchant", likePattern(filter.text));
  if (filter.amountPaise != null) q = q.eq("amount_paise", filter.amountPaise);
  if (filter.minPaise != null) q = q.gte("amount_paise", filter.minPaise);
  if (filter.maxPaise != null) q = q.lte("amount_paise", filter.maxPaise);
  if (filter.categoryId) q = q.eq("category_id", filter.categoryId);
  if (filter.from) q = q.gte("occurred_on", filter.from);
  if (filter.to) q = q.lte("occurred_on", filter.to);
  const { data, error } = await q
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(cap);
  if (error) throw error;
  return (data ?? []).map((r) => ({ ...toTx(r), via: viaOf(r), createdAt: String(r.created_at) }));
}

/**
 * Search the signed-in user's transactions (RLS-scoped client). User text only ever travels as a bound filter
 * value. An `either` filter runs two bound queries (amount, merchant text) and merges them by id: user text is
 * never spliced into an .or() expression.
 */
export async function searchTransactions(sb: SupabaseClient, filter: SearchFilter, limit = 100): Promise<Tx[]> {
  const cap = Math.max(1, Math.min(Math.floor(limit) || 100, MAX_RESULTS));
  let rows: Row[];
  if (filter.either && filter.text) {
    const { text, amountPaise, minPaise, maxPaise, either: _e, ...common } = filter;
    void _e;
    const [byAmount, byText] = await Promise.all([
      runQuery(sb, { ...common, amountPaise, minPaise, maxPaise }, cap),
      runQuery(sb, { ...common, text }, cap),
    ]);
    const seen = new Map<string, Row>();
    for (const r of [...byAmount, ...byText]) if (!seen.has(r.id)) seen.set(r.id, r);
    rows = [...seen.values()]
      .sort((a, b) => b.date.localeCompare(a.date) || Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, cap);
  } else {
    rows = await runQuery(sb, filter, cap);
  }
  return rows.map(({ createdAt: _c, ...t }) => {
    void _c;
    return t;
  });
}

/**
 * For a text search that found nothing: the shop name it most likely meant ("chroma" -> "Croma"), from the user's
 * own recent transactions, most-used first. RLS-scoped. Null when nothing is close.
 */
export async function suggestMerchant(sb: SupabaseClient, text: string): Promise<string | null> {
  const { data, error } = await sb
    .from("transactions")
    .select("merchant")
    .not("merchant", "is", null)
    .order("occurred_on", { ascending: false })
    .limit(2000);
  if (error) return null;
  const counts = new Map<string, number>();
  for (const r of data ?? []) {
    const m = (r.merchant as string).trim();
    if (m) counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  const names = [...counts].sort((a, b) => b[1] - a[1]).map(([m]) => m);
  return closestName(text, names);
}

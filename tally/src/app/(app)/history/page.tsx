import Link from "next/link";
import { Block } from "@/components/Block";
import { RecapCard } from "@/components/RecapCard";
import { SearchBox } from "@/components/SearchBox";
import { TxList } from "@/components/TxList";
import { listCategories } from "@/lib/data/categories";
import { listRecaps } from "@/lib/data/recaps";
import { SEARCH_MAX_LEN, describeRange, hasFilter, parseSearch, searchTransactions, suggestMerchant } from "@/lib/data/search";
import { todayIST } from "@/lib/money/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { Empty } from "@/components/Empty";

const LIMIT = 100;
type Param = string | string[] | undefined;
const one = (v: Param) => (typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? "") : "");

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: Param; category?: Param; from?: Param; to?: Param }>;
}) {
  const sp = await searchParams;
  const { ignoredDate, ...filter } = parseSearch(sp, { ignored: true });
  const searching = hasFilter(filter);
  // The date boxes show only dates the user typed there; dates read from words in the query show as a line.
  const explicit = parseSearch({ from: sp.from, to: sp.to });
  const range = searching ? describeRange(filter) : null;
  const sb = await createServerSupabase();
  const [categories, found, recaps] = await Promise.all([
    listCategories(sb),
    searching ? searchTransactions(sb, filter, LIMIT) : Promise.resolve(null),
    searching ? Promise.resolve(null) : listRecaps(sb),
  ]);
  // Nothing found for a word: try the shop name it was probably meant to be ("chroma" -> "Croma").
  let meant: string | null = null;
  let results = found;
  if (found && found.length === 0 && filter.text) {
    meant = await suggestMerchant(sb, filter.text);
    if (meant) {
      const { either: _e, amountPaise: _a, minPaise: _mi, maxPaise: _ma, ...rest } = filter;
      void _e; void _a; void _mi; void _ma;
      results = await searchTransactions(sb, { ...rest, text: meant }, LIMIT);
      if (results.length === 0) meant = null;
    }
  }
  const values = {
    q: [...one(sp.q)].slice(0, SEARCH_MAX_LEN).join(""),
    category: filter.categoryId ?? "",
    from: explicit.from ?? "",
    to: explicit.to ?? "",
  };
  const today = todayIST();
  const qs = new URLSearchParams();
  if (values.q) qs.set("q", values.q);
  if (values.category) qs.set("category", values.category);
  if (values.from) qs.set("from", values.from);
  if (values.to) qs.set("to", values.to);
  const here = `/history?${qs.toString()}`;

  return (
    <div className="band bento">
      <Block span={12}>
        <p className="lab">History</p>
        <SearchBox categories={categories} values={values} />
        {range && <p className="sub" data-testid="search-range">{range}</p>}
        {ignoredDate && <p className="sub" role="status">Ignored an invalid date.</p>}
      </Block>
      {results ? (
        <Block span={12}>
          <h2>
            {results.length === 0
              ? "No matches"
              : `${results.length === LIMIT ? `Latest ${LIMIT}` : results.length} ${results.length === 1 ? "match" : "matches"}`}
          </h2>
          {meant && (
            <p className="sub" role="status" data-testid="did-you-mean">
              Nothing for “{filter.text}”. Showing {meant}.
            </p>
          )}
          {results.length === 0 ? (
            <Empty>Nothing matches that search. Try fewer filters.</Empty>
          ) : (
            <TxList txs={results} categories={categories} today={today} txHref={(id) => `/?tx=${id}&from=${encodeURIComponent(here)}`} />
          )}
          <p className="sub" style={{ marginTop: 12 }}>
            <Link href="/history">Clear search</Link>
          </p>
        </Block>
      ) : recaps && recaps.length > 0 ? (
        recaps.map((r) => <RecapCard key={r.id} recap={r} href={`/history/${r.id}`} />)
      ) : (
        <Block span={12}>
          <Empty>Your first weekly recap arrives on Sunday.</Empty>
        </Block>
      )}
    </div>
  );
}

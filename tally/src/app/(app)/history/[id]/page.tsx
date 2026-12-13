import Link from "next/link";
import { notFound } from "next/navigation";
import { Block } from "@/components/Block";
import { RecapCard } from "@/components/RecapCard";
import { TxList } from "@/components/TxList";
import { listCategories } from "@/lib/data/categories";
import { getRecap } from "@/lib/data/recaps";
import { listTransactions } from "@/lib/data/transactions";
import { todayIST } from "@/lib/money/dates";
import { recapSnapshotNote } from "@/lib/recap/snapshot";
import { createServerSupabase } from "@/lib/supabase/server";
import { Empty } from "@/components/Empty";

export default async function RecapDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sb = await createServerSupabase();
  const recap = await getRecap(sb, id);
  if (!recap) notFound();
  const [txs, categories] = await Promise.all([
    listTransactions(sb, recap.periodStart, recap.periodEnd),
    listCategories(sb),
  ]);
  const range = `from=${recap.periodStart}&to=${recap.periodEnd}`;
  return (
    <div className="band bento">
      <Block span={12}>
        <Link href="/history" className="lab">
          ← History
        </Link>
      </Block>
      <RecapCard recap={recap} />
      <Block span={12}>
        <p className="sub">{recapSnapshotNote(recap.createdAt)}</p>
      </Block>
      <Block span={12}>
        <h2>Transactions in this period</h2>
        {txs.length === 0 ? (
          <Empty>No transactions in this period.</Empty>
        ) : (
          <TxList txs={txs} categories={categories} today={todayIST()} txHref={(t) => `/?tx=${t}&from=${encodeURIComponent(`/history/${recap.id}`)}`} />
        )}
        <p className="sub" style={{ marginTop: 12 }}>
          <Link href={`/history?${range}`}>Search within these dates</Link>
        </p>
      </Block>
    </div>
  );
}

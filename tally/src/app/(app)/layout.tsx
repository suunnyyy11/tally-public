import type { ReactNode } from "react";
import Link from "next/link";
import { Bell } from "@/components/Bell";
import { Nav } from "@/components/Nav";
import { ToastProvider } from "@/components/Toast";
import { QuickAddFab } from "@/components/QuickAddFab";
import { createServerSupabase } from "@/lib/supabase/server";
import { listCategories } from "@/lib/data/categories";
import { lastUsedCategoryIds } from "@/lib/data/transactions";
import { unreadSummary } from "@/lib/data/notifications";
import { BrandMark } from "@/components/BrandMark";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const sb = await createServerSupabase();
  const [categories, lastUsedIds, unread] = await Promise.all([
    listCategories(sb),
    lastUsedCategoryIds(sb, 10),
    unreadSummary(sb).catch(() => ({ count: 0, newest: null })), // the bell is not worth failing a page for
  ]);
  return (
    <ToastProvider>
      <header className="top">
        <div className="wrap">
          <div className="brand"><BrandMark />Tally</div>
          <Nav />
          <Bell initialCount={unread.count} initialSince={unread.newest?.createdAt ?? new Date().toISOString()} />
          <Link href="/settings" className="settings-link">Settings</Link>
        </div>
      </header>
      <main className="wrap">{children}</main>
      <QuickAddFab categories={categories} lastUsedIds={lastUsedIds} />
    </ToastProvider>
  );
}

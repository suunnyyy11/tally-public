import type { SupabaseClient } from "@supabase/supabase-js";

export type HeadsUp = {
  id: string;
  kind: "payment_failed" | "over_limit" | "bill_due";
  title: string;
  amountPaise: number | null;
  dueOn: string | null;
  receivedOn: string;
  gmailId: string;
};

/**
 * Warnings to show for a month: those received in it, plus (for the current month) any bill still to come.
 * Dismissed ones are left out. RLS-scoped.
 */
export async function listHeadsUps(sb: SupabaseClient, from: string, to: string, today: string): Promise<HeadsUp[]> {
  const { data, error } = await sb
    .from("mail_alerts")
    .select("id, kind, title, amount_paise, due_on, received_on, gmail_id")
    .is("dismissed_at", null)
    .or(`and(received_on.gte.${from},received_on.lte.${to}),due_on.gte.${today}`)
    .order("received_on", { ascending: false })
    .limit(20);
  if (error) throw error;
  return (data ?? []).map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    amountPaise: r.amount_paise === null ? null : Number(r.amount_paise),
    dueOn: r.due_on,
    receivedOn: r.received_on,
    gmailId: r.gmail_id,
  }));
}

export async function dismissHeadsUp(sb: SupabaseClient, id: string): Promise<void> {
  const { error } = await sb.from("mail_alerts").update({ dismissed_at: new Date().toISOString() }).eq("id", id);
  if (error) throw error;
}

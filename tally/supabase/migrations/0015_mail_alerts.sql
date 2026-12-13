-- Heads-up warnings read from email: a payment that failed, a card over its limit, a bill or autopay coming due.
-- Only these fields are kept, never the email. Written by the sync (service role); users read and dismiss their own.
create table public.mail_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  gmail_id text not null,
  kind text not null check (kind in ('payment_failed', 'over_limit', 'bill_due')),
  title text not null check (char_length(title) <= 120),
  source text not null check (char_length(source) <= 40),
  amount_paise bigint check (amount_paise > 0),
  due_on date,
  received_on date not null,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, gmail_id)
);
create index mail_alerts_user_received_idx on public.mail_alerts (user_id, received_on desc);
alter table public.mail_alerts enable row level security;
revoke all on public.mail_alerts from anon, authenticated;
grant select on public.mail_alerts to authenticated;
grant update (dismissed_at) on public.mail_alerts to authenticated;
create policy mail_alerts_select_own on public.mail_alerts for select to authenticated
  using (user_id = (select auth.uid()));
create policy mail_alerts_update_own on public.mail_alerts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Engagement: subscriptions, notifications, recaps. Every table is RLS-protected by user_id.

-- Subscriptions are detected by code (service role) and edited by the user (confirm, dismiss, rename).
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  merchant_key text not null,
  name text not null,
  amount_paise bigint not null check (amount_paise >= 0),
  cycle text not null check (cycle in ('monthly', 'yearly')),
  next_renewal date,
  -- Null for a subscription known only from a trial email (nothing charged yet).
  last_charged_on date,
  previous_amount_paise bigint check (previous_amount_paise is null or previous_amount_paise >= 0),
  trial_ends_on date,
  -- True once the user typed a renewal date; detection then leaves next_renewal alone until a newer charge passes it.
  renewal_set_by_user boolean not null default false,
  -- True once the user typed an amount; detection then leaves amount and previous amount alone until a charge differs clearly.
  amount_set_by_user boolean not null default false,
  status text not null default 'detected' check (status in ('detected', 'confirmed', 'dismissed')),
  unique (user_id, merchant_key)
);
alter table public.subscriptions enable row level security;
revoke all on public.subscriptions from anon;
create policy subscriptions_own on public.subscriptions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Notifications are written only by the daily job (service role). A user may read their own and
-- set read_at / dismissed_at on them (column-level grant), nothing else.
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('renewal', 'trial', 'price_rise', 'overlap', 'pace', 'budget80', 'budget100', 'unusual', 'double_charge', 'recap', 'gmail')),
  title text not null,
  body text not null,
  href text,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  dismissed_at timestamptz,
  -- IST date of a suggestion-type notification (null for exempt kinds: renewal, trial, recap, gmail).
  notify_day date,
  unique (user_id, dedupe_key)
);
-- At most one suggestion-type notification per user per day, enforced by the database.
create unique index notifications_one_suggestion_per_day on public.notifications (user_id, notify_day) where notify_day is not null;
create index notifications_user_created_idx on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at, dismissed_at) on public.notifications to authenticated;
create policy notifications_select_own on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));
create policy notifications_update_own on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Recaps are written only by the daily job (service role); users read their own.
create table public.recaps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  period text not null check (period in ('week', 'month')),
  period_start date not null,
  period_end date not null,
  data jsonb not null,
  wording text not null,
  created_at timestamptz not null default now(),
  unique (user_id, period, period_start)
);
alter table public.recaps enable row level security;
revoke all on public.recaps from anon, authenticated;
grant select on public.recaps to authenticated;
create policy recaps_select_own on public.recaps for select to authenticated
  using (user_id = (select auth.uid()));

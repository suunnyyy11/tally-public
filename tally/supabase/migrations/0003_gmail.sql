-- Gmail ingestion data. Token table is service-role only; users read status through a view.

create table public.gmail_connections (
  user_id uuid primary key references auth.users (id) on delete cascade,
  refresh_token_enc text not null,
  status text not null default 'connected' check (status in ('connected', 'expired', 'disconnected')),
  email text,
  connected_at timestamptz not null default now(),
  last_synced_at timestamptz,
  -- Per-user sync lock: set while a sync runs, taken over after 10 minutes. Never exposed by the status view.
  sync_started_at timestamptz
);
alter table public.gmail_connections enable row level security;
-- No policies for authenticated/anon, and no grants either: service role only.
revoke all on public.gmail_connections from anon, authenticated;

-- Owner-privileged view (not security_invoker) so users need no access to the base table.
-- It never selects refresh_token_enc and filters to the caller's own row.
create view public.gmail_connection_status as
  select user_id, status, email, connected_at, last_synced_at
  from public.gmail_connections
  where user_id = (select auth.uid());
revoke all on public.gmail_connection_status from anon, authenticated;
grant select on public.gmail_connection_status to authenticated;

create table public.processed_emails (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  gmail_id text not null,
  sender text,
  subject text,
  received_on date,
  excerpt text,
  status text not null check (status in ('transaction', 'skipped', 'failed', 'hint')),
  hint jsonb,
  created_at timestamptz not null default now(),
  check (excerpt is null or char_length(excerpt) <= 300),
  unique (user_id, gmail_id)
);
alter table public.processed_emails enable row level security;
create policy processed_emails_select_own on public.processed_emails for select to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.processed_emails from anon, authenticated;
revoke all on public.processed_emails from anon;

alter table public.transactions
  add column refund_of uuid references public.transactions (id) on delete set null,
  add column order_ref text,
  add column confidence text check (confidence in ('high', 'medium', 'low'));
create index transactions_refund_of_idx on public.transactions (refund_of) where refund_of is not null;
create index transactions_user_order_ref_idx on public.transactions (user_id, order_ref) where order_ref is not null;

-- refund_of may only point at a transaction of the same user. Security definer so the check sees the
-- referenced row even when RLS hides it (another user's row must be found, then refused).
create function public.guard_refund_of_same_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.refund_of is not null and not exists (
    select 1 from public.transactions t where t.id = new.refund_of and t.user_id = new.user_id
  ) then
    raise exception 'refund_of must reference a transaction of the same user' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_refund_of_same_user() from public, anon, authenticated;
create trigger guard_refund_of_same_user
before insert or update of refund_of, user_id on public.transactions
for each row execute function public.guard_refund_of_same_user();

create table public.transaction_emails (
  user_id uuid not null references auth.users (id) on delete cascade,
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  email_id uuid not null references public.processed_emails (id) on delete cascade,
  primary key (transaction_id, email_id)
);
create index transaction_emails_email_idx on public.transaction_emails (email_id);
create index transaction_emails_user_idx on public.transaction_emails (user_id);
alter table public.transaction_emails enable row level security;
create policy transaction_emails_select_own on public.transaction_emails for select to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on public.transaction_emails from anon, authenticated;
revoke all on public.transaction_emails from anon;

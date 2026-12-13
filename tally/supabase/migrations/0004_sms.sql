-- UPI SMS forwarding. Both tables are service-role only (no grants, no policies).

create table public.sms_tokens (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- SHA-256 hex of the bearer token; the token itself is shown once and never stored.
  token_hash text not null unique,
  created_at timestamptz not null default now()
);
alter table public.sms_tokens enable row level security;
revoke all on public.sms_tokens from anon, authenticated;

-- Per-user ingest lock for SMS writes. A Gmail sync takes this too (see claimSyncLock),
-- so the two cannot write one user's transactions at the same time. Stale after 10 minutes.
create table public.ingest_locks (
  user_id uuid primary key references auth.users (id) on delete cascade,
  started_at timestamptz not null
);
alter table public.ingest_locks enable row level security;
revoke all on public.ingest_locks from anon, authenticated;

-- Rate-limit lookups count a user's recent SMS rows.
create index processed_emails_user_sender_created_idx on public.processed_emails (user_id, sender, created_at);

-- The bank's UPI reference, set only from an SMS. Two rows with different non-null refs are different payments.
alter table public.transactions add column upi_ref text;
create index transactions_user_upi_ref_idx on public.transactions (user_id, upi_ref) where upi_ref is not null;

-- SMS that could not be processed yet (lock busy or extractor down). Service role only; drained oldest first.
create table public.sms_pending (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  msg_id text not null,
  text text not null check (char_length(text) <= 1000),
  received_on date not null,
  created_at timestamptz not null default now(),
  unique (user_id, msg_id)
);
alter table public.sms_pending enable row level security;
revoke all on public.sms_pending from anon, authenticated;

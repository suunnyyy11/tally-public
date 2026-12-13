-- One row per sync run: how many emails were read, how many by a fixed pattern and how many needed the AI,
-- what was added, and any error. Written by the sync (service role); users read their own.
create table public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  started_at timestamptz not null,
  finished_at timestamptz not null default now(),
  status text not null check (status in ('ok', 'expired', 'busy', 'failed')),
  emails_read int not null default 0,
  by_parser int not null default 0,
  by_ai int not null default 0,
  added int not null default 0,
  linked int not null default 0,
  flagged int not null default 0,
  error text check (char_length(error) <= 1000)
);
create index sync_runs_user_started_idx on public.sync_runs (user_id, started_at desc);
alter table public.sync_runs enable row level security;
revoke all on public.sync_runs from anon, authenticated;
grant select on public.sync_runs to authenticated;
create policy sync_runs_select_own on public.sync_runs for select to authenticated
  using (user_id = (select auth.uid()));

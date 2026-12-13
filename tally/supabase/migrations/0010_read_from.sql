-- How far back Tally reads a user's Gmail. The first sync starts on the 1st of last month; the user can ask
-- for one more month at a time from Settings.
--   read_from:     the earliest date asked for (shown in Settings).
--   backfill_from: set when an older month was asked for and not yet fully read; the next complete sync
--                  clears it.
alter table public.gmail_connections add column read_from date, add column backfill_from date;

create or replace view public.gmail_connection_status as
  select user_id, status, email, connected_at, last_synced_at, read_from, backfill_from
  from public.gmail_connections
  where user_id = (select auth.uid());
revoke all on public.gmail_connection_status from anon, authenticated;
grant select on public.gmail_connection_status to authenticated;

-- Which version of the privacy page each user agreed to, and when. One row per user; agreeing again to a
-- newer version overwrites it. Deleting the account (auth.users) deletes the row.
create table public.user_consents (
  user_id uuid primary key references auth.users (id) on delete cascade,
  version text not null check (char_length(version) between 1 and 40),
  consented_at timestamptz not null default now()
);
alter table public.user_consents enable row level security;
revoke all on public.user_consents from anon, authenticated;
grant select, insert, update on public.user_consents to authenticated;

create policy user_consents_select_own on public.user_consents for select to authenticated
  using (user_id = (select auth.uid()));
create policy user_consents_insert_own on public.user_consents for insert to authenticated
  with check (user_id = (select auth.uid()));
-- Needed for the upsert when a user agrees to a newer version.
create policy user_consents_update_own on public.user_consents for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- The server decides when consent was given: whatever the client sends for consented_at is replaced,
-- so it cannot be backdated.
create function public.user_consents_set_time() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.consented_at := now();
  return new;
end;
$$;
create trigger user_consents_set_time before insert or update on public.user_consents
  for each row execute function public.user_consents_set_time();

-- Money moved between the user's own accounts.
--   transfer_side: 'out' or 'in' on a row Tally or the user turned into a transfer, so "Not a transfer" can
--                  put it back as a spend or income.
--   transfer_pair: the other half when Tally paired money leaving one account with the same amount arriving
--                  in another.
--   no_pair:       the user said this is not a transfer; Tally never pairs it again.
alter table public.transactions
  add column transfer_side text check (transfer_side in ('out', 'in')),
  add column transfer_pair uuid references public.transactions (id) on delete set null,
  add column no_pair boolean not null default false;

-- Payees and payers the user said are their own accounts: payments to or from them are always transfers.
create table public.own_accounts (
  user_id uuid not null references auth.users (id) on delete cascade,
  merchant_key text not null check (char_length(merchant_key) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (user_id, merchant_key)
);
alter table public.own_accounts enable row level security;
revoke all on public.own_accounts from anon, authenticated;
grant select, insert, delete on public.own_accounts to authenticated;
create policy own_accounts_select_own on public.own_accounts for select to authenticated
  using (user_id = (select auth.uid()));
create policy own_accounts_insert_own on public.own_accounts for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy own_accounts_delete_own on public.own_accounts for delete to authenticated
  using (user_id = (select auth.uid()));

-- transfer_pair may only point at a transaction of the same user (same pattern as refund_of).
create function public.guard_transfer_pair_same_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.transfer_pair is not null and not exists (
    select 1 from public.transactions t where t.id = new.transfer_pair and t.user_id = new.user_id
  ) then
    raise exception 'transfer_pair must reference a transaction of the same user' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_transfer_pair_same_user() from public, anon, authenticated;
create trigger guard_transfer_pair_same_user
before insert or update of transfer_pair, user_id on public.transactions
for each row execute function public.guard_transfer_pair_same_user();

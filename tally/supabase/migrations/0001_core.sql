-- Core schema. Money is integer paise (bigint). Every table is RLS-protected by user_id.

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('spend', 'income')),
  sort int not null default 0,
  is_system boolean not null default false,
  unique (user_id, name),
  unique (user_id, id)
);

-- Composite FKs (user_id, category_id) stop a user pointing rows at another user's category.
-- No ON DELETE CASCADE from categories: deleting a category re-points rows to Other first.
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  occurred_on date not null,
  amount_paise bigint not null check (amount_paise > 0),
  counted_paise bigint,
  kind text not null check (kind in ('spend', 'income', 'transfer', 'refund', 'cashback')),
  status text not null default 'active' check (status in ('active', 'refunded')),
  merchant text,
  merchant_key text,
  category_id uuid,
  source text not null check (source in ('email', 'quick')),
  needs_check boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  foreign key (user_id, category_id) references public.categories (user_id, id)
);
create index transactions_user_occurred_idx on public.transactions (user_id, occurred_on);
create index transactions_user_category_idx on public.transactions (user_id, category_id);

create table public.budgets (
  user_id uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null,
  monthly_paise bigint not null check (monthly_paise >= 0),
  primary key (user_id, category_id),
  foreign key (user_id, category_id) references public.categories (user_id, id)
);

create table public.merchant_rules (
  user_id uuid not null references auth.users (id) on delete cascade,
  merchant_key text not null,
  category_id uuid not null,
  primary key (user_id, merchant_key),
  foreign key (user_id, category_id) references public.categories (user_id, id)
);

create index merchant_rules_user_category_idx on public.merchant_rules (user_id, category_id);

alter table public.categories enable row level security;
alter table public.transactions enable row level security;
alter table public.budgets enable row level security;
alter table public.merchant_rules enable row level security;

create policy categories_own on public.categories for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy transactions_own on public.transactions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy budgets_own on public.budgets for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy merchant_rules_own on public.merchant_rules for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Seed default categories for every new user.
create function public.seed_default_categories() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.categories (user_id, name, kind, sort, is_system) values
    (new.id, 'Food delivery', 'spend', 1, false),
    (new.id, 'Groceries', 'spend', 2, false),
    (new.id, 'Transport', 'spend', 3, false),
    (new.id, 'Shopping', 'spend', 4, false),
    (new.id, 'Going out', 'spend', 5, false),
    (new.id, 'Bills', 'spend', 6, false),
    (new.id, 'Subscriptions', 'spend', 7, false),
    (new.id, 'People', 'spend', 8, false),
    (new.id, 'Other', 'spend', 9, true),
    (new.id, 'Income', 'income', 10, true);
  return new;
end;
$$;

create trigger seed_default_categories_on_signup
after insert on auth.users
for each row execute function public.seed_default_categories();

-- Travel (trains, flights, hotels, trips) next to Transport (daily rides). Added for new accounts and, where it is
-- missing, for existing ones; nothing else changes.
create or replace function public.seed_default_categories() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.categories (user_id, name, kind, sort, is_system) values
    (new.id, 'Food delivery', 'spend', 1, false),
    (new.id, 'Groceries', 'spend', 2, false),
    (new.id, 'Transport', 'spend', 3, false),
    (new.id, 'Travel', 'spend', 3, false),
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

insert into public.categories (user_id, name, kind, sort, is_system)
select u.id, 'Travel', 'spend', 3, false
from auth.users u
where not exists (select 1 from public.categories c where c.user_id = u.id and lower(c.name) = 'travel');

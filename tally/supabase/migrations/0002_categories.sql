-- Category management: case-insensitive unique names, DB-level protection of system categories,
-- and an atomic delete that re-points everything to Other.

create unique index categories_user_lower_name_idx on public.categories (user_id, lower(name));

-- System categories (Other, Income) are only ever created by the signup seed trigger.
-- Signed-in users act with auth.uid() set; the seed trigger and admin/cascade deletes
-- (service role, user deletion) run without a user, so they pass. This keeps the guard
-- simple and needs no security definer.
create function public.guard_system_categories() returns trigger
language plpgsql set search_path = public as $$
begin
  if (select auth.uid()) is null then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.is_system then
      raise exception 'System categories cannot be created';
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.is_system then
      raise exception '% is a system category and cannot be deleted', old.name;
    end if;
    return old;
  else
    if old.is_system and (new.name <> old.name or new.kind <> old.kind or new.is_system <> old.is_system) then
      raise exception '% is a system category and cannot be changed', old.name;
    end if;
    if not old.is_system and new.is_system then
      raise exception 'System categories cannot be created';
    end if;
    return new;
  end if;
end;
$$;

create trigger guard_system_categories
before insert or update or delete on public.categories
for each row execute function public.guard_system_categories();

-- Deletes a category and moves its transactions, merchant rules and budget to the caller's Other.
-- security invoker: RLS applies, so only the caller's own rows are visible and changed.
create function public.delete_category(p_id uuid) returns void
language plpgsql security invoker set search_path = public as $$
declare
  v_user uuid := (select auth.uid());
  v_system boolean;
  v_other uuid;
  v_paise bigint;
begin
  select is_system into v_system from public.categories where id = p_id and user_id = v_user;
  if not found then
    raise exception 'Category not found';
  end if;
  if v_system then
    raise exception 'This category cannot be deleted';
  end if;

  select id into v_other from public.categories where user_id = v_user and is_system and name = 'Other';
  if v_other is null then
    raise exception 'Other category is missing';
  end if;

  update public.transactions set category_id = v_other where user_id = v_user and category_id = p_id;
  update public.merchant_rules set category_id = v_other where user_id = v_user and category_id = p_id;

  select monthly_paise into v_paise from public.budgets where user_id = v_user and category_id = p_id;
  if found then
    if exists (select 1 from public.budgets where user_id = v_user and category_id = v_other) then
      update public.budgets set monthly_paise = monthly_paise + v_paise
        where user_id = v_user and category_id = v_other;
      delete from public.budgets where user_id = v_user and category_id = p_id;
    else
      update public.budgets set category_id = v_other where user_id = v_user and category_id = p_id;
    end if;
  end if;

  delete from public.categories where id = p_id and user_id = v_user;
end;
$$;

revoke execute on function public.delete_category(uuid) from public, anon;
grant execute on function public.delete_category(uuid) to authenticated;

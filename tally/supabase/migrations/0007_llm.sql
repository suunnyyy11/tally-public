-- Local AI (Ollama) and automatic fallback from Claude.

-- Small server-wide state, service role only (no policies: RLS on means users can read nothing).
-- 'claude_paused_until' = {"reason":"credit"|"auth"|"outage","since":ISO,"until":ISO,"at":ISO}: while until is in the
-- future, auto mode skips Claude and uses the local model.
create table public.app_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.app_state enable row level security;
revoke all on public.app_state from anon, authenticated;

-- One atomic trip of the Claude breaker. Keeps the episode start (`since`) when the stored pause has the same
-- credit/auth reason: no recovery happened in between (a recovery deletes the row). Returns the stored value.
-- Times travel as ISO text so they round-trip exactly as the app wrote them.
create function public.claude_pause_trip(p_key text, p_reason text, p_now text, p_until text) returns jsonb
language sql security invoker set search_path = '' as $$
  insert into public.app_state as s (key, value, updated_at)
  values (p_key, jsonb_build_object('reason', p_reason, 'since', p_now, 'until', p_until, 'at', p_now), now())
  on conflict (key) do update set
    value = jsonb_build_object(
      'reason', p_reason,
      'since', case when s.value->>'reason' = p_reason and p_reason <> 'outage' and s.value ? 'since'
                    then s.value->'since' else to_jsonb(p_now) end,
      'until', p_until,
      'at', p_now),
    updated_at = now()
  returning s.value;
$$;
revoke all on function public.claude_pause_trip(text, text, text, text) from public, anon, authenticated;
grant execute on function public.claude_pause_trip(text, text, text, text) to service_role;

-- Which model produced each extraction and recap wording (null: the template, or written before this column).
alter table public.processed_emails add column model text;
alter table public.recaps add column model text;

-- 'ai': "using your local AI" notices, one per Claude pause; exempt from the one-suggestion-a-day limit.
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'renewal', 'trial', 'price_rise', 'overlap', 'pace', 'budget80', 'budget100', 'unusual', 'double_charge', 'recap', 'gmail', 'ai'
));

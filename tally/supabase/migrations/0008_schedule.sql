-- Scheduled jobs: pg_cron fires the two cron routes over HTTP (pg_net). The shared secret lives in Supabase Vault
-- (name 'tally_cron_secret') and is read by the job at run time, so neither cron.job.command nor the job-run
-- history ever holds its value.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

-- Upserts the Vault secret by name. Service role only (the schedule:jobs script calls it).
create function public.tally_set_cron_secret(secret text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  existing uuid;
begin
  if secret is null or length(secret) = 0 then
    raise exception 'secret must not be empty';
  end if;
  select id into existing from vault.secrets where name = 'tally_cron_secret';
  if existing is null then
    perform vault.create_secret(secret, 'tally_cron_secret', 'Bearer secret for the Tally cron routes');
  else
    perform vault.update_secret(existing, secret);
  end if;
end;
$$;
revoke all on function public.tally_set_cron_secret(text) from public, anon, authenticated;
grant execute on function public.tally_set_cron_secret(text) to service_role;

-- (Re)creates the two jobs. Re-running with the same names replaces them, so it is safe to call again.
-- sync: every 15 minutes; daily: 15:40 UTC = 21:10 IST, ten minutes after the 21:00 IST sync.
create function public.tally_schedule_jobs(app_url text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  call_tpl constant text :=
    'select net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', '
    '''Authorization'', ''Bearer '' || (select decrypted_secret from vault.decrypted_secrets where name = ''tally_cron_secret'')), '
    'body := ''{}''::jsonb, timeout_milliseconds := 290000)';
  host_re constant text := '[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*';
  port_re constant text := '(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?';
begin
  if app_url is null
     or not (app_url ~ ('^https://' || host_re || port_re || '$')
             or app_url ~ ('^http://(localhost|127\.0\.0\.1)' || port_re || '$')) then
    raise exception 'app_url must be https://host (no path, no trailing slash); http only for localhost or 127.0.0.1';
  end if;
  perform cron.schedule('tally-sync', '*/15 * * * *', format(call_tpl, app_url || '/api/cron/sync'));
  perform cron.schedule('tally-daily', '40 15 * * *', format(call_tpl, app_url || '/api/cron/daily'));
end;
$$;
revoke all on function public.tally_schedule_jobs(text) from public, anon, authenticated;
grant execute on function public.tally_schedule_jobs(text) to service_role;

create function public.tally_unschedule_jobs() returns void
language plpgsql security definer set search_path = '' as $$
declare
  n text;
begin
  foreach n in array array['tally-sync', 'tally-daily'] loop
    if exists (select 1 from cron.job where jobname = n) then
      perform cron.unschedule(n);
    end if;
  end loop;
end;
$$;
revoke all on function public.tally_unschedule_jobs() from public, anon, authenticated;
grant execute on function public.tally_unschedule_jobs() to service_role;

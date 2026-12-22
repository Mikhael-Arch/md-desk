-- The every-minute reminder check: Supabase Cron (pg_cron) calls the app's /api/reminders/tick with pg_net.
-- Both extensions are free and part of Supabase. Run this once, after supabase/schema.sql.
--
-- BEFORE YOU RUN IT: replace the two placeholders in the "declare" lines below:
--   https://YOUR-APP.vercel.app  → your live Vercel address
--   YOUR_CRON_SECRET             → the same CRON_SECRET as in Vercel › Project › Settings › Environment Variables
-- Don't save the edited copy in the repository: it contains your secret.
-- If you run it without replacing them, it does nothing and says so.
--
-- If it says the extensions can't be created: Supabase › Database › Extensions › search "pg_cron" › turn it on,
-- then search "pg_net" › turn it on, and run this file again.
--
-- To check it's working (after 2 or 3 minutes):
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
--   select status_code, content, created from net._http_response order by created desc limit 5;   -- 200 = good, 401 = wrong secret
-- or open the app › More › System status: "Reminder check" should say it ran a minute ago.
--
-- To stop it:   select cron.unschedule('md-desk-reminders');
-- If you change CRON_SECRET or the address later, put the new values below and run this file again (it replaces the old job).

do $setup$
declare
  app_url text := 'https://YOUR-APP.vercel.app';          -- ← your live Vercel address, no slash at the end
  cron_secret text := 'YOUR_CRON_SECRET';                 -- ← the same CRON_SECRET as in Vercel
begin
  app_url := rtrim(trim(app_url), '/');
  if app_url like '%YOUR-APP%' or cron_secret = 'YOUR_CRON_SECRET' then
    raise notice 'Skipped: put your Vercel address and CRON_SECRET in the declare lines, then run this file again.';
    return;
  end if;
  if app_url not like 'https://%' then
    raise exception 'The address must start with https:// (got %)', app_url;
  end if;
  if length(cron_secret) < 32 then
    raise exception 'CRON_SECRET must be at least 32 characters (the app refuses shorter ones).';
  end if;

  begin
    create extension if not exists pg_cron with schema pg_catalog;
    create extension if not exists pg_net with schema extensions;
  exception when others then
    raise exception 'Could not turn on pg_cron / pg_net (%). Turn them on in Supabase › Database › Extensions, then run this file again.', sqlerrm;
  end;

  -- Same name each time, so running this again replaces the job instead of adding a second one.
  perform cron.schedule(
    'md-desk-reminders',
    '* * * * *',
    format(
      $job$select net.http_post(url := %L, headers := jsonb_build_object('Authorization', %L, 'Content-Type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 20000)$job$,
      app_url || '/api/reminders/tick',
      'Bearer ' || cron_secret
    )
  );
  raise notice 'Done: % will be called every minute.', app_url || '/api/reminders/tick';
end
$setup$;

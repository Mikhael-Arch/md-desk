-- Upgrade 0007: first-run setup screen and the lead EA's recovery code
-- Only for a database set up from an older version: a new install runs supabase/schema.sql, which has all of this.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.
-- A database that is already in use is marked as set up here, so its owner never sees the setup screen.

-- One row, once the site has an owner. The primary key can only ever be `true`, so there can never be two rows:
-- that is what stops a site being claimed twice. Until the row exists, every page sends people to /setup, which
-- only works with the SETUP_TOKEN from the server's settings.
-- recovery_hash: the lead EA's recovery code, stored only as a salted scrypt hash (like the passcodes).
create table if not exists site_setup (
  id boolean primary key default true check (id),
  completed_at timestamptz not null default now(),
  how text not null default 'setup' check (how in ('setup', 'existing')),
  recovery_hash text,
  recovery_created_at timestamptz
);
alter table site_setup enable row level security;

-- A database that was already in use before this upgrade belongs to its owner already: mark it as set up,
-- so its owner never sees the setup screen. (A brand-new, empty database is left alone.)
insert into site_setup (id, how)
select true, 'existing'
where exists (select 1 from app_passcodes)
   or exists (select 1 from sessions)
   or exists (select 1 from team_members)
   or exists (select 1 from auth_events where kind = 'signin')
   or exists (select 1 from briefs)
   or exists (select 1 from tasks)
on conflict (id) do nothing;

-- Claim the site: everything the setup screen creates, in one transaction. Returns the new session's id, or null
-- when the site already has an owner (then nothing at all is changed). The table lock makes a second claim at the
-- same moment wait for the first, and then see it.
create or replace function md_claim_site(
  p_passcode_hash text, p_recovery_hash text, p_lead_name text, p_org_name text, p_md_address text,
  p_token_hash text, p_device text, p_user_agent text, p_ip text
) returns uuid
language plpgsql
as $$
declare
  v_session uuid;
begin
  lock table site_setup in share row exclusive mode;
  if exists (select 1 from site_setup) or exists (select 1 from app_passcodes where role = 'ea') then
    return null;
  end if;
  if coalesce(p_passcode_hash, '') = '' or coalesce(p_recovery_hash, '') = '' or coalesce(p_token_hash, '') = '' then
    raise exception 'md_claim_site: missing value';
  end if;
  insert into site_setup (id, how, recovery_hash, recovery_created_at) values (true, 'setup', p_recovery_hash, now());
  insert into app_passcodes (role, hash, updated_at) values ('ea', p_passcode_hash, now());
  insert into app_settings (key, value, updated_at) values
    ('lead_name', nullif(left(trim(coalesce(p_lead_name, '')), 60), ''), now()),
    ('org_name', nullif(left(trim(coalesce(p_org_name, '')), 60), ''), now()),
    ('md_address', nullif(left(trim(coalesce(p_md_address, '')), 40), ''), now()),
    ('welcome', 'show', now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  insert into sessions (token_hash, role, device_label, user_agent)
  values (p_token_hash, 'ea', left(p_device, 100), left(p_user_agent, 400))
  returning id into v_session;
  insert into auth_events (kind, role, device_label, ip, detail)
  values ('setup', 'ea', left(p_device, 100), left(p_ip, 100), 'Site set up: lead EA account created');
  return v_session;
end;
$$;

-- Forgotten passcode: the lead EA's recovery code (already checked by the app against p_old_recovery_hash) sets a
-- new passcode and a new recovery code, signs out every lead EA device and signs in this one, all at once.
-- Only works while the stored code is still p_old_recovery_hash, so one code can't be used twice.
-- Returns {"session_id", "signed_out": [session ids]}, or null if the code was already used or replaced.
create or replace function md_recover_lead(
  p_old_recovery_hash text, p_passcode_hash text, p_new_recovery_hash text,
  p_token_hash text, p_device text, p_user_agent text, p_ip text
) returns json
language plpgsql
as $$
declare
  v_session uuid;
  v_ids uuid[];
begin
  if coalesce(p_old_recovery_hash, '') = '' or coalesce(p_passcode_hash, '') = '' or coalesce(p_new_recovery_hash, '') = ''
     or coalesce(p_token_hash, '') = '' then
    return null;
  end if;
  update site_setup set recovery_hash = p_new_recovery_hash, recovery_created_at = now()
  where id and recovery_hash = p_old_recovery_hash;
  if not found then return null; end if;
  insert into app_passcodes (role, hash, updated_at) values ('ea', p_passcode_hash, now())
  on conflict (role) do update set hash = excluded.hash, updated_at = now();
  with r as (
    update sessions set revoked_at = now(), revoked_reason = 'lead'
    where role = 'ea' and revoked_at is null
    returning id
  )
  select coalesce(array_agg(id), '{}') into v_ids from r;
  insert into sessions (token_hash, role, device_label, user_agent)
  values (p_token_hash, 'ea', left(p_device, 100), left(p_user_agent, 400))
  returning id into v_session;
  insert into auth_events (kind, role, device_label, ip, detail)
  values ('recovered', 'ea', left(p_device, 100), left(p_ip, 100),
          'Passcode reset with the recovery code; ' || coalesce(array_length(v_ids, 1), 0) || ' other device(s) signed out');
  return json_build_object('session_id', v_session, 'signed_out', to_json(v_ids));
end;
$$;

grant select, insert, update, delete on table site_setup to service_role;
grant execute on function md_claim_site(text, text, text, text, text, text, text, text, text) to service_role;
grant execute on function md_recover_lead(text, text, text, text, text, text, text) to service_role;
revoke execute on function md_claim_site(text, text, text, text, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function md_recover_lead(text, text, text, text, text, text, text) from public, anon, authenticated;

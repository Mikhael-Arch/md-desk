-- Upgrade 0002: past days for the MD, a second EA, calendar links, error log and undo
-- Only for a database set up from an older version: a new install runs supabase/schema.sql, which has all of this.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.

-- ─────────────────────────────────────────────────────────────
-- Past days for the MD
-- ─────────────────────────────────────────────────────────────

create index if not exists brief_items_brief_id_idx on brief_items (brief_id, created_at);
create index if not exists briefs_sent_date_idx on briefs (brief_date desc) where sent_at is not null;
create index if not exists tasks_done_at_idx on tasks (done_at) where status = 'done';
create index if not exists decisions_decided_on_idx on decisions (decided_on desc, created_at desc);

create or replace function search_past_items(search text, before_date date, max_rows int default 100)
returns table (item_id uuid, brief_date date)
language sql stable
as $$
  select i.id, b.brief_date
  from brief_items i
  join briefs b on b.id = i.brief_id
  where b.sent_at is not null
    and b.brief_date < before_date
    and length(trim(search)) > 0
    and (strpos(lower(i.title), lower(trim(search))) > 0
      or strpos(lower(coalesce(i.detail, '')), lower(trim(search))) > 0
      or strpos(lower(coalesce(i.response_note, '')), lower(trim(search))) > 0)
  order by b.brief_date desc, i.created_at
  limit least(greatest(coalesce(max_rows, 100), 1), 200);
$$;

-- ─────────────────────────────────────────────────────────────
-- a second EA ("co-EA"), and who added / changed what
-- ─────────────────────────────────────────────────────────────

-- Extra team members who sign in with their own passcode. For now only one co-EA is allowed (checked in the app).
create table if not exists team_members (
  id uuid primary key default gen_random_uuid(),
  role text not null default 'co_ea' check (role in ('co_ea')),
  name text not null,
  passcode_hash text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table sessions add column if not exists member_id uuid references team_members(id) on delete cascade;
alter table push_subscriptions add column if not exists member_id uuid references team_members(id) on delete cascade;
alter table sessions drop constraint if exists sessions_role_check;
alter table sessions add constraint sessions_role_check check (role in ('ea', 'co_ea', 'boss'));
alter table push_subscriptions drop constraint if exists push_subscriptions_role_check;
alter table push_subscriptions add constraint push_subscriptions_role_check check (role in ('ea', 'co_ea', 'boss'));

-- Who added and who last changed each thing: 'ea' (lead EA), 'co_ea' (+ which member), 'boss' (the MD) or 'system'.
-- `version` goes up by one on every edit, so two people editing at once can't silently overwrite each other.
-- `client_key` lets a phone safely retry a save without making a duplicate.
alter table brief_items add column if not exists created_by text;
alter table brief_items add column if not exists created_by_member uuid references team_members(id) on delete set null;
alter table brief_items add column if not exists updated_by text;
alter table brief_items add column if not exists updated_by_member uuid references team_members(id) on delete set null;
alter table brief_items add column if not exists version int not null default 1;
alter table brief_items add column if not exists client_key text;

alter table tasks add column if not exists created_by text;
alter table tasks add column if not exists created_by_member uuid references team_members(id) on delete set null;
alter table tasks add column if not exists updated_by text;
alter table tasks add column if not exists updated_by_member uuid references team_members(id) on delete set null;
alter table tasks add column if not exists version int not null default 1;
alter table tasks add column if not exists client_key text;

alter table decisions add column if not exists created_by text;
alter table decisions add column if not exists created_by_member uuid references team_members(id) on delete set null;
alter table decisions add column if not exists updated_by text;
alter table decisions add column if not exists updated_by_member uuid references team_members(id) on delete set null;
alter table decisions add column if not exists version int not null default 1;
alter table decisions add column if not exists client_key text;
alter table decisions add column if not exists updated_at timestamptz;

alter table voice_notes add column if not exists created_by text;
alter table voice_notes add column if not exists created_by_member uuid references team_members(id) on delete set null;
alter table voice_notes add column if not exists updated_by text;
alter table voice_notes add column if not exists updated_by_member uuid references team_members(id) on delete set null;
alter table voice_notes add column if not exists client_key text;

-- Everything that existed before was added by the lead EA, except follow-ups the MD created by delegating.
update brief_items set created_by = 'ea' where created_by is null;
update tasks set created_by = case when source = 'Delegated by MD' then 'boss' else 'ea' end where created_by is null;
update decisions set created_by = 'ea' where created_by is null;
update voice_notes set created_by = case when source = 'whisper' then 'system' else 'ea' end where created_by is null;

create unique index if not exists brief_items_client_key_uidx on brief_items (client_key);
create unique index if not exists tasks_client_key_uidx on tasks (client_key);
create unique index if not exists decisions_client_key_uidx on decisions (client_key);
create unique index if not exists voice_notes_client_key_uidx on voice_notes (client_key);

-- Small settings (e.g. the lead EA's name shown to the co-EA).
create table if not exists app_settings (
  key text primary key,
  value text,
  updated_at timestamptz not null default now()
);

-- What the co-EA added or changed: feeds the lead EA's notifications (grouped every 5 minutes) and activity log.
create table if not exists team_activity (
  id uuid primary key default gen_random_uuid(),
  member_id uuid references team_members(id) on delete set null,
  actor_name text not null,
  action text not null,
  item_kind text,
  item_id uuid,
  summary text not null,
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists team_activity_created_idx on team_activity (created_at desc);
create index if not exists team_activity_pending_idx on team_activity (created_at) where notified_at is null;
create index if not exists push_subscriptions_member_idx on push_subscriptions (member_id);

alter table team_members enable row level security;
alter table app_settings enable row level security;
alter table team_activity enable row level security;

-- The MD's answer to a decision (Approve / Discuss / Delegate), or clearing it (response = null).
-- Runs as one locked step, so double taps and quick changes can't create duplicate follow-ups.
-- The MD may only answer decisions on TODAY's SENT plan; past days are read-only (p_any_day is for the EA).
drop function if exists md_respond(uuid, text, text, text, date, boolean);
create or replace function md_respond(
  p_item uuid, p_response text, p_note text, p_delegate_to text, p_today date,
  p_any_day boolean default false, p_actor text default 'boss'
) returns json
language plpgsql
as $$
declare
  it brief_items%rowtype;
  br briefs%rowtype;
  t tasks%rowtype;
  task_id uuid;
  note text := left(nullif(trim(coalesce(p_note, '')), ''), 1000);
  who text := left(nullif(trim(coalesce(p_delegate_to, '')), ''), 100);
begin
  select * into it from brief_items where id = p_item for update;
  if not found then return json_build_object('ok', false, 'error', 'not_found'); end if;
  select * into br from briefs where id = it.brief_id;
  if it.kind <> 'decision' then return json_build_object('ok', false, 'error', 'not_decision'); end if;
  if not p_any_day then
    if br.sent_at is null then return json_build_object('ok', false, 'error', 'not_sent'); end if;
    if br.brief_date <> p_today then return json_build_object('ok', false, 'error', 'past_day'); end if;
  end if;
  if p_response is not null and p_response not in ('approve', 'discuss', 'delegate') then
    return json_build_object('ok', false, 'error', 'bad_response');
  end if;
  if p_response = 'delegate' and who is null then return json_build_object('ok', false, 'error', 'need_name'); end if;

  if it.response is not distinct from p_response
     and it.response_note is not distinct from note
     and it.delegate_to is not distinct from (case when p_response = 'delegate' then who end) then
    return json_build_object('ok', true, 'unchanged', true, 'title', it.title, 'task_id', it.follow_up_task_id);
  end if;

  task_id := it.follow_up_task_id;
  -- Moving away from "Delegate": remove the follow-up it created, but only if nobody has started on it.
  if it.response = 'delegate' and task_id is not null and p_response is distinct from 'delegate' then
    select * into t from tasks where id = task_id for update;
    if found and t.status = 'open' and t.source = 'Delegated by MD' then
      delete from tasks where id = task_id;
      task_id := null;
    end if;
  end if;

  if p_response = 'delegate' then
    if task_id is not null and exists (select 1 from tasks where id = task_id) then
      update tasks set owner = who, updated_at = now(), updated_by = 'boss', updated_by_member = null, version = version + 1 where id = task_id;
    else
      insert into tasks (title, detail, owner, source, brief_item_id, created_by)
      values (it.title, nullif(concat_ws(E'\n', it.detail, case when note is not null then 'MD: ' || note end), ''), who, 'Delegated by MD', it.id, 'boss')
      returning id into task_id;
    end if;
  end if;

  update brief_items set
    response = p_response,
    response_note = case when p_response is null then null else note end,
    delegate_to = case when p_response = 'delegate' then who end,
    responded_at = case when p_response is null then null else now() end,
    follow_up_task_id = task_id,
    updated_at = now(),
    updated_by = case when p_actor in ('ea', 'boss') then p_actor else 'boss' end,
    updated_by_member = null
  where id = p_item;

  return json_build_object('ok', true, 'unchanged', false, 'title', it.title, 'task_id', task_id, 'previous', it.response,
    'created_by', it.created_by, 'created_by_member', it.created_by_member);
end;
$$;

-- ─────────────────────────────────────────────────────────────
-- calendar sync (meeting times, follow-ups on the MD's calendar, private calendar links)
-- ─────────────────────────────────────────────────────────────
alter table brief_items add column if not exists start_time time;
alter table brief_items add column if not exists duration_min int not null default 30;
alter table brief_items drop constraint if exists brief_items_duration_check;
alter table brief_items add constraint brief_items_duration_check check (duration_min in (15, 30, 45, 60, 90, 120));
alter table brief_items add column if not exists location text;
alter table tasks add column if not exists on_md_calendar boolean not null default true;
alter table tasks add column if not exists due_time time;
-- sent_at stays the FIRST send (for "sent on time"); last_sent_at is the latest send or re-send.
alter table briefs add column if not exists last_sent_at timestamptz;
update briefs set last_sent_at = sent_at where last_sent_at is null and sent_at is not null;

-- Reads a typed time like "10:30", "10.30", "2pm", "2:30 pm", "14:00" (same rules as parseClock in lib/dates.ts). Anything else (e.g. "after Jumat") gives null.
create or replace function md_parse_time(t text) returns time
language plpgsql immutable
as $$
declare
  m text[];
  h int;
  mi int;
  ap text;
begin
  if t is null then return null; end if;
  m := regexp_match(lower(trim(t)), '^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)?$');
  if m is null then return null; end if;
  h := m[1]::int;
  mi := coalesce(m[2], '0')::int;
  ap := replace(coalesce(m[3], ''), '.', '');
  if m[2] is null and ap = '' then return null; end if; -- a bare "10" is too vague
  if mi > 59 then return null; end if;
  if ap <> '' then
    if h < 1 or h > 12 then return null; end if;
    if ap = 'pm' and h < 12 then h := h + 12; end if;
    if ap = 'am' and h = 12 then h := 0; end if;
  elsif h > 23 then
    return null;
  elsif h between 1 and 6 and left(m[1], 1) <> '0' then
    h := h + 12; -- office hours: "2:30" with no am/pm means 2:30 pm ("02:30" stays 2:30 am)
  end if;
  return make_time(h, mi, 0);
end;
$$;

-- Move typed times that can be read into the new start time (safe to re-run: only rows not yet moved).
update brief_items
set start_time = md_parse_time(time_label), time_label = null
where start_time is null and md_parse_time(time_label) is not null;

-- Private calendar links (one live link per person; "Reset" revokes the old one and makes a new one).
create table if not exists calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  owner text not null check (owner in ('boss', 'ea', 'co_ea')),
  member_id uuid references team_members(id) on delete cascade,
  token text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_fetched_at timestamptz
);
create unique index if not exists calendar_feeds_one_live_idx
  on calendar_feeds (owner, coalesce(member_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where revoked_at is null;
create index if not exists tasks_due_date_open_idx on tasks (due_date) where status <> 'done';
alter table calendar_feeds enable row level security;

-- ─────────────────────────────────────────────────────────────
-- hardening (error log, undo for deletes, speed)
-- ─────────────────────────────────────────────────────────────
-- Server problems, shown to the lead EA in More › System status. Secrets are removed before saving.
create table if not exists error_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null,
  path text,
  message text not null,
  digest text
);
create index if not exists error_log_created_idx on error_log (created_at desc);
alter table error_log enable row level security;

-- Deleted items are kept here for a while so "Undo" can put them back.
create table if not exists deleted_items (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  table_name text not null check (table_name in ('brief_items', 'tasks', 'decisions', 'voice_notes')),
  row_id uuid not null,
  row_data jsonb not null,
  links jsonb,
  deleted_by text,
  deleted_by_member uuid,
  created_at timestamptz not null default now(),
  restored_at timestamptz
);
create index if not exists deleted_items_created_idx on deleted_items (created_at);
alter table deleted_items enable row level security;

-- Speed with a year or more of data.
create index if not exists tasks_status_due_idx on tasks (status, due_date);
create index if not exists tasks_created_idx on tasks (created_at desc);
create index if not exists brief_items_follow_up_idx on brief_items (follow_up_task_id) where follow_up_task_id is not null;
create index if not exists decisions_follow_up_idx on decisions (follow_up_task_id) where follow_up_task_id is not null;
create index if not exists day_summaries_sent_idx on day_summaries (summary_date desc) where sent_at is not null;
create index if not exists sessions_member_idx on sessions (member_id) where revoked_at is null;

-- ─────────────────────────────────────────────────────────────
-- Grants (needed on this project: new tables are not opened to the API roles automatically)
-- ─────────────────────────────────────────────────────────────
grant usage on schema public to service_role;
grant select, insert, update, delete on table
  briefs, brief_items, tasks, decisions, push_subscriptions, app_passcodes, sessions, auth_events,
  day_summaries, voice_notes, team_members, app_settings, team_activity, calendar_feeds,
  error_log, deleted_items
  to service_role;
grant execute on function search_past_items(text, date, int) to service_role;
grant execute on function md_respond(uuid, text, text, text, date, boolean, text) to service_role;
grant execute on function md_parse_time(text) to service_role;
-- New functions are callable by everyone (PUBLIC) by default; only the server should call these.
revoke execute on function search_past_items(text, date, int) from public, anon, authenticated;
revoke execute on function md_respond(uuid, text, text, text, date, boolean, text) from public, anon, authenticated;
revoke execute on function md_parse_time(text) from public, anon, authenticated;

-- MD Desk database: everything a new install needs, in one file (tables, functions, row-level security, grants).
-- Run this in Supabase: SQL Editor › New query › paste the WHOLE file › Run. Then run supabase/cron.sql.
-- It is safe to run again at any time: it only adds what is missing.
-- Upgrading an older database? Run the files in supabase/migrations/ you haven't run yet, in number order.

-- ─────────────────────────────────────────────────────────────
-- Starter tables
-- ─────────────────────────────────────────────────────────────

create table if not exists briefs (
  id uuid primary key default gen_random_uuid(),
  brief_date date not null unique,
  note text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists brief_items (
  id uuid primary key default gen_random_uuid(),
  brief_id uuid not null references briefs(id) on delete cascade,
  kind text not null check (kind in ('meeting','decision','fyi')),
  time_label text,
  title text not null,
  detail text,
  response text check (response in ('approve','discuss','delegate')),
  responded_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  detail text,
  owner text,
  due_date date,
  priority text not null default 'normal' check (priority in ('high','normal','low')),
  status text not null default 'open' check (status in ('open','in_progress','blocked','done')),
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists decisions (
  id uuid primary key default gen_random_uuid(),
  decided_on date not null default current_date,
  decision text not null,
  context text,
  owner text,
  follow_up_task_id uuid references tasks(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('ea','boss')),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────
-- sign-in, devices and activity
-- ─────────────────────────────────────────────────────────────

-- One row per role. Passcodes are stored only as scrypt hashes, never as plain text.
create table if not exists app_passcodes (
  role text primary key check (role in ('ea','boss')),
  hash text not null,
  updated_at timestamptz not null default now()
);

-- One row per signed-in phone or browser. The cookie holds a random token;
-- only its SHA-256 hash is stored here, so a database leak can't be used to sign in.
create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  role text not null check (role in ('ea','boss')),
  device_label text,
  user_agent text,
  via_master boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index if not exists sessions_role_idx on sessions (role) where revoked_at is null;

-- Sign-ins, failed attempts, lockouts and access changes.
create table if not exists auth_events (
  id uuid primary key default gen_random_uuid(),
  kind text not null,   -- signin | failed | locked | signout | revoked | passcode_changed
  role text,
  device_label text,
  ip text,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists auth_events_created_idx on auth_events (created_at desc);
create index if not exists auth_events_ip_idx on auth_events (ip, created_at desc);

-- Link push subscriptions to the device that made them, so signing out a device stops its notifications.
alter table push_subscriptions add column if not exists session_id uuid references sessions(id) on delete cascade;

-- ─────────────────────────────────────────────────────────────
-- daily use
-- ─────────────────────────────────────────────────────────────

alter table brief_items add column if not exists response_note text;          -- MD's "Discuss" comment
alter table brief_items add column if not exists delegate_to text;            -- who the MD delegated to
alter table brief_items add column if not exists follow_up_task_id uuid references tasks(id) on delete set null;
alter table brief_items add column if not exists carried_from uuid references brief_items(id) on delete set null;
alter table brief_items add column if not exists updated_at timestamptz;

alter table tasks add column if not exists done_at timestamptz;               -- when it was marked done
alter table tasks add column if not exists brief_item_id uuid references brief_items(id) on delete set null;
update tasks set done_at = updated_at where status = 'done' and done_at is null;

-- End-of-day summary, one per day.
create table if not exists day_summaries (
  id uuid primary key default gen_random_uuid(),
  summary_date date not null unique,
  body text not null,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ─────────────────────────────────────────────────────────────
-- voice notes inbox
-- ─────────────────────────────────────────────────────────────

create table if not exists voice_notes (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'paste' check (source in ('paste','whisper')),
  label text,                 -- e.g. "MD, 7:42am" or the file name
  transcript text not null,
  status text not null default 'new' check (status in ('new','done')),
  suggestions jsonb,          -- optional suggested items from Ollama
  duration_seconds numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists voice_notes_status_idx on voice_notes (status, created_at desc);

-- ─────────────────────────────────────────────────────────────
-- Past days for the MD
-- ─────────────────────────────────────────────────────────────

create index if not exists brief_items_brief_id_idx on brief_items (brief_id, created_at);
create index if not exists briefs_sent_date_idx on briefs (brief_date desc) where sent_at is not null;
create index if not exists tasks_done_at_idx on tasks (done_at) where status = 'done';
create index if not exists decisions_decided_on_idx on decisions (decided_on desc, created_at desc);

-- Search the MD's past days: titles, details and their notes, on SENT plans before a date. Plain text match.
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
-- The MD may only answer decisions on a SENT plan for today (or tomorrow, if sent the night before); past days are read-only (p_any_day is for the EA).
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
    if br.brief_date < p_today then return json_build_object('ok', false, 'error', 'past_day'); end if;
    -- Tomorrow's plan, once sent the night before, can be answered too.
    if br.brief_date > p_today + 1 then return json_build_object('ok', false, 'error', 'not_sent'); end if;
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
-- "Remind MD" pings, quick rescheduling, and reminders at the new time
-- ─────────────────────────────────────────────────────────────
-- When a meeting or follow-up is moved, the time it had before the FIRST move is kept here,
-- plus who moved it last and when. The full history is in time_changes.
alter table brief_items add column if not exists original_start_time time;
alter table brief_items add column if not exists original_time_label text;
alter table brief_items add column if not exists moved_at timestamptz;
alter table brief_items add column if not exists moved_by text;
alter table brief_items add column if not exists moved_by_member uuid references team_members(id) on delete set null;
alter table tasks add column if not exists original_due_date date;
alter table tasks add column if not exists original_due_time time;
alter table tasks add column if not exists moved_at timestamptz;
alter table tasks add column if not exists moved_by text;
alter table tasks add column if not exists moved_by_member uuid references team_members(id) on delete set null;

-- Every time change: who (MD or an EA), from, to, when, and an optional note ("Still with the bank").
create table if not exists time_changes (
  id uuid primary key default gen_random_uuid(),
  item_kind text not null check (item_kind in ('meeting', 'followup')),
  item_id uuid not null,
  item_title text not null,
  from_date date,
  from_time time,
  from_label text,
  to_date date not null,
  to_time time,
  note text,
  changed_by text not null check (changed_by in ('ea', 'co_ea', 'boss')),
  changed_by_member uuid references team_members(id) on delete set null,
  client_key text,
  created_at timestamptz not null default now()
);
create unique index if not exists time_changes_client_key_uidx on time_changes (client_key);
create index if not exists time_changes_item_idx on time_changes (item_id, created_at desc);

-- "Remind MD" pings: who sent it, the message, and when the MD opened it / tapped "Got it".
create table if not exists pings (
  id uuid primary key default gen_random_uuid(),
  item_kind text not null check (item_kind in ('meeting', 'followup')),
  item_id uuid not null,
  item_title text not null,
  message_kind text not null check (message_kind in ('starts_in', 'gentle', 'ready', 'custom')),
  message text not null,
  sent_by text not null check (sent_by in ('ea', 'co_ea')),
  sent_by_member uuid references team_members(id) on delete set null,
  client_key text,
  delivered int,
  opened_at timestamptz,
  acknowledged_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists pings_client_key_uidx on pings (client_key);
create index if not exists pings_item_idx on pings (item_id, created_at desc);
create index if not exists pings_created_idx on pings (created_at desc);

-- Push reminders to send later (10 minutes before and at the new time), delivered by /api/reminders/tick every minute.
create table if not exists scheduled_notifications (
  id uuid primary key default gen_random_uuid(),
  item_kind text not null check (item_kind in ('meeting', 'followup')),
  item_id uuid not null,
  recipient text not null check (recipient in ('boss', 'ea', 'co_ea')),
  recipient_member uuid references team_members(id) on delete cascade,
  send_at timestamptz not null,
  title text not null,
  body text not null,
  url text not null,
  tag text,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'cancelled', 'failed', 'missed')),
  attempts int not null default 0,
  delivered int,
  last_error text,
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists scheduled_notifications_due_idx on scheduled_notifications (send_at) where status = 'pending';
create index if not exists scheduled_notifications_item_idx on scheduled_notifications (item_id, status);
create index if not exists scheduled_notifications_created_idx on scheduled_notifications (created_at);

alter table time_changes enable row level security;
alter table pings enable row level security;
alter table scheduled_notifications enable row level security;

-- Record a ping, one item at a time: refuses a second ping on the same item within p_gap_seconds (either EA),
-- and a repeat of the same tap (client_key) returns the first ping instead of making another.
create or replace function md_ping(
  p_kind text, p_item uuid, p_title text, p_message_kind text, p_message text,
  p_by text, p_member uuid, p_client_key text, p_now timestamptz, p_gap_seconds int default 180
) returns json
language plpgsql
as $$
declare
  prev pings%rowtype;
  new_id uuid;
begin
  if p_kind not in ('meeting', 'followup') or p_by not in ('ea', 'co_ea')
     or p_message_kind not in ('starts_in', 'gentle', 'ready', 'custom') or p_now is null then
    return json_build_object('ok', false, 'error', 'bad_input');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('md-ping:' || p_item::text, 0));
  if p_client_key is not null then
    select * into prev from pings where client_key = p_client_key;
    if found then return json_build_object('ok', true, 'duplicate', true, 'id', prev.id); end if;
  end if;
  select * into prev from pings where item_id = p_item order by created_at desc limit 1;
  if found and prev.created_at > p_now - make_interval(secs => greatest(coalesce(p_gap_seconds, 180), 0)) then
    return json_build_object('ok', false, 'error', 'too_soon',
      'last_at', prev.created_at, 'next_at', prev.created_at + make_interval(secs => greatest(coalesce(p_gap_seconds, 180), 0)),
      'last_by', prev.sent_by, 'last_by_member', prev.sent_by_member);
  end if;
  insert into pings (item_kind, item_id, item_title, message_kind, message, sent_by, sent_by_member, client_key, created_at)
  values (p_kind, p_item, left(coalesce(p_title, ''), 300), p_message_kind, left(p_message, 400), p_by,
          case when p_by = 'co_ea' then p_member end, p_client_key, p_now)
  returning id into new_id;
  return json_build_object('ok', true, 'duplicate', false, 'id', new_id);
end;
$$;

-- Move a meeting (same day, new start time; its length stays) or a follow-up (new due date and/or time), as one locked step.
-- Keeps the original time, bumps version (so calendars see a higher SEQUENCE) and writes the history row.
-- The MD (p_actor 'boss') may only move what they can see, on today or later; nobody can move a past day's meeting
-- or move anything into the past.
-- p_time_zone is the office's time zone (NEXT_PUBLIC_TIME_ZONE), used to tell whether the new time is already past.
drop function if exists md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date);
create or replace function md_move_item(
  p_kind text, p_item uuid, p_to_date date, p_to_time time, p_note text,
  p_actor text, p_member uuid, p_client_key text, p_now timestamptz, p_today date,
  p_time_zone text default 'Africa/Lagos'
) returns json
language plpgsql
as $$
declare
  it brief_items%rowtype;
  br briefs%rowtype;
  t tasks%rowtype;
  prev time_changes%rowtype;
  note text := left(nullif(trim(coalesce(p_note, '')), ''), 200);
  member uuid := case when p_actor = 'co_ea' then p_member end;
  v_from_date date;
  v_from_time time;
  v_from_label text;
  v_title text;
  v_md_sees boolean;
  v_created_by text;
  v_created_by_member uuid;
begin
  if p_actor not in ('ea', 'co_ea', 'boss') or p_kind not in ('meeting', 'followup') or p_now is null or p_today is null then
    return json_build_object('ok', false, 'error', 'bad_input');
  end if;
  if p_to_date is null then return json_build_object('ok', false, 'error', 'need_time'); end if;
  if p_client_key is not null then
    select * into prev from time_changes where client_key = p_client_key;
    if found then
      return json_build_object('ok', true, 'unchanged', true, 'duplicate', true, 'title', prev.item_title,
        'to_date', prev.to_date, 'to_time', prev.to_time);
    end if;
  end if;

  if p_kind = 'meeting' then
    select * into it from brief_items where id = p_item for update;
    if not found or it.kind <> 'meeting' then return json_build_object('ok', false, 'error', 'not_found'); end if;
    select * into br from briefs where id = it.brief_id;
    if p_actor = 'boss' and br.sent_at is null then return json_build_object('ok', false, 'error', 'not_found'); end if;
    if br.brief_date < p_today then return json_build_object('ok', false, 'error', 'past_day'); end if;
    if p_to_time is null then return json_build_object('ok', false, 'error', 'need_time'); end if;
    if p_to_date <> br.brief_date then return json_build_object('ok', false, 'error', 'other_day'); end if;
    v_from_date := br.brief_date; v_from_time := it.start_time; v_from_label := it.time_label; v_title := it.title;
    v_md_sees := br.sent_at is not null; v_created_by := it.created_by; v_created_by_member := it.created_by_member;
  else
    select * into t from tasks where id = p_item for update;
    if not found then return json_build_object('ok', false, 'error', 'not_found'); end if;
    if p_actor = 'boss' and not t.on_md_calendar then return json_build_object('ok', false, 'error', 'not_found'); end if;
    if t.status = 'done' then return json_build_object('ok', false, 'error', 'done'); end if;
    if p_actor = 'boss' and t.due_date < p_today then return json_build_object('ok', false, 'error', 'past_day'); end if;
    v_from_date := t.due_date; v_from_time := t.due_time; v_title := t.title;
    v_md_sees := t.on_md_calendar; v_created_by := t.created_by; v_created_by_member := t.created_by_member;
  end if;

  if p_to_date < p_today
     or (p_to_time is not null and ((p_to_date + p_to_time) at time zone coalesce(nullif(p_time_zone, ''), 'Africa/Lagos')) < p_now - interval '2 minutes') then
    return json_build_object('ok', false, 'error', 'in_past');
  end if;

  if v_from_date is not distinct from p_to_date and v_from_time is not distinct from p_to_time and v_from_label is null then
    return json_build_object('ok', true, 'unchanged', true, 'title', v_title, 'to_date', p_to_date, 'to_time', p_to_time);
  end if;

  if p_kind = 'meeting' then
    update brief_items set
      original_start_time = case when moved_at is null then start_time else original_start_time end,
      original_time_label = case when moved_at is null then time_label else original_time_label end,
      start_time = p_to_time,
      time_label = null,
      moved_at = p_now, moved_by = p_actor, moved_by_member = member,
      updated_at = p_now, updated_by = p_actor, updated_by_member = member,
      version = version + 1
    where id = p_item;
  else
    update tasks set
      original_due_date = case when moved_at is null then due_date else original_due_date end,
      original_due_time = case when moved_at is null then due_time else original_due_time end,
      due_date = p_to_date,
      due_time = p_to_time,
      moved_at = p_now, moved_by = p_actor, moved_by_member = member,
      updated_at = p_now, updated_by = p_actor, updated_by_member = member,
      version = version + 1
    where id = p_item;
  end if;

  insert into time_changes (item_kind, item_id, item_title, from_date, from_time, from_label, to_date, to_time, note,
                            changed_by, changed_by_member, client_key, created_at)
  values (p_kind, p_item, left(v_title, 300), v_from_date, v_from_time, v_from_label, p_to_date, p_to_time, note,
          p_actor, member, p_client_key, p_now);

  return json_build_object('ok', true, 'unchanged', false, 'title', v_title,
    'from_date', v_from_date, 'from_time', v_from_time, 'from_label', v_from_label,
    'to_date', p_to_date, 'to_time', p_to_time, 'note', note, 'md_sees', v_md_sees,
    'created_by', v_created_by, 'created_by_member', v_created_by_member);
end;
$$;

-- Replace an item's pending reminders in one locked step: cancel the old ones, add the new ones (p_rows may be []).
create or replace function replace_reminders(p_kind text, p_item uuid, p_rows jsonb)
returns int
language plpgsql
as $$
declare
  n int;
begin
  perform pg_advisory_xact_lock(hashtextextended('md-reminders:' || p_item::text, 0));
  update scheduled_notifications set status = 'cancelled' where item_id = p_item and status = 'pending';
  insert into scheduled_notifications (item_kind, item_id, recipient, recipient_member, send_at, title, body, url, tag)
  select p_kind, p_item, r->>'recipient', nullif(r->>'recipient_member', '')::uuid, (r->>'send_at')::timestamptz,
         r->>'title', r->>'body', r->>'url', r->>'tag'
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Hand out reminders that are due, each to exactly ONE caller (two ticks at once never get the same row).
-- Anything more than p_late_minutes late is marked 'missed' instead; a send that was interrupted is marked
-- 'failed' rather than risk sending it twice.
create or replace function claim_due_reminders(p_now timestamptz, p_late_minutes int default 15, p_limit int default 50)
returns setof scheduled_notifications
language plpgsql
as $$
begin
  update scheduled_notifications
  set status = 'missed', last_error = coalesce(last_error, 'More than ' || p_late_minutes || ' minutes late')
  where status = 'pending' and send_at < p_now - make_interval(mins => p_late_minutes);
  update scheduled_notifications
  set status = 'failed', last_error = 'Stopped while sending'
  where status = 'sending' and claimed_at < p_now - interval '5 minutes';
  return query
  update scheduled_notifications s
  set status = 'sending', attempts = s.attempts + 1, claimed_at = p_now
  where s.id in (
    select id from scheduled_notifications
    where status = 'pending' and send_at <= p_now
    order by send_at
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  )
  returning s.*;
end;
$$;

grant select, insert, update, delete on table time_changes, pings, scheduled_notifications to service_role;
grant execute on function md_ping(text, uuid, text, text, text, text, uuid, text, timestamptz, int) to service_role;
grant execute on function md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date, text) to service_role;
grant execute on function replace_reminders(text, uuid, jsonb) to service_role;
grant execute on function claim_due_reminders(timestamptz, int, int) to service_role;
revoke execute on function md_ping(text, uuid, text, text, text, text, uuid, text, timestamptz, int) from public, anon, authenticated;
revoke execute on function md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date, text) from public, anon, authenticated;
revoke execute on function replace_reminders(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function claim_due_reminders(timestamptz, int, int) from public, anon, authenticated;

-- The every-minute schedule (Supabase Cron + pg_net) is NOT in this file, because it needs your live
-- Vercel address and CRON_SECRET: run supabase/cron.sql after this file (see docs/SETUP.md).

-- ─────────────────────────────────────────────────────────────
-- Security: the app talks to the database only from the server with the service key.
-- Turning on RLS with no policies blocks anyone using the public anon key.
-- ─────────────────────────────────────────────────────────────
alter table briefs enable row level security;
alter table brief_items enable row level security;
alter table tasks enable row level security;
alter table decisions enable row level security;
alter table push_subscriptions enable row level security;
alter table app_passcodes enable row level security;
alter table sessions enable row level security;
alter table auth_events enable row level security;
alter table day_summaries enable row level security;
alter table voice_notes enable row level security;

-- ─────────────────────────────────────────────────────────────
-- Grants. This Supabase project does NOT give the API roles access to new tables automatically,
-- so the server's service_role key needs these. (The public "anon" key gets nothing.)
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

-- ═════════════════════════════════════════════════════════════
-- Plan tomorrow, automatic sending, the MD's morning reminder, speed
-- (same as supabase/migrations/0004_plan_ahead_and_speed.sql)
-- ═════════════════════════════════════════════════════════════
-- ─────────────────────────────────────────────────────────────
-- Scheduled sending of a plan ("Will be sent automatically at 7:00am")
-- ─────────────────────────────────────────────────────────────
alter table briefs add column if not exists scheduled_send_at timestamptz;   -- when it will be sent (null = not scheduled)
alter table briefs add column if not exists scheduled_at timestamptz;        -- when the EA scheduled it
alter table briefs add column if not exists auto_send_status text;          -- what the automatic send did
alter table briefs add column if not exists auto_send_done_at timestamptz;
alter table briefs drop constraint if exists briefs_auto_send_status_check;
alter table briefs add constraint briefs_auto_send_status_check check (auto_send_status in ('sent', 'empty', 'missed'));

-- Send every plan whose time has come, each exactly ONCE: the row is locked and its schedule cleared in the
-- same step, so two checks running at the same moment can never both send it.
-- An empty plan is not sent ('empty'); a plan whose day has already passed is not sent ('missed').
-- A plan the EA already sent by hand just has its schedule cleared.
create or replace function claim_scheduled_briefs(p_now timestamptz, p_today date)
returns table (out_id uuid, out_date date, out_outcome text, out_total int, out_waiting int)
language plpgsql
as $$
declare
  b briefs%rowtype;
  n int;
  w int;
begin
  for b in
    select * from briefs
    where scheduled_send_at is not null and scheduled_send_at <= p_now
    order by scheduled_send_at
    for update skip locked
  loop
    if b.sent_at is not null then
      update briefs set scheduled_send_at = null where id = b.id;
      continue;
    end if;
    select count(*)::int, (count(*) filter (where i.kind = 'decision' and i.response is null))::int
      into n, w
      from brief_items i where i.brief_id = b.id;
    out_id := b.id; out_date := b.brief_date; out_total := n; out_waiting := w;
    if b.brief_date < p_today then
      update briefs set scheduled_send_at = null, auto_send_status = 'missed', auto_send_done_at = p_now where id = b.id;
      out_outcome := 'missed';
    elsif n = 0 then
      update briefs set scheduled_send_at = null, auto_send_status = 'empty', auto_send_done_at = p_now where id = b.id;
      out_outcome := 'empty';
    else
      update briefs set scheduled_send_at = null, sent_at = p_now, last_sent_at = p_now,
        auto_send_status = 'sent', auto_send_done_at = p_now
      where id = b.id;
      out_outcome := 'sent';
    end if;
    return next;
  end loop;
end;
$$;

-- ─────────────────────────────────────────────────────────────
-- Speed: one database trip instead of several for the things every page needs
-- ─────────────────────────────────────────────────────────────

-- The signed-in device (and the co-EA's name, and "last used" kept up to date) in one trip.
create or replace function md_session(p_hash text, p_touch_seconds int default 300)
returns json
language plpgsql
as $$
declare
  s sessions%rowtype;
  m team_members%rowtype;
  v_name text;
begin
  select * into s from sessions where token_hash = p_hash;
  if not found or s.revoked_at is not null then return null; end if;
  if s.role = 'co_ea' then
    if s.member_id is null then return null; end if;
    select * into m from team_members where id = s.member_id;
    if not found or not m.active then return null; end if;
    v_name := m.name;
  end if;
  if s.last_seen_at < now() - make_interval(secs => greatest(coalesce(p_touch_seconds, 300), 0)) then
    update sessions set last_seen_at = now() where id = s.id;
  end if;
  return json_build_object('id', s.id, 'role', s.role, 'member_id', s.member_id, 'device_label', s.device_label,
    'via_master', s.via_master, 'created_at', s.created_at, 'last_seen_at', s.last_seen_at, 'member_name', v_name);
end;
$$;

-- One day's plan: the brief, its items, and the time changes of its moved meetings, in one trip.
-- p_sent_only: only if it has been sent (the MD's screens).
create or replace function md_day(p_date date, p_sent_only boolean default false)
returns json
language sql
stable
as $$
  select case when b.id is null then json_build_object('brief', null, 'items', '[]'::json, 'moves', '[]'::json)
  else json_build_object(
    'brief', to_json(b),
    'items', coalesce((select json_agg(i order by i.created_at) from brief_items i where i.brief_id = b.id), '[]'::json),
    'moves', coalesce((
      select json_agg(c order by c.created_at desc) from time_changes c
      where c.item_id in (select x.id from brief_items x where x.brief_id = b.id and x.moved_at is not null)
    ), '[]'::json)
  ) end
  from (select 1) one
  left join briefs b on b.brief_date = p_date and (not coalesce(p_sent_only, false) or b.sent_at is not null);
$$;

-- What can be carried over into a day, from the most recent earlier plan (same rules as before:
-- an unsent plan gives all its items; a sent one its unanswered or "Discuss" decisions; never twice).
create or replace function md_carry_candidates(p_date date)
returns json
language sql
stable
as $$
  with prev as (
    select id, brief_date, sent_at from briefs where brief_date < p_date order by brief_date desc limit 1
  ),
  cur as (select id from briefs where brief_date = p_date),
  cand as (
    select i.* from brief_items i join prev on i.brief_id = prev.id
    where (prev.sent_at is null or (i.kind = 'decision' and (i.response is null or i.response = 'discuss')))
      and not exists (select 1 from brief_items c join cur on c.brief_id = cur.id where c.carried_from = i.id)
  )
  select json_build_object(
    'from', (select brief_date from prev),
    'unsent', coalesce((select sent_at is null from prev), false),
    'items', coalesce((select json_agg(c order by c.created_at) from cand c), '[]'::json)
  );
$$;

-- ─────────────────────────────────────────────────────────────
-- Speed: indexes for the common filters and sorts
-- (Already there: briefs by date (unique), items by brief, sessions by token (unique), follow-ups by
-- status and due date, reminders by send time, pings and time changes by item.)
-- ─────────────────────────────────────────────────────────────
create index if not exists briefs_scheduled_idx on briefs (scheduled_send_at) where scheduled_send_at is not null;
create index if not exists brief_items_carried_from_idx on brief_items (carried_from) where carried_from is not null;
create index if not exists brief_items_moved_idx on brief_items (brief_id) where moved_at is not null;
create index if not exists tasks_md_open_idx on tasks (due_date, created_at) where status <> 'done' and on_md_calendar;
create index if not exists tasks_owner_idx on tasks (owner, created_at desc) where owner is not null;
create index if not exists tasks_created_by_idx on tasks (created_by, created_at desc);
create index if not exists push_subscriptions_role_idx on push_subscriptions (role);

-- ─────────────────────────────────────────────────────────────
-- Only the server may call these.
-- ─────────────────────────────────────────────────────────────
grant select, insert, update, delete on table briefs to service_role;
grant execute on function claim_scheduled_briefs(timestamptz, date) to service_role;
grant execute on function md_respond(uuid, text, text, text, date, boolean, text) to service_role;
grant execute on function md_session(text, int) to service_role;
grant execute on function md_day(date, boolean) to service_role;
grant execute on function md_carry_candidates(date) to service_role;
revoke execute on function claim_scheduled_briefs(timestamptz, date) from public, anon, authenticated;
revoke execute on function md_respond(uuid, text, text, text, date, boolean, text) from public, anon, authenticated;
revoke execute on function md_session(text, int) from public, anon, authenticated;
revoke execute on function md_day(date, boolean) from public, anon, authenticated;
revoke execute on function md_carry_candidates(date) from public, anon, authenticated;

-- ═════════════════════════════════════════════════════════════
-- Working offline.
-- ═════════════════════════════════════════════════════════════
-- ─────────────────────────────────────────────────────────────
-- Changes sent from a phone's outbox are applied exactly ONCE.
-- Each change gets a unique id on the phone. The first time the server sees that id it "claims" it here,
-- applies the change and stores the answer; if the same change arrives again (the phone lost the answer,
-- or two tabs sent it at once), the stored answer is returned and nothing is applied twice.
-- Rows are tidied up by the daily check after 30 days.
-- ─────────────────────────────────────────────────────────────
create table if not exists processed_mutations (
  id uuid primary key,
  person text not null,                       -- who sent it: 'ea', 'boss' or 'co_ea:<member id>'
  op text not null,                           -- what it was, e.g. 'addTask'
  status text not null default 'pending',     -- pending (being applied) | done
  result jsonb,                               -- the answer sent back to the phone
  claimed_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
alter table processed_mutations drop constraint if exists processed_mutations_status_check;
alter table processed_mutations add constraint processed_mutations_status_check check (status in ('pending', 'done'));
create index if not exists processed_mutations_created_idx on processed_mutations (created_at);
alter table processed_mutations enable row level security;

-- Claim a change before applying it. Returns {"state": "new"} (apply it now), {"state": "done", "result": …}
-- (already applied: here is the answer), or {"state": "busy"} (it is being applied right now: try again shortly).
-- A claim older than p_stale_seconds whose change never finished (the server stopped half-way) can be taken over.
create or replace function md_claim_mutation(p_id uuid, p_person text, p_op text, p_stale_seconds int default 90)
returns json
language plpgsql
as $$
declare
  r processed_mutations%rowtype;
begin
  insert into processed_mutations (id, person, op) values (p_id, p_person, p_op)
  on conflict (id) do nothing;
  if found then
    return json_build_object('state', 'new');
  end if;
  select * into r from processed_mutations where id = p_id for update;
  if r.person <> p_person then
    return json_build_object('state', 'other_person');
  end if;
  if r.status = 'done' then
    return json_build_object('state', 'done', 'result', r.result);
  end if;
  if r.claimed_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 90), 10)) then
    update processed_mutations set claimed_at = now() where id = p_id;
    return json_build_object('state', 'new');
  end if;
  return json_build_object('state', 'busy');
end;
$$;

-- ─────────────────────────────────────────────────────────────
-- Why a device was signed out. 'lead' = the lead EA signed it out from Manage access (or changed the
-- passcode / removed the EA): that phone wipes what it saved offline, and its unsent changes are dropped.
-- 'signout' = the person signed out themselves.
-- ─────────────────────────────────────────────────────────────
alter table sessions add column if not exists revoked_reason text;

-- ─────────────────────────────────────────────────────────────
-- Only the server may use these.
-- ─────────────────────────────────────────────────────────────
grant select, insert, update, delete on table processed_mutations to service_role;
grant select, insert, update, delete on table sessions to service_role;
grant execute on function md_claim_mutation(uuid, text, text, int) to service_role;
revoke execute on function md_claim_mutation(uuid, text, text, int) from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────
-- Rate limits (the app runs on serverless functions, so the count lives in the database).
-- One row per bucket, key and time window. The key is a SHA-256 of the IP address, session or token, never the value.
-- md_rate_hit adds one hit and says whether it is still within the limit. The daily job deletes old rows.
-- ─────────────────────────────────────────────────────────────
create table if not exists rate_limits (
  bucket text not null,
  key_hash text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, key_hash, window_start)
);
alter table rate_limits enable row level security;
create index if not exists rate_limits_window_idx on rate_limits (window_start);

create or replace function md_rate_hit(p_bucket text, p_key_hash text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
as $$
declare
  w int := greatest(coalesce(p_window_seconds, 60), 1);
  start_at timestamptz := to_timestamp(floor(extract(epoch from now()) / w) * w);
  n int;
begin
  insert into rate_limits (bucket, key_hash, window_start, hits)
  values (left(p_bucket, 40), left(p_key_hash, 64), start_at, 1)
  on conflict (bucket, key_hash, window_start) do update set hits = rate_limits.hits + 1
  returning hits into n;
  return n <= greatest(coalesce(p_limit, 1), 1);
end;
$$;

grant select, insert, update, delete on table rate_limits to service_role;
grant execute on function md_rate_hit(text, text, int, int) to service_role;
revoke execute on function md_rate_hit(text, text, int, int) from public, anon, authenticated;

-- ═════════════════════════════════════════════════════════════
-- First-run setup and the lead EA's recovery code
-- (same as supabase/migrations/0007_first_run_setup.sql)
-- ═════════════════════════════════════════════════════════════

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

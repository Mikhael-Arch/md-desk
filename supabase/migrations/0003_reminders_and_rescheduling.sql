-- Upgrade 0003: "Remind MD", Change time, and reminders at the new time
-- Only for a database set up from an older version: a new install runs supabase/schema.sql, which has all of this.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.
-- Reminders are sent by an every-minute call to the app: after this, run supabase/cron.sql (once).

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
create or replace function md_move_item(
  p_kind text, p_item uuid, p_to_date date, p_to_time time, p_note text,
  p_actor text, p_member uuid, p_client_key text, p_now timestamptz, p_today date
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
     or (p_to_time is not null and ((p_to_date + p_to_time) at time zone 'Africa/Lagos') < p_now - interval '2 minutes') then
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
grant execute on function md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date) to service_role;
grant execute on function replace_reminders(text, uuid, jsonb) to service_role;
grant execute on function claim_due_reminders(timestamptz, int, int) to service_role;
revoke execute on function md_ping(text, uuid, text, text, text, text, uuid, text, timestamptz, int) from public, anon, authenticated;
revoke execute on function md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date) from public, anon, authenticated;
revoke execute on function replace_reminders(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function claim_due_reminders(timestamptz, int, int) from public, anon, authenticated;

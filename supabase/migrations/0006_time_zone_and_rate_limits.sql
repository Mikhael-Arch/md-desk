-- Upgrade 0006: any time zone for Change time, and rate limits
-- Only for a database set up from an older version: a new install runs supabase/schema.sql, which has all of this.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.

-- ─────────────────────────────────────────────────────────────
-- Change time: the "is this time already past?" check uses the office's time zone (NEXT_PUBLIC_TIME_ZONE),
-- which the app now passes in as p_time_zone.
-- ─────────────────────────────────────────────────────────────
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

grant execute on function md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date, text) to service_role;
revoke execute on function md_move_item(text, uuid, date, time, text, text, uuid, text, timestamptz, date, text) from public, anon, authenticated;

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

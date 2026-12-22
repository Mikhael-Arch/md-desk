-- Upgrade 0004: plan tomorrow the night before, automatic sending, the MD's morning reminder, speed
-- Only for a database set up from an older version: a new install runs supabase/schema.sql, which has all of this.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.
-- Run 0003 first (its every-minute check is what sends scheduled plans and the morning reminder).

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
-- The MD may answer decisions on TOMORROW's plan too, once it has been sent ("Send now" the night before).
-- (Same as before otherwise: only sent plans, never past days.)
-- ─────────────────────────────────────────────────────────────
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

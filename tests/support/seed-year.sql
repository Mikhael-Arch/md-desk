-- A year of realistic data for speed tests (TEST DATABASE ONLY). Days are in Lagos time.
with today as (select (now() at time zone 'Africa/Lagos')::date as d)
insert into briefs (brief_date, sent_at, last_sent_at, note)
select g::date, g + interval '7 hours 40 minutes', g + interval '7 hours 40 minutes', case when extract(dow from g) = 1 then 'Monday note' end
from today, generate_series(today.d - 365, today.d - 1, interval '1 day') g;

insert into brief_items (brief_id, kind, title, detail, start_time, duration_min, location, response, response_note, created_at, updated_at)
select b.id,
  (array['decision', 'meeting', 'fyi'])[1 + (n % 3)],
  'Item ' || n || ' for ' || b.brief_date,
  'Details: ' || repeat('lorem ipsum ', 15),
  case when n % 3 = 1 then make_time(9 + n % 8, (n % 4) * 15, 0) end,
  30,
  case when n % 3 = 1 then 'HQ' end,
  case when n % 3 = 0 then (array['approve', 'discuss', 'delegate'])[1 + (n / 3) % 3] end,
  case when n % 9 = 3 then 'Let us talk after lunch' end,
  b.brief_date + interval '7 hours',
  b.brief_date + interval '7 hours'
from briefs b, generate_series(1, 8) n;

with today as (select (now() at time zone 'Africa/Lagos')::date as d)
insert into tasks (title, owner, due_date, status, done_at, priority, on_md_calendar, created_at, updated_at)
select 'Follow-up ' || g,
  (array['Amina', 'Chris', 'HR', 'Chef', 'Accounts'])[1 + g % 5],
  today.d - 300 + (g % 360),
  case when g % 4 = 0 then 'open' when g % 4 = 1 then 'in_progress' else 'done' end,
  case when g % 4 > 1 then now() - (g % 365) * interval '1 day' end,
  (array['high', 'normal', 'low'])[1 + g % 3],
  g % 7 <> 0,
  now() - (g % 365) * interval '1 day',
  now() - (g % 365) * interval '1 day'
from today, generate_series(1, 3000) g;

with today as (select (now() at time zone 'Africa/Lagos')::date as d)
insert into decisions (decision, decided_on, owner, context, created_at)
select 'Decision ' || g, today.d - (g % 365), 'Amina', 'Context ' || repeat('x', 100), now() - (g % 365) * interval '1 day'
from today, generate_series(1, 1500) g;

insert into voice_notes (transcript, status, label, created_at)
select repeat('word ', 300), case when g % 3 = 0 then 'new' else 'done' end, 'Note ' || g, now() - (g % 365) * interval '1 day'
from generate_series(1, 1500) g;

insert into day_summaries (summary_date, body, sent_at)
select brief_date, 'Done today: ' || repeat('item, ', 40), brief_date + interval '17 hours' from briefs;

insert into auth_events (kind, role, device_label, created_at)
select 'signin', 'ea', 'iPhone', now() - (g % 365) * interval '1 day' from generate_series(1, 2000) g;

analyze;

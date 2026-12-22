-- Upgrade 0001: the first tables (plans, items, follow-ups, decisions, sign-in, voice notes)
-- The starting point the later upgrades build on. A new install runs supabase/schema.sql instead.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.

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

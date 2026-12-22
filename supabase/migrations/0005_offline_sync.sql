-- Upgrade 0005: working offline (exactly-once sync of queued changes)
-- Only for a database set up from an older version: a new install runs supabase/schema.sql, which has all of this.
-- Run the upgrades you haven't run yet, in number order: Supabase › SQL Editor › New query › paste the whole file › Run.
-- Safe to run again (it only adds what is missing), and it never deletes data.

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

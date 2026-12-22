// The test tools themselves. If these are wrong, other tests fail at random (and only on some machines).
import { expect, inject, it } from "vitest";
import { at, one, sql } from "../support/helpers";
import { TEST_START } from "../support/clock.mjs";
import { todayLocal } from "@/lib/dates";

const { url, serviceKey } = inject("testdb");
const rest = (path: string, init: RequestInit = {}) =>
  fetch(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: serviceKey, "content-type": "application/json", prefer: "return=representation", ...init.headers } });

// The stand-in for Supabase's REST layer once answered before its COMMIT. On a fast machine (GitHub's runners)
// the next query, on another connection, then ran first: rows missing right after an insert, foreign key errors,
// sign-ins that weren't there yet (401). Real Supabase answers after the commit.
it("the stand-in REST layer answers a write only once it is committed", async () => {
  // A commit that takes 300 ms (a deferred trigger runs at COMMIT), so answering early always shows.
  await sql(`create table public.commit_probe (id int primary key, fail boolean not null default false)`);
  try {
    await sql(`grant all on public.commit_probe to service_role`);
    await sql(`create function public.commit_probe_slow() returns trigger language plpgsql as $$
      begin perform pg_sleep(0.3); if new.fail then raise exception 'refused at commit'; end if; return null; end $$`);
    await sql(`create constraint trigger slow after insert or update on public.commit_probe
      deferrable initially deferred for each row execute function public.commit_probe_slow()`);

    expect((await rest("commit_probe", { method: "POST", body: JSON.stringify({ id: 1 }) })).status).toBe(201);
    expect(await sql(`select id from public.commit_probe`)).toEqual([{ id: 1 }]);

    // …and a write refused at COMMIT is reported as an error, not as saved.
    expect((await rest("commit_probe", { method: "POST", body: JSON.stringify({ id: 2, fail: true }) })).status).toBe(400);
    expect(await sql(`select id from public.commit_probe`)).toEqual([{ id: 1 }]);
  } finally {
    await sql(`drop table public.commit_probe`);
    await sql(`drop function if exists public.commit_probe_slow()`);
  }
});

it("the clock is fixed, and the app, the database and the stand-in REST layer agree on it", async () => {
  const dbTimes = async () => {
    const direct = (await one<{ t: Date }>(`select now() as t`))!.t.toISOString();
    const [row] = await (await rest("decisions", { method: "POST", body: JSON.stringify({ decision: "Clock" }) })).json();
    return { direct, created: new Date(row.created_at).toISOString(), day: row.decided_on };
  };
  expect(new Date().toISOString()).toBe(TEST_START);
  expect(await dbTimes()).toMatchObject({ direct: TEST_START, created: TEST_START, day: "2026-12-22" });

  at("2031-05-01T23:30:00.000Z"); // 00:30 the next day in Lagos
  expect(todayLocal()).toBe("2031-05-02");
  expect(await dbTimes()).toMatchObject({ direct: "2031-05-01T23:30:00.000Z", created: "2031-05-01T23:30:00.000Z", day: "2031-05-01" });
  await sql(`delete from decisions`);
});

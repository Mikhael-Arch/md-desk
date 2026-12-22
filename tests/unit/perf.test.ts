// Round E: a year of data. Each screen's data must load fast, and stay paged (never "load everything").
// Times here are on this laptop with a local database; real Supabase adds network time per query,
// which is why the number of queries per screen matters too (see docs/MAINTENANCE.md › Speed and size).
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { expectRedirect, fd, one, resetDb, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import { listPastDays, searchPastDays, getDay } from "@/lib/pastdays";
import { ensureFeed, feedIcs } from "@/lib/calendar";
import { GET as exportCsv } from "@/app/api/export/route";
import { addDays, todayLocal } from "@/lib/dates";
import { inject } from "vitest";

async function timed<T>(label: string, f: () => Promise<T>, maxMs: number): Promise<T> {
  const t0 = performance.now();
  const r = await f();
  const ms = Math.round(performance.now() - t0);
  console.log(`  ${label}: ${ms} ms`);
  expect(ms, label).toBeLessThan(maxMs);
  return r;
}

async function requests() {
  return (await (await fetch(`${inject("testdb").url}/__test/stats`)).json()).requests as number;
}

beforeAll(async () => {
  await resetDb();
  await sql(readFileSync("tests/support/seed-year.sql", "utf8"));
}, 120_000);

describe("a year of data", () => {
  it("is there", async () => {
    expect(await one(`select (select count(*) from briefs)::int b, (select count(*) from brief_items)::int i, (select count(*) from tasks)::int t`)).toEqual({ b: 365, i: 2920, t: 3000 });
    const size = (await one<{ mb: string }>(`select round(pg_database_size(current_database()) / 1048576.0, 1)::text as mb`))!.mb;
    console.log(`  database size with a year of data: ${size} MB (free plan limit: 500 MB)`);
  });

  it("Past days: first page, older page, search, one day", async () => {
    const r0 = await requests();
    const page = await timed("past days, first 30", () => listPastDays(), 1500);
    expect(page.days).toHaveLength(30);
    expect(page.hasOlder).toBe(true);
    console.log(`  past days list used ${(await requests()) - r0} database requests`);
    await timed("past days, 300 days back", () => listPastDays({ before: addDays(todayLocal(), -300) }), 1500);
    const found = await timed("search 'after lunch'", () => searchPastDays("after lunch"), 1500);
    expect(found.length).toBeGreaterThan(0);
    expect(found.flatMap((d) => d.items).length).toBeLessThanOrEqual(100);
    await timed("one past day", () => getDay(addDays(todayLocal(), -10), "boss"), 1000);
  });

  it("calendar links and backups", async () => {
    const feed = await ensureFeed("ea");
    const ics = await timed("EA calendar link", () => feedIcs(feed, "https://x"), 2000);
    expect(ics.length).toBeLessThan(2_000_000);
    useDevice(undefined);
    await expectRedirect(login(fd({ passcode: "master-ea-pass" })));
    const csv = await timed("tasks backup file (3000 rows)", async () => (await exportCsv(new Request("http://x/api/export?table=tasks"))).text(), 4000);
    expect(csv.split("\r\n").length).toBe(3001);
    const items = await timed("brief items backup file (2920 rows, 3 pages)", async () => (await exportCsv(new Request("http://x/api/export?table=brief_items"))).text(), 4000);
    expect(items.split("\r\n").length).toBe(2921); // paging by created_at + id: no row lost or repeated
  });

  it("the busy queries use indexes", async () => {
    const plans: [string, string][] = [
      ["open follow-ups by due date", `select * from tasks where status <> 'done' and due_date <= current_date order by due_date limit 50`],
      ["sent briefs, newest first", `select * from briefs where sent_at is not null and brief_date < current_date order by brief_date desc limit 31`],
      ["items of a brief", `select * from brief_items where brief_id = (select id from briefs limit 1)`],
      ["follow-ups closed in a window", `select * from tasks where status = 'done' and done_at >= now() - interval '30 days'`],
    ];
    await sql(`set enable_seqscan = off`); // with this little data Postgres might scan anyway; check an index exists for it
    for (const [label, q] of plans) {
      const plan = (await sql<{ "QUERY PLAN": string }>(`explain ${q}`)).map((r) => r["QUERY PLAN"]).join("\n");
      expect(plan, label).toMatch(/Index/);
    }
    await sql(`reset enable_seqscan`);
  });
});

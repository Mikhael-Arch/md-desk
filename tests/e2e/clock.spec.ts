// The browser tests' own clock: the page, its service worker, the app server and the database must all agree,
// whatever the real date is (tests/support/clock.mjs).
import { test, expect, now, PASS, resetDb, signIn, sql } from "./fixtures";
import { TEST_START } from "../support/clock.mjs";

test("the page, its service worker, the app and the database are on the same fixed-start clock", async ({ page, context }) => {
  await resetDb();
  await signIn(page, PASS.ea);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const times = {
    page: await page.evaluate(() => Date.now()),
    worker: await worker.evaluate(() => Date.now()),
    database: (await sql<{ t: Date }>(`select now() as t`))[0].t.getTime(),
    app: Date.parse((await (await page.request.get("/ea")).text()).match(/renderedAt\\?":\\?"([^"\\]+)/)?.[1] ?? ""), // written by the server
    signIn: (await sql<{ t: Date }>(`select last_seen_at as t from sessions`))[0].t.getTime(),
  };
  for (const [where, t] of Object.entries(times)) expect(Math.abs(t - now().getTime()), where).toBeLessThan(30_000);
  // …and it started this run at TEST_START (a run takes minutes, so it never gets near midnight).
  expect(now().getTime() - Date.parse(TEST_START)).toBeGreaterThan(0);
  expect(now().getTime() - Date.parse(TEST_START)).toBeLessThan(3 * 3600_000);
});

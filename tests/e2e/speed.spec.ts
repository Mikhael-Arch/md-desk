// Speed measurements (opt-in: SPEED=1 npx playwright test speed --project=iphone).
// Production build, iPhone-sized screen, a year of data, and a slow connection emulated by Chrome.
// Results are printed and written to test-results/speed/<SPEED_LABEL>.json (not part of the repository).
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, resetDb, makeBrief, makeItem, makeTask, newPhone, sql, signIn, todayLocal, PASS, fault } from "./fixtures";

test.skip(!process.env.SPEED, "speed measurements run only with SPEED=1");
test.describe.configure({ timeout: 300_000 });

const NETWORKS = {
  // Chrome DevTools presets.
  "slow-3g": { latency: 2000, downloadThroughput: 51_200, uploadThroughput: 51_200 },
  "fast-3g": { latency: 562.5, downloadThroughput: 180_000, uploadThroughput: 84_375 },
  none: null,
} as const;
type Net = keyof typeof NETWORKS;

const sessions = new WeakMap<Page, Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>>>();
async function throttle(page: Page, net: Net) {
  let cdp = sessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    sessions.set(page, cdp);
  }
  const n = NETWORKS[net];
  await cdp.send("Network.emulateNetworkConditions", n ? { offline: false, ...n } : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  return cdp;
}

async function dbRequests(): Promise<number> {
  return (await (await fetch("http://127.0.0.1:54394/__test/stats")).json()).requests as number;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Time from starting the navigation until `selector` is visible on screen (ms). */
async function timeToContent(page: Page, url: string, selector: string) {
  const t0 = Date.now();
  await page.goto(url, { waitUntil: "commit" });
  await page.locator(selector).first().waitFor({ state: "visible", timeout: 120_000 });
  return Date.now() - t0;
}

async function seed() {
  await resetDb();
  await sql(fs.readFileSync("tests/support/seed-year.sql", "utf8"));
  const today = todayLocal();
  await sql(`delete from briefs where brief_date >= $1`, [today]);
  const b = await makeBrief(today, true, "Driver will pick you up at 9:15.");
  for (let i = 0; i < 3; i++) await makeItem(b, { kind: "decision", title: `Approve supplier contract ${i + 1}`, detail: "Two quotes attached." });
  for (let i = 0; i < 3; i++) await makeItem(b, { kind: "meeting", title: `Meeting ${i + 1}`, start_time: `${10 + i}:30`, location: "HQ" });
  for (let i = 0; i < 2; i++) await makeItem(b, { kind: "fyi", title: `FYI ${i + 1}` });
  for (let i = 0; i < 20; i++) await makeTask({ title: `Open follow-up ${i}`, status: "open", due_date: today, owner: "Chris" });
}

test("measure", async ({ page }) => {
  const label = process.env.SPEED_LABEL || "run";
  const out: Record<string, unknown> = { label, at: new Date().toISOString() };
  await seed();

  // 1. Database round trips per page (each one is a network trip from Vercel to Supabase).
  await signIn(page, PASS.boss);
  const trips: Record<string, number> = {};
  for (const p of ["/boss"]) {
    await page.goto(p);
    const r0 = await dbRequests();
    await page.goto(p);
    await page.waitForLoadState("networkidle");
    trips[p] = (await dbRequests()) - r0;
  }
  const ea = await newPhone(page.context().browser()!, test.info().project.use);
  const eaPage = await ea.newPage();
  await signIn(eaPage, PASS.ea);
  for (const p of ["/ea", "/ea/followups", "/ea/decisions"]) {
    await eaPage.goto(p);
    const r0 = await dbRequests();
    await eaPage.goto(p);
    await eaPage.waitForLoadState("networkidle");
    trips[p] = (await dbRequests()) - r0;
  }
  out.dbRequestsPerPage = trips;

  // 2. Server time for the MD screen when each database trip takes 40 ms (Vercel and Supabase in different regions)
  //    and 3 ms (same region).
  const serverTime: Record<string, number> = {};
  for (const [name, delay] of [["same-region (3 ms/trip)", 3], ["other-region (40 ms/trip)", 40]] as const) {
    await fault("ok", delay);
    const xs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const res = await page.request.get("/boss");
      expect(res.ok()).toBe(true);
      xs.push(Date.now() - t0);
    }
    serverTime[name] = median(xs);
    const ys: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      const res = await eaPage.request.get("/ea");
      expect(res.ok()).toBe(true);
      ys.push(Date.now() - t0);
    }
    serverTime[`EA ${name}`] = median(ys);
  }
  await fault("ok", 3);
  out.serverTimeMs = serverTime;

  // 3. MD screen: time until the plan is on screen, first visit (nothing cached) and repeat visit, per network.
  const content: Record<string, number> = {};
  for (const net of ["fast-3g", "slow-3g"] as Net[]) {
    const ctx = await newPhone(page.context().browser()!, test.info().project.use);
    const p = await ctx.newPage();
    await signIn(p, PASS.boss);
    await p.goto("about:blank");
    // A fresh browser cache for the "first visit" number.
    const cdp = await throttle(p, net);
    await cdp.send("Network.clearBrowserCache");
    content[`${net} first visit`] = await timeToContent(p, "/boss", "text=Needs your decision");
    await p.goto("about:blank");
    content[`${net} repeat visit`] = await timeToContent(p, "/boss", "text=Needs your decision");
    await ctx.close();
  }
  out.mdTimeToContentMs = content;

  // 4. Tapping Approve: time until something visibly changes, and until the answer shows, on fast 3G.
  const taps: Record<string, number> = {};
  for (const net of ["fast-3g", "slow-3g"] as Net[]) {
    await sql(`update brief_items set response = null, responded_at = null`);
    await page.goto("/boss");
    await page.waitForLoadState("networkidle"); // the buttons only work once the page's scripts have loaded
    await page.waitForTimeout(500);
    await throttle(page, net);
    const r = await page.evaluate(async () => {
      const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve") as HTMLButtonElement;
      const item = btn.closest(".item")!;
      const before = item.textContent;
      const t0 = performance.now();
      let first = 0;
      let answered = 0;
      await new Promise<void>((resolve) => {
        const obs = new MutationObserver(() => {
          const now = performance.now();
          const el = document.querySelectorAll(".item")[[...document.querySelectorAll(".item")].indexOf(item)] ?? item;
          const text = (el.isConnected ? el : document.body).textContent ?? "";
          if (!first && text !== before) first = now - t0;
          if (!answered && /Approved/.test(document.querySelector(".sec-decision")?.textContent ?? "")) {
            answered = now - t0;
            obs.disconnect();
            resolve();
          }
        });
        obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
        btn.click();
        setTimeout(resolve, 60_000);
      });
      return { first, answered };
    });
    taps[`${net}: first visible feedback`] = Math.round(r.first);
    taps[`${net}: "Approved" shown`] = Math.round(r.answered);
    await throttle(page, "none");
  }
  out.approveTapMs = taps;

  console.log(JSON.stringify(out, null, 2));
  const dir = process.env.SPEED_DIR || path.join("test-results", "speed"); // test-results/ is emptied on each run: set SPEED_DIR to keep results
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${label}.json`), JSON.stringify(out, null, 2));
  await fault("ok");
  await ea.close();
});

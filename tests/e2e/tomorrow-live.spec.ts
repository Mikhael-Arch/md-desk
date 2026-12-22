// Plan tomorrow, the sending choices, greetings, live updates and instant taps, on phone-sized screens.
// Live updates go through a local stand-in for Supabase Realtime (tests/support/fake-realtime.mjs).
import { randomBytes, scryptSync } from "crypto";
import type { Page } from "@playwright/test";
import { test, expect, resetDb, makeBrief, makeItem, newPhone, now, sql, signIn, otherPhone, todayLocal, addDays, PASS, fault } from "./fixtures";

test.beforeEach(async () => {
  await resetDb();
  await fetch("http://127.0.0.1:54394/__test/realtime", { method: "DELETE" });
});

const CHANNEL = "md-desk-e2e-live-channel-0123456789abcdefghij";
const SERVICE_KEY = "test-service-role-key-not-a-real-secret-0001";
const realtime = async () => (await (await fetch("http://127.0.0.1:54394/__test/realtime")).json()) as { broadcasts: { topic: string; event: string; payload: unknown }[]; open: number; joins: { topic: string }[] };
/** What the server sends after a change made outside the app (here: straight in the database). */
const signal = () =>
  fetch("http://127.0.0.1:54394/realtime/v1/api/broadcast", {
    method: "POST",
    headers: { apikey: SERVICE_KEY, "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ topic: CHANNEL, event: "changed", payload: { changed: "brief" } }] }),
  });
const live = (p: Page) => p.evaluate(() => document.documentElement.dataset.live);
const CO_PASS = "chris-pass-4821";
function hash(code: string) {
  const salt = randomBytes(16);
  return ["scrypt", 16384, 8, 1, salt.toString("base64"), scryptSync(code, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64")].join("$");
}
const short = (iso: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso + "T12:00:00Z"));

test("the lead EA plans tomorrow: schedule for 7:00, change, cancel, send now; the MD sees it labelled Tomorrow", async ({ page, browser, errors }, info) => {
  const today = todayLocal();
  const tomorrow = addDays(today, 1);
  await signIn(page, PASS.ea);
  await page.getByRole("link", { name: "Tomorrow", exact: true }).click();
  await expect(page.getByRole("link", { name: "Tomorrow", exact: true })).toHaveAttribute("aria-current", "page");
  // The header shows the day being planned.
  const long = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(tomorrow + "T12:00:00Z"));
  await expect(page.locator(".appbar .date")).toContainText(long.replace(",", ""));
  await expect(page.getByText("Not scheduled yet.")).toBeVisible();

  const addForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Add to tomorrow's brief" }) });
  await addForm.locator('select[name="kind"]').selectOption("decision");
  await addForm.locator('input[name="title"]').fill("Approve the board pack");
  await addForm.getByRole("button", { name: "Add to tomorrow's brief" }).click();
  await expect(page.locator(".item .title", { hasText: "Approve the board pack" })).toBeVisible();

  // Schedule for 7:00 is pre-selected.
  await expect(page.getByRole("radio", { name: /Schedule for 7:00 am/ })).toBeChecked();
  await page.getByRole("button", { name: "Schedule for 7:00 am" }).click();
  await expect(page.getByTestId("schedule-box").getByText("Will be sent automatically at 7:00 am")).toBeVisible();
  expect((await sql(`select to_char(scheduled_send_at at time zone 'Africa/Lagos', 'HH24:MI') as t from briefs where brief_date = $1`, [tomorrow]))[0]).toEqual({ t: "07:00" });

  // Change › 8:15.
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Time to send").fill("08:15");
  await page.getByRole("button", { name: "Save time" }).click();
  await expect(page.getByTestId("schedule-box").getByText("Will be sent automatically at 8:15 am")).toBeVisible();

  // Cancel.
  await page.getByTestId("schedule-box").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Not scheduled yet.")).toBeVisible();

  // The MD sees nothing of it yet.
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await expect(md.locator("body")).not.toContainText("Approve the board pack");
  await expect(md.getByRole("link", { name: /Tomorrow ·/ })).toHaveCount(0);

  // Send now.
  await page.getByRole("radio", { name: /Send now/ }).check();
  await page.getByRole("button", { name: "Send to MD now (1)" }).click();
  await expect(page.getByRole("button", { name: "Re-send to MD (1)" })).toBeVisible();

  // The MD's open screen updates by itself (live), offers Tomorrow, and they can answer it tonight.
  await expect(md.getByText("Tomorrow's plan is ready. Tap to read")).toBeVisible({ timeout: 5000 });
  await md.getByRole("link", { name: `Tomorrow · ${short(tomorrow)}` }).click();
  await expect(md.locator(".date")).toHaveText(`Tomorrow · ${short(tomorrow)}`);
  await expect(md.getByText("Approve the board pack")).toBeVisible();
  await md.getByRole("button", { name: "Approve" }).click();
  await expect(md.getByText("Approved", { exact: true })).toBeVisible();
  await expect(page.getByText("MD: Approved")).toBeVisible({ timeout: 5000 }); // the EA's screen, live
  expect(errors).toEqual([]);
});

test("the co-EA adds to tomorrow (labelled), and can't schedule or send", async ({ page, browser, errors }, info) => {
  await sql(`insert into team_members (name, role, passcode_hash) values ('Chris Okafor', 'co_ea', $1)`, [hash(CO_PASS)]);
  await signIn(page, CO_PASS);
  await page.goto("/ea?day=tomorrow");
  const addForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Add to tomorrow's brief" }) });
  await addForm.locator('input[name="title"]').fill("Chris's item for tomorrow");
  await addForm.getByRole("button", { name: "Add to tomorrow's brief" }).click();
  await expect(page.getByText("Added by me")).toBeVisible();
  await expect(page.getByRole("button", { name: /Schedule|Send/ })).toHaveCount(0);
  await expect(page.getByText(/Only the lead EA can send, schedule or re-send/)).toBeVisible();

  const lead = await otherPhone(browser, info.project.use, PASS.ea);
  await lead.goto("/ea?day=tomorrow");
  await expect(lead.getByText("Added by Chris Okafor")).toBeVisible();
  // QuickAdd opened on the Tomorrow screen adds to tomorrow.
  await lead.getByRole("button", { name: "Quick add" }).click();
  await expect(lead.getByRole("radio", { name: "Tomorrow", exact: true })).toHaveAttribute("aria-checked", "true");
  await lead.getByRole("dialog").getByLabel("Title").fill("Quick one for tomorrow");
  await lead.getByRole("button", { name: "Add to tomorrow's brief" }).click();
  await expect(lead.locator(".item .title", { hasText: "Quick one for tomorrow" })).toBeVisible();
  // (The item shows at once, before it's saved: wait for the save itself.)
  await expect
    .poll(async () => (await sql(`select b.brief_date::text as d from brief_items i join briefs b on b.id = i.brief_id where i.title = 'Quick one for tomorrow'`))[0])
    .toEqual({ d: addDays(todayLocal(), 1) });
  expect(errors).toEqual([]);
});

test("greeting: the phone's own time, no flicker, and it changes by itself at noon", async ({ browser, errors }, info) => {
  // The MD is in Dubai: 11:59:50 there is 07:59:50 UTC.
  const ctx = await newPhone(browser, { ...info.project.use, timezoneId: "Asia/Dubai" });
  const md = await ctx.newPage();
  const errs: string[] = [];
  md.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  await md.clock.install({ time: new Date("2027-03-10T07:59:50Z") });
  await signIn(md, PASS.boss);
  await expect(md.getByRole("heading", { level: 1 })).toHaveText("Good morning, Sir");
  await md.clock.fastForward(15_000);
  await expect(md.getByRole("heading", { level: 1 })).toHaveText("Good afternoon, Sir");
  expect(errs.filter((e) => /hydrat|did not match/i.test(e))).toEqual([]);

  // The EAs: with their names.
  await sql(`insert into app_settings (key, value) values ('lead_name', 'Daniel') on conflict (key) do update set value = excluded.value`);
  const ea = await otherPhone(browser, { ...info.project.use, timezoneId: "Africa/Lagos" }, PASS.ea);
  await expect(ea.locator(".greet-line")).toHaveText(/^Good (morning|afternoon|evening), Daniel$/);
  await ctx.close();
  expect(errors).toEqual([]);
});

test("live: changes appear on other open screens within seconds, with an 'Updated' flash; typing is never replaced", async ({ page, browser, errors }, info) => {
  const today = todayLocal();
  const b = await makeBrief(today, true);
  const decision = await makeItem(b, { kind: "decision", title: "Hire a new chef" });
  const fyi = await makeItem(b, { kind: "fyi", title: "Generator serviced", created_by: "ea" });
  await signIn(page, PASS.ea);
  await expect.poll(() => live(page)).toBe("open");
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await expect.poll(() => live(md)).toBe("open");
  expect((await realtime()).joins.every((j) => j.topic === `realtime:${CHANNEL}`)).toBe(true);

  // The MD approves › the EA's screen shows it, flashing "Updated", without a reload.
  await md.getByRole("button", { name: "Approve" }).click();
  const item = page.locator(`#item-${decision}`);
  await expect(item.getByText("MD: Approved")).toBeVisible({ timeout: 3000 });
  await expect(item.getByText("Updated")).toBeVisible();
  // Nothing but a signal went through Realtime.
  for (const m of (await realtime()).broadcasts) {
    expect(m.topic).toBe(CHANNEL);
    expect(m.payload).toEqual({ changed: expect.stringMatching(/^(brief|tasks|decisions|inbox|pings|all)$/) });
  }

  // The EA is typing in an edit form when someone else changes that item: their text stays, they are asked.
  const row = page.locator(`#item-${fyi}`);
  await row.getByText("Edit", { exact: true }).click();
  const title = row.locator('input[name="title"]');
  await title.fill("Generator serviced, typed by me");
  const member = (await sql<{ id: string }>(`insert into team_members (name, role) values ('Chris', 'co_ea') returning id`))[0].id;
  await sql(`update brief_items set title = 'Generator serviced on Monday', version = version + 1, updated_by = 'co_ea', updated_by_member = $1, updated_at = now() where id = $2`, [member, fyi]);
  await signal();
  await expect(row.getByText("This item was changed by Chris. Reload it?")).toBeVisible({ timeout: 3000 });
  await expect(title).toHaveValue("Generator serviced, typed by me");
  await expect(row.locator(".title").first()).toHaveText("Generator serviced on Monday"); // the item itself is up to date
  // Saving anyway never overwrites Chris's change: their title is kept and they are asked which to use.
  await row.getByRole("button", { name: "Save changes" }).click();
  const ask = page.getByTestId("outbox-attention");
  await expect(ask).toContainText(/Chris changed the title to .*Generator serviced on Monday.* just before you saved/);
  expect((await sql(`select title from brief_items where id = $1`, [fyi]))[0]).toEqual({ title: "Generator serviced on Monday" });
  await expect(ask.getByRole("button", { name: "Use your “Generator serviced, typed by me”" })).toBeVisible();
  await expect(row.locator(".title").first()).toHaveText("Generator serviced on Monday");
  await ask.getByRole("button", { name: /^Keep/ }).click();
  await expect(ask).toHaveCount(0);
  expect((await sql(`select title from brief_items where id = $1`, [fyi]))[0]).toEqual({ title: "Generator serviced on Monday" });
  expect(errors).toEqual([]);
});

test("live: offline bar, refresh on reconnect and on return, paused in the background, every 60 s otherwise", async ({ page, context, errors }) => {
  const today = todayLocal();
  const b = await makeBrief(today, true);
  await makeItem(b, { kind: "fyi", title: "First" });
  await page.clock.install({ time: now() });
  await signIn(page, PASS.ea);
  await expect.poll(() => live(page)).toBe("open");

  // No connection: a quiet bar; back online: it refreshes.
  await context.setOffline(true);
  await expect(page.getByTestId("offline-bar")).toContainText(/^Offline: last updated \d{1,2}:\d{2}\s?(am|pm)$/);
  await makeItem(b, { kind: "fyi", title: "Added while offline" });
  await context.setOffline(false);
  await expect(page.getByTestId("offline-bar")).toHaveCount(0);
  await expect(page.getByText("Added while offline")).toBeVisible({ timeout: 5000 });

  // In the background: no connection, no timers.
  const setVisible = (v: boolean) =>
    page.evaluate((visible) => {
      Object.defineProperty(document, "visibilityState", { value: visible ? "visible" : "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, v);
  const openBefore = (await realtime()).open; // (other tests' phones may still be connected)
  await setVisible(false);
  await expect.poll(() => live(page)).toBe("paused");
  await expect.poll(async () => (await realtime()).open).toBe(openBefore - 1);
  const before = await page.evaluate(() => Number(document.documentElement.dataset.liveRefreshes || 0));
  await page.clock.fastForward(130_000);
  expect(await page.evaluate(() => Number(document.documentElement.dataset.liveRefreshes || 0))).toBe(before);

  // Back to the front: refreshes and reconnects.
  await makeItem(b, { kind: "fyi", title: "Added in the background" });
  await setVisible(true);
  await expect(page.getByText("Added in the background")).toBeVisible({ timeout: 5000 });
  await expect.poll(() => live(page)).toBe("open");

  // Realtime dropped (weak network) and a change missed: the 60-second refresh catches it.
  await fetch("http://127.0.0.1:54394/__test/realtime/drop");
  await makeItem(b, { kind: "fyi", title: "Missed signal" });
  await page.clock.fastForward(61_000);
  await expect(page.getByText("Missed signal")).toBeVisible({ timeout: 5000 });
  expect(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|WebSocket/.test(e))).toEqual([]);
});

test("instant taps: Approve shows at once and saves in the background; with no connection it waits on the phone and is sent later", async ({ page, context, errors }) => {
  const b = await makeBrief(todayLocal(), true);
  await makeItem(b, { kind: "decision", title: "Buy a van" });
  await makeItem(b, { kind: "decision", title: "Open on Sunday" });
  await signIn(page, PASS.boss);
  await page.waitForLoadState("networkidle");
  // A slow server: the answer still shows straight away, marked "waiting to send" until it's saved.
  await page.route("**/api/sync", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const first = page.locator(".sec-decision .item").filter({ hasText: "Buy a van" });
  const t0 = Date.now();
  await first.getByRole("button", { name: "Approve" }).click();
  await expect(first.getByText("Approved", { exact: true })).toBeVisible({ timeout: 400 });
  expect(Date.now() - t0).toBeLessThan(1000);
  await expect(first).toHaveAttribute("data-sync", "waiting");
  await expect(first).toHaveAttribute("data-sync", "done", { timeout: 5000 });
  await expect(first.getByRole("button", { name: "Change answer" })).toBeVisible();
  expect((await sql(`select response from brief_items where title = 'Buy a van'`))[0]).toEqual({ response: "approve" });
  await page.unroute("**/api/sync");

  // No connection: the answer stays (not lost, not undone), and is sent once they're back online.
  await context.setOffline(true);
  const second = page.locator(".sec-decision .item").filter({ hasText: "Open on Sunday" });
  await second.getByRole("button", { name: "Approve" }).click();
  await expect(second.getByText("Approved", { exact: true })).toBeVisible();
  await expect(second).toHaveAttribute("data-sync", "waiting");
  await expect(second.getByText("Saved on your phone. It will be sent when you're back online.")).toBeVisible();
  await expect(page.getByTestId("outbox-pill")).toContainText("1 change waiting to send");
  expect((await sql(`select response from brief_items where title = 'Open on Sunday'`))[0]).toEqual({ response: null });
  await context.setOffline(false);
  await expect.poll(async () => (await sql(`select response from brief_items where title = 'Open on Sunday'`))[0], { timeout: 20_000 }).toEqual({ response: "approve" });
  await expect(second).toHaveAttribute("data-sync", "done", { timeout: 10_000 });
  expect(errors.filter((e) => !/Failed to fetch|ERR_FAILED|ERR_INTERNET_DISCONNECTED|net::/.test(e))).toEqual([]);
});

test("instant taps for the EA: an added item and Done show at once", async ({ page, errors }) => {
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await page.waitForLoadState("networkidle");
  await page.route("**/ea/**", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.getByText("New follow-up").click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add follow-up" }) });
  await form.locator('input[name="title"]').fill("Call the landlord");
  await form.getByRole("button", { name: "Add follow-up" }).click();
  await expect(page.locator(".pending-item", { hasText: "Call the landlord" })).toBeVisible({ timeout: 400 });
  const item = page.locator(".item:not(.pending-item)", { hasText: "Call the landlord" });
  await expect(item).toBeVisible({ timeout: 5000 });
  await expect(page.locator(".pending-item")).toHaveCount(0);
  await item.getByRole("button", { name: "Done", exact: true }).click();
  await expect(item).toHaveClass(/is-done/, { timeout: 400 });
  await expect(item).toHaveCount(0, { timeout: 5000 }); // saved: it leaves the Open list
  expect((await sql(`select status from tasks where title = 'Call the landlord'`))[0]).toEqual({ status: "done" });
  expect(errors).toEqual([]);
});

test("a tapped tab shows a page outline at once while a slow page loads, then the page", async ({ page, errors }) => {
  await signIn(page, PASS.ea);
  await page.waitForLoadState("networkidle");
  await fault("ok", 1200); // a slow database: the Follow-ups page takes a while
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Follow-ups" }).click();
  await expect(page.getByTestId("nav-skeleton")).toBeVisible({ timeout: 300 });
  await expect(page.getByRole("heading", { name: "Follow-ups" })).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("nav-skeleton")).toHaveCount(0);
  await fault("ok");
  expect(errors).toEqual([]);
});

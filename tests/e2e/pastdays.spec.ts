import { test, expect, resetDb, makeBrief, makeItem, makeTask, sql, signIn, todayLocal, addDays, PASS } from "./fixtures";

test.beforeEach(resetDb);

test("the MD can look back at past days, read-only, with nothing EA-only", async ({ page, errors }) => {
  const today = todayLocal();
  const y = addDays(today, -1);
  const b = await makeBrief(y, true, "Note for Sir");
  await makeItem(b, { title: "Buy new freezer", response: "approve", responded_at: new Date().toISOString() });
  await makeItem(b, { title: "Hire chef", response: "discuss", response_note: "After prayers", responded_at: new Date().toISOString() });
  await makeItem(b, { title: "Board meeting", kind: "meeting", time_label: "10:00" });
  await makeItem(b, { title: "Sales up", kind: "fyi" });
  const draft = await makeBrief(addDays(today, -2), false);
  await makeItem(draft, { title: "SECRET-DRAFT item" });
  await makeTask({ title: "Closed yesterday", status: "done", done_at: `${y}T10:00:00Z`, owner: "Chris" });
  await sql(`insert into voice_notes (transcript) values ('SECRET-INBOX transcript')`);
  await sql(`insert into day_summaries (summary_date, body, sent_at) values ($1, 'Summary body here', now())`, [y]);

  await signIn(page, PASS.boss);
  await page.getByRole("link", { name: /Past days/ }).click();
  await expect(page.getByRole("heading", { name: "Past days" })).toBeVisible();
  const card = page.locator(".day-card").first();
  await expect(card).toContainText(/Yesterday · /);
  await expect(card).toContainText("Approved: Buy new freezer");
  await expect(card).toContainText("“After prayers”");
  await expect(card).toContainText("10:00");
  await expect(card).toContainText("1 follow-up closed");
  await expect(card.getByRole("link", { name: /End-of-day summary/ })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("SECRET");

  await page.getByLabel("Search past plans").fill("chef");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.locator(".day-card")).toHaveCount(1);
  await expect(page.locator(".day-card")).toContainText("Hire chef");

  await page.goto(`/boss/past/${y}`);
  await expect(page.getByText(/can.t be changed here/)).toBeVisible();
  await expect(page.getByText("Closed yesterday")).toBeVisible();
  await expect(page.getByText("Summary body here")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Change answer/ })).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("SECRET");

  // An unsent day is not visible, even by typing the address.
  await page.goto(`/boss/past/${addDays(today, -2)}`);
  await expect(page.getByText("There's no sent plan for this day.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("SECRET");
  expect(errors).toEqual([]);
});

test("the EA's History opens the same day view", async ({ page, errors }) => {
  const y = addDays(todayLocal(), -1);
  const b = await makeBrief(y, true);
  await makeItem(b, { title: "Shared item", response: "approve", responded_at: new Date().toISOString() });
  await signIn(page, PASS.ea);
  await page.goto("/ea/history");
  await page.waitForLoadState("networkidle"); // a tap while the page is still starting up can be ignored (seen once in 3 runs)
  const day = page.locator(`a[href="/ea/history?date=${y}"]`);
  await expect(async () => {
    if (!page.url().includes("date=")) await day.click();
    await expect(page).toHaveURL(new RegExp(`date=${y}`), { timeout: 3000 });
  }).toPass({ timeout: 15000 });
  await expect(page.getByText("Shared item")).toBeVisible();
  await page.getByRole("link", { name: /See it as the MD sees it/ }).click();
  await expect(page).toHaveURL(new RegExp(`/boss/past/${y}$`));
  await expect(page.getByText("Approved", { exact: false }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

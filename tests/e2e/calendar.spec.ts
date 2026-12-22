import { test, expect, resetDb, makeTask, sql, signIn, otherPhone, todayLocal, addDays, PASS } from "./fixtures";

test.beforeEach(resetDb);

test("EA adds a timed meeting; the MD sees it, can subscribe, and never sees internal follow-ups", async ({ page, browser, errors }, info) => {
  const today = todayLocal();
  await makeTask({ title: "Visible follow-up", owner: "Amina", status: "open", due_date: addDays(today, 2) });
  await makeTask({ title: "SECRET internal follow-up", owner: "Amina", status: "open", due_date: addDays(today, 2), on_md_calendar: false });

  await signIn(page, PASS.ea);
  // (No items yet, so the add form is already open.)
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add to brief" }) });
  await form.locator('select[name="kind"]').selectOption("meeting");
  await form.locator('input[name="start_time"]').fill("14:30");
  await form.locator('input[name="title"]').fill("Board, Q1 review");
  await form.getByText("Meeting length, place").click();
  await form.locator('select[name="duration_min"]').selectOption("60");
  await form.locator('input[name="location"]').fill("HQ");
  await form.getByRole("button", { name: "Add to brief" }).click();
  await expect(page.getByText("2:30 pm")).toBeVisible();
  await page.getByRole("button", { name: /Send brief to MD/ }).click();
  await expect(page.getByRole("button", { name: /Re-send to MD/ })).toBeVisible();

  // Manage access shows the MD's calendar link.
  await page.goto("/ea/access");
  const calCard = page.locator("#md-calendar");
  await expect(calCard.getByRole("button", { name: "Copy link" })).toBeVisible();
  await expect(calCard.getByRole("link", { name: /Send via WhatsApp/ })).toHaveAttribute("href", /wa\.me.*api%2Fcalendar%2F/);
  await expect(calCard.getByRole("button", { name: /Reset the MD.s calendar link/ })).toBeVisible();

  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await expect(md.getByText("Board, Q1 review")).toBeVisible();
  await expect(md.getByText("2:30 pm", { exact: true })).toBeVisible();
  await expect(md.getByText("HQ", { exact: true })).toBeVisible();
  await expect(md.getByText("Visible follow-up")).toBeVisible();
  await expect(md.locator("body")).not.toContainText("SECRET");
  const sub = md.getByRole("link", { name: /Add to my calendar/ });
  await expect(sub).toHaveAttribute("href", /^webcal:\/\/127\.0\.0\.1:3100\/api\/calendar\/[A-Za-z0-9_-]{43}\.ics$/);

  // The link itself serves a calendar with the meeting and without the internal follow-up.
  const href = (await sub.getAttribute("href"))!.replace(/^webcal:/, "http:");
  const res = await md.request.get(href);
  expect(res.status()).toBe(200);
  const ics = await res.text();
  expect(ics).toContain("SUMMARY:Board\\, Q1 review");
  expect(ics).toContain("Follow-up: Visible follow-up (Amina)");
  expect(ics).not.toContain("SECRET");
  expect((await md.request.get(href.replace(/[A-Za-z0-9_-]{43}\.ics$/, "x".repeat(43) + ".ics"))).status()).toBe(404);

  // One meeting as a file.
  const one = await md.request.get(await md.getByRole("link", { name: "Add to calendar" }).getAttribute("href").then((h) => h!));
  expect(one.headers()["content-type"]).toContain("text/calendar");

  const rows = await sql(`select count(*)::int as n from calendar_feeds where owner = 'boss' and revoked_at is null`);
  expect(rows[0]).toEqual({ n: 1 });
  expect(errors).toEqual([]);
});

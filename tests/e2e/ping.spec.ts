import { createECDH, randomBytes, scryptSync } from "crypto";
import { test, expect, resetDb, makeBrief, makeItem, sql, signIn, otherPhone, todayLocal, PASS } from "./fixtures";

// The whole "Remind MD" flow on phone-sized screens: an EA pings › the MD opens it › Change time › +30 ›
// both EAs see the new time › reminders are scheduled. Notifications go to a local stand-in push service
// (tests/e2e/push-sink.mjs), so this checks they really left the app.

const SINK = "http://127.0.0.1:54396";
const received = async () => ((await (await fetch(SINK)).json()) as { path: string }[]).map((p) => p.path);
const CO_PASS = "chris-pass-4821";

function hash(code: string) {
  const salt = randomBytes(16);
  return ["scrypt", 16384, 8, 1, salt.toString("base64"), scryptSync(code, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64")].join("$");
}
/** A phone with notifications on (real encryption keys; the push service is the local stand-in). */
async function phone(role: string, name: string, memberId: string | null = null) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  await sql(`insert into push_subscriptions (role, endpoint, p256dh, auth, member_id) values ($1, $2, $3, $4, $5)`, [
    role,
    `https://127.0.0.1:54395/push/${name}`,
    ecdh.getPublicKey().toString("base64url"),
    randomBytes(16).toString("base64url"),
    memberId,
  ]);
}
const clock12 = (min: number) => {
  const h = Math.floor(min / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(min % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

test.beforeEach(async () => {
  await resetDb();
  await fetch(`${SINK}/reset`, { method: "POST" });
});

test("EA pings › MD opens › Change time › +30 › both EAs see it › reminders are set", async ({ page, browser, errors }, info) => {
  const lagos = new Date(Date.now() + 3600_000);
  const nowMin = lagos.getUTCHours() * 60 + lagos.getUTCMinutes();
  test.skip(nowMin > 23 * 60 + 15, "Too close to Lagos midnight for a +30 move within the same day");
  // A meeting in about an hour (or, late in the evening, one that started 10 minutes ago).
  const startMin = nowMin < 22 * 60 ? Math.ceil((nowMin + 60) / 5) * 5 : Math.floor((nowMin - 10) / 5) * 5;
  const start = `${String(Math.floor(startMin / 60)).padStart(2, "0")}:${String(startMin % 60).padStart(2, "0")}`;

  const member = (await sql<{ id: string }>(`insert into team_members (name, role, passcode_hash) values ('Chris Okafor', 'co_ea', $1) returning id`, [hash(CO_PASS)]))[0].id;
  const b = await makeBrief(todayLocal(), true);
  const id = await makeItem(b, { kind: "meeting", title: "Supplier meeting", start_time: start, duration_min: 30, location: "HQ", created_by: "ea" });
  await phone("boss", "md");
  await phone("ea", "lead");
  await phone("co_ea", "chris", member);

  // 1. The co-EA reminds the MD.
  await signIn(page, CO_PASS);
  const item = page.locator(`#item-${id}`);
  await item.getByRole("button", { name: "Remind MD" }).click();
  const sheet = page.getByRole("dialog", { name: "Remind MD" });
  await sheet.getByText("Sir, they're ready for you").click();
  await sheet.getByRole("button", { name: "Send to MD now" }).click();
  await expect(page.getByText("Sent to the MD")).toBeVisible();
  await expect(item.getByText(/Sent \d\d:\d\d by you/)).toBeVisible();
  await expect.poll(received).toEqual(["/push/md"]);
  const ping = (await sql<{ id: string; message: string }>(`select id, message from pings`))[0];
  expect(ping.message).toBe("Sir, they're ready for you");

  // 2. The MD taps the notification: it opens the meeting.
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await md.goto(`/boss/item/meeting/${id}?ping=${ping.id}`);
  await expect(md.getByText("Sir, they're ready for you")).toBeVisible();
  await expect(md.getByRole("button", { name: "Got it" })).toBeVisible();
  await expect.poll(async () => (await sql(`select opened_at is not null as seen from pings`))[0].seen).toBe(true);

  // 3. Change time › +30: the button already shows the resulting time.
  await md.getByRole("button", { name: "Change time" }).click();
  const plus30 = md.getByRole("button", { name: /^\+30 min \(/ });
  const label = (await plus30.textContent())!;
  const expected = startMin > nowMin ? clock12(startMin + 30) : label.match(/\((.*)\)/)![1];
  expect(label).toBe(`+30 min (${expected})`);
  await plus30.click();
  await expect(md.getByText(`Moved to ${expected}. Your EAs have been told.`)).toBeVisible();
  const cal = md.getByRole("link", { name: "Add updated time to calendar" });
  await expect(cal).toBeVisible();
  const ics = await (await md.request.get((await cal.getAttribute("href"))!)).text();
  expect(ics).toContain(`UID:meeting-${id}@md-desk`);
  expect(ics).toContain("SEQUENCE:2");

  const row = (await sql<{ start: string; duration_min: number; original: string }>(
    `select to_char(start_time, 'HH24:MI') as start, duration_min, to_char(original_start_time, 'HH24:MI') as original from brief_items where id = $1`,
    [id]
  ))[0];
  expect(clock12(Number(row.start.slice(0, 2)) * 60 + Number(row.start.slice(3)))).toBe(expected);
  expect(row).toMatchObject({ duration_min: 30, original: start });

  // 4. Both EAs were told, and both screens show the new time with "Moved by MD from …".
  await expect.poll(async () => (await received()).sort()).toEqual(["/push/chris", "/push/lead", "/push/md"]);
  const from = clock12(startMin);
  await page.reload();
  await expect(item.locator(".moved-time")).toContainText(expected);
  await expect(item.getByText(`Moved by MD from ${from}`)).toBeVisible();
  await expect(item.getByText(/Seen \d\d:\d\d/)).toBeVisible();
  const lead = await otherPhone(browser, info.project.use, PASS.ea);
  const leadItem = lead.locator(`#item-${id}`);
  await expect(leadItem.locator(".moved-time")).toContainText(expected);
  await expect(leadItem.getByText(`Moved by MD from ${from}`)).toBeVisible();
  await expect(leadItem.getByText(/Sent \d\d:\d\d by Chris Okafor/)).toBeVisible();

  // 5. Reminders for the new time: MD, lead EA, and Chris (they pinged it); 10 minutes before and at the start.
  const due = await sql<{ recipient: string; n: number }>(
    `select recipient, count(*)::int as n from scheduled_notifications where item_id = $1 and status = 'pending' group by recipient order by recipient`,
    [id]
  );
  expect(due).toEqual([
    { recipient: "boss", n: 2 },
    { recipient: "co_ea", n: 2 },
    { recipient: "ea", n: 2 },
  ]);

  // 6. Anti-spam: the lead EA can't ping the same meeting again for 3 minutes, and is told when they can.
  await leadItem.getByRole("button", { name: "Remind MD" }).click();
  const leadSheet = lead.getByRole("dialog", { name: "Remind MD" });
  await expect(leadSheet.getByText(/send another reminder at \d\d:\d\d/i)).toBeVisible();
  await expect(leadSheet.getByRole("button", { name: "Send to MD now" })).toBeDisabled();

  // 7. The MD's plan shows the new time; nothing EA-only.
  await md.goto("/boss");
  await expect(md.getByText(expected, { exact: true })).toBeVisible();
  await expect(md.locator("body")).not.toContainText("Moved by");
  await expect(md.locator("body")).not.toContainText("Chris");
  expect(errors).toEqual([]);
});

test("the EA is warned straight away when the MD's phone can't get notifications", async ({ page, errors }) => {
  const b = await makeBrief(todayLocal(), true);
  const id = await makeItem(b, { kind: "meeting", title: "Board call", start_time: "23:55", created_by: "ea" });
  await signIn(page, PASS.ea);
  await page.locator(`#item-${id}`).getByRole("button", { name: "Remind MD" }).click();
  const sheet = page.getByRole("dialog", { name: "Remind MD" });
  await expect(sheet.getByText("MD's phone isn't receiving notifications. Call instead.")).toBeVisible();
  await sheet.getByText("Sir, they're ready for you").click();
  await sheet.getByRole("button", { name: "Send to MD now" }).click();
  await expect(sheet.getByRole("alert").filter({ hasText: "Call instead" }).last()).toBeVisible();
  expect((await sql(`select count(*)::int as n from pings`))[0]).toEqual({ n: 0 });
  expect(errors).toEqual([]);
});

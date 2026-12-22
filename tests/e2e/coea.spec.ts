import { randomBytes, scryptSync } from "crypto";
import { test, expect, resetDb, makeBrief, makeItem, makeTask, sql, signIn, otherPhone, todayLocal, PASS } from "./fixtures";

test.beforeEach(resetDb);

const CO_PASS = "chris-pass-4821";
function hash(code: string) {
  const salt = randomBytes(16);
  return ["scrypt", 16384, 8, 1, salt.toString("base64"), scryptSync(code, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64")].join("$");
}
async function addChris() {
  return (
    await sql<{ id: string }>(`insert into team_members (name, role, passcode_hash) values ('Chris Okafor', 'co_ea', $1) returning id`, [hash(CO_PASS)])
  )[0].id;
}

test("the other EA adds to the brief, sees who added what, and can't send", async ({ page, browser, errors }, info) => {
  const memberId = await addChris();
  const today = todayLocal();
  const b = await makeBrief(today, false);
  await makeItem(b, { title: "Lead's decision", created_by: "ea" });
  await makeTask({ title: "Lead's follow-up", owner: "Amina", status: "open", created_by: "ea" });

  await signIn(page, CO_PASS);
  await expect(page).toHaveURL(/\/ea$/);
  await expect(page.getByText("Added by the lead EA")).toBeVisible();
  await expect(page.getByRole("button", { name: /Send brief to MD/ })).toHaveCount(0);
  await expect(page.getByText(/Only the lead EA can send/)).toBeVisible();

  await page.locator("summary", { hasText: "Add to brief" }).click();
  const addForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Add to brief" }) });
  await addForm.locator('select[name="kind"]').selectOption("fyi");
  await addForm.locator('input[name="title"]').fill("Chris's FYI");
  await page.getByRole("button", { name: "Add to brief" }).click();
  await expect(page.getByText("Chris's FYI")).toBeVisible();
  await expect(page.getByText("Added by me")).toBeVisible();
  const row = (await sql(`select created_by, created_by_member from brief_items where title = 'Chris''s FYI'`))[0];
  expect(row).toEqual({ created_by: "co_ea", created_by_member: memberId });

  // More: no Manage access, Backup or summary for them.
  await page.goto("/ea/more");
  await expect(page.getByText("Chris Okafor (EA)")).toBeVisible();
  await expect(page.getByRole("link", { name: /Manage access/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Backup/ })).toHaveCount(0);
  for (const path of ["/ea/access", "/ea/backup", "/ea/summary"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/ea$/); // bounced back to their Today screen (still signed in)
  }

  // Follow-ups: "Added by" filter.
  await page.goto("/ea/followups");
  await page.getByRole("link", { name: "Me", exact: true }).click();
  await expect(page.getByText("Lead's follow-up")).toHaveCount(0);

  // The lead sees their item labelled with their name, then sends.
  const leadPhone = await otherPhone(browser, info.project.use, PASS.ea);
  await expect(leadPhone.getByText("Added by Chris Okafor")).toBeVisible();
  await leadPhone.getByRole("button", { name: /Send brief to MD/ }).click();
  await expect(leadPhone.getByRole("button", { name: /Re-send to MD/ })).toBeVisible();

  // The MD sees both items and no labels at all.
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  await expect(md.getByText("Chris's FYI")).toBeVisible();
  await expect(md.getByText("Lead's decision")).toBeVisible();
  await expect(md.locator("body")).not.toContainText("Added by");
  await expect(md.locator("body")).not.toContainText("Chris Okafor");
  expect(errors).toEqual([]);
});

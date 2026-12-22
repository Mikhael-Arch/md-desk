// Working offline: screens open with no connection, changes wait on the phone and are sent once,
// in order, conflicts ask, signed-out phones are wiped, and the phone never keeps secrets or other people's data.
// Uses context.setOffline (which also cuts the service worker off), on iPhone and Android sizes.
import { readFileSync } from "node:fs";
import { createECDH, randomBytes } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { addDays, expect, makeBrief, makeItem, makeTask, now as testNow, PASS, resetDb, signIn, sql, test, todayLocal } from "./fixtures";

test.beforeEach(resetDb);

type Saved = { meta: Record<string, unknown>; outbox: Record<string, any>[]; pages: { url: string; html: string; person: string }[]; caches: string[] };

/** Everything this phone keeps for offline use: IndexedDB (meta, outbox, pages) and the Cache Storage text. */
async function saved(page: Page): Promise<Saved> {
  return page.evaluate(async () => {
    const db: IDBDatabase = await new Promise((ok, no) => {
      const r = indexedDB.open("md-desk-offline");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    const all = (name: string) =>
      new Promise<any[]>((ok) => {
        if (!db.objectStoreNames.contains(name)) return ok([]);
        const r = db.transaction(name).objectStore(name).getAll();
        r.onsuccess = () => ok(r.result);
        r.onerror = () => ok([]);
      });
    const meta: Record<string, unknown> = {};
    for (const m of await all("meta")) meta[m.key] = m.value;
    const out = { meta, outbox: await all("outbox"), pages: await all("pages"), caches: [] as string[] };
    db.close();
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      for (const req of await c.keys()) {
        const res = await c.match(req);
        const type = res?.headers.get("content-type") || "";
        out.caches.push(`${req.url}\n${/text|javascript|json|css|html/.test(type) ? await res!.text() : ""}`);
      }
    }
    return out;
  });
}

/** Wait until the service worker controls the page and has saved the person's screens for offline use. */
async function ready(page: Page, mustHave: string[]) {
  const controlled = () => page.evaluate(() => !!navigator.serviceWorker?.controller);
  try {
    await expect.poll(controlled, { timeout: 10_000 }).toBe(true);
  } catch {
    // Seen once under load: note the worker's state, then reopen the page, as a person reopening the app would.
    const st = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration("/");
      return r ? { active: r.active?.state, waiting: r.waiting?.state, installing: r.installing?.state } : null;
    });
    console.log("service worker not in control after 10 s:", JSON.stringify(st));
    await page.reload();
    await expect.poll(controlled, { timeout: 20_000 }).toBe(true);
  }
  await expect
    .poll(async () => {
      const s = await saved(page);
      const urls = new Set(s.pages.map((p) => p.url));
      return mustHave.filter((u) => !urls.has(u));
    }, { timeout: 30_000 })
    .toEqual([]);
}

/** Change a queued entry on the phone (e.g. make it look older), as if time had passed. */
async function editQueued(page: Page, op: string, patch: Record<string, unknown>) {
  await page.evaluate(
    async ({ op, patch }) => {
      const db: IDBDatabase = await new Promise((ok) => {
        const r = indexedDB.open("md-desk-offline");
        r.onsuccess = () => ok(r.result);
      });
      const tx = db.transaction("outbox", "readwrite");
      const st = tx.objectStore("outbox");
      const list: any[] = await new Promise((ok) => {
        const r = st.getAll();
        r.onsuccess = () => ok(r.result);
      });
      for (const e of list.filter((e) => e.op === op)) st.put({ ...e, ...patch });
      await new Promise((ok) => (tx.oncomplete = ok));
      db.close();
    },
    { op, patch }
  );
}

/** The MD's phone has notifications on (the push service is the local stand-in, tests/e2e/push-sink.mjs). */
async function mdPhone() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  await sql(`insert into push_subscriptions (role, endpoint, p256dh, auth) values ('boss', $1, $2, $3)`, [
    "https://127.0.0.1:54395/push/md",
    ecdh.getPublicKey().toString("base64url"),
    randomBytes(16).toString("base64url"),
  ]);
}

const count = async (q: string, p: unknown[] = []) => Number((await sql<{ n: number }>(q, p))[0].n);
const offlineBar = (p: Page) => p.getByTestId("offline-bar");
const pill = (p: Page) => p.getByTestId("outbox-pill");
const ask = (p: Page) => p.getByTestId("outbox-attention");

async function goOffline(ctx: BrowserContext, page: Page) {
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
}

// ─────────────────────────────────────────────────────────────────────────────

test("the EA's screens open with no connection; server-only screens say so", async ({ page, context }) => {
  const today = todayLocal();
  const b = await makeBrief(today, true);
  await makeItem(b, { kind: "meeting", title: "Supplier meeting", start_time: "15:00" });
  await makeTask({ title: "Call the landlord", owner: "Amina", status: "open", due_date: today });
  await sql(`insert into decisions (decision, decided_on) values ('Close early on Friday', $1)`, [today]);
  await signIn(page, PASS.ea);
  const screens = ["/ea", "/ea/followups", "/ea/decisions", "/ea/inbox", "/ea/more", "/ea/history"];
  await ready(page, screens);

  await goOffline(context, page);
  for (const url of screens) {
    await page.goto(url);
    await expect(offlineBar(page), url).toContainText("Offline: last updated");
  }
  await page.goto("/ea");
  await expect(page.getByText("Supplier meeting")).toBeVisible();
  await page.goto("/ea/followups");
  await expect(page.getByText("Call the landlord")).toBeVisible();
  await page.goto("/ea/decisions");
  await expect(page.getByText("Close early on Friday")).toBeVisible();
  for (const url of ["/ea/access", "/ea/status", "/ea/backup"]) {
    await page.goto(url);
    await expect(page.getByText("Available when you're online"), url).toBeVisible();
  }
});

test("the MD's screens open with no connection, and their phone keeps nothing they can't see and no secrets", async ({ page, context }) => {
  const today = todayLocal();
  const b = await makeBrief(today, true, "Morning, Sir");
  const meeting = await makeItem(b, { kind: "meeting", title: "Bank meeting", start_time: "16:00" });
  await makeItem(b, { kind: "decision", title: "Buy a van" });
  await makeTask({ title: "Internal: chase the plumber", status: "open", on_md_calendar: false });
  await makeTask({ title: "Sign the lease", status: "open", due_date: today, on_md_calendar: true });
  await sql(`insert into voice_notes (transcript, label) values ('Secret inbox words from a voice note', 'MD 7am')`);
  const draft = await makeBrief(addDays(today, 1), false);
  await makeItem(draft, { kind: "fyi", title: "Unsent draft for tomorrow" });
  await signIn(page, PASS.boss);
  await ready(page, ["/boss", "/boss/help", "/boss/past", `/boss/item/meeting/${meeting}`]);

  await goOffline(context, page);
  for (const url of ["/boss", "/boss/help", "/boss/past", `/boss/item/meeting/${meeting}`]) {
    await page.goto(url);
    await expect(offlineBar(page), url).toContainText("Offline: last updated");
  }
  await page.goto("/boss");
  await expect(page.getByText("Buy a van")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" }).first()).toBeVisible();

  // Nothing the MD can't see, and nothing secret, is stored on their phone.
  const s = await saved(page);
  const text = JSON.stringify(s.meta) + JSON.stringify(s.outbox) + s.pages.map((p) => p.url + p.html).join("\n") + s.caches.join("\n");
  expect(s.pages.every((p) => p.person === "boss")).toBe(true);
  expect(s.pages.some((p) => p.url.startsWith("/ea"))).toBe(false);
  for (const hidden of ["Internal: chase the plumber", "Secret inbox words", "Unsent draft for tomorrow"]) expect(text).not.toContain(hidden);
  const secrets = Object.values(JSON.parse(readFileSync(".testdb/e2e-secrets.json", "utf8")) as Record<string, string>);
  for (const v of [...secrets, PASS.boss, PASS.ea]) expect(text.includes(v), "a secret was stored on the phone").toBe(false);
  const cookie = (await context.cookies()).find((c) => c.name === "md_session")!;
  expect(cookie.httpOnly).toBe(true);
  expect(text).not.toContain(cookie.value);
  for (const row of await sql<{ token: string }>(`select token from calendar_feeds`)) expect(text).not.toContain(row.token);
});

test("changes made offline survive closing the app, then go once, in order, with temporary ids replaced", async ({ page, context }) => {
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await ready(page, ["/ea/followups"]);
  await goOffline(context, page);

  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add follow-up" }) });
  for (const title of ["First offline", "Second offline"]) {
    const box = page.locator("details").filter({ hasText: "New follow-up" });
    if (title !== "First offline") await expect.poll(() => box.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false); // closes once saved
    if (!(await box.evaluate((d) => (d as HTMLDetailsElement).open))) await page.getByText("New follow-up").click();
    await form.locator('input[name="title"]').fill(title);
    await form.getByRole("button", { name: "Add follow-up" }).click();
    await expect(page.locator('.pending-item[data-sync="waiting"]', { hasText: title })).toBeVisible();
  }
  // Done on something that isn't saved yet (a temporary id).
  await page.locator(".pending-item", { hasText: "Second offline" }).getByRole("button", { name: /Done/ }).click();
  await expect(pill(page)).toContainText("3 changes waiting to send");

  // Close the app and open it again, still offline: the changes are still there.
  const again = await context.newPage();
  await page.close();
  await again.goto("/ea/followups");
  await expect(offlineBar(again)).toBeVisible();
  await expect(again.locator(".pending-item", { hasText: "First offline" })).toBeVisible();
  await expect(pill(again)).toContainText("3 changes waiting to send");
  expect(await count(`select count(*)::int as n from tasks`)).toBe(0);

  await context.setOffline(false);
  await again.evaluate(() => window.dispatchEvent(new Event("online")));
  // All three changes arrive (the Done waits for its follow-up to be saved first).
  await expect.poll(() => sql<{ title: string; status: string }>(`select title, status from tasks order by created_at, title`), { timeout: 20_000 }).toEqual([
    { title: "First offline", status: "open" },
    { title: "Second offline", status: "done" },
  ]);
  expect((await sql<{ title: string }>(`select title from tasks order by created_at`)).map((r) => r.title)).toEqual(["First offline", "Second offline"]); // in order
  await expect(pill(again)).toHaveCount(0, { timeout: 15_000 });
  expect(await count(`select count(*)::int as n from processed_mutations`)).toBe(3);
});

test("same thing changed by two people: the other value is kept and the late person chooses", async ({ page, context }) => {
  const t = await makeTask({ title: "Gas cylinders", owner: "Amina", status: "open", created_by: "ea" });
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await ready(page, ["/ea/followups"]);
  await goOffline(context, page);
  await page.locator(`[data-oid="${t}"]`).getByRole("button", { name: /Done/ }).click();
  await expect(page.locator(`[data-oid="${t}"]`)).toHaveAttribute("data-sync", "waiting");
  // Meanwhile Chris marks it Blocked.
  const member = (await sql<{ id: string }>(`insert into team_members (name, role) values ('Chris', 'co_ea') returning id`))[0].id;
  await sql(`update tasks set status = 'blocked', version = version + 1, updated_by = 'co_ea', updated_by_member = $1 where id = $2`, [member, t]);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(ask(page)).toContainText("Chris marked this Blocked while you were offline.", { timeout: 20_000 });
  expect((await sql(`select status from tasks where id = $1`, [t]))[0]).toEqual({ status: "blocked" });
  await ask(page).getByRole("button", { name: "Use Done" }).click();
  await expect.poll(async () => (await sql(`select status from tasks where id = $1`, [t]))[0], { timeout: 15_000 }).toEqual({ status: "done" });
  const log = await sql<{ summary: string }>(`select summary from team_activity where action = 'conflict' order by created_at`);
  expect(log.map((l) => l.summary)).toEqual([expect.stringMatching(/^Conflict on “Gas cylinders”/), expect.stringMatching(/^Resolved/)]);
  // The lead EA sees it in Manage access.
  await page.goto("/ea/access");
  await expect(page.getByText(/Conflict on “Gas cylinders”/)).toBeVisible();
});

test("different fields changed by two people: both changes are kept", async ({ page, context }) => {
  const t = await makeTask({ title: "Gas cylinders", owner: "Amina", status: "open", created_by: "ea" });
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await ready(page, ["/ea/followups"]);
  await goOffline(context, page);
  const row = page.locator(`[data-oid="${t}"]`);
  await row.getByText("Edit", { exact: true }).click();
  await row.locator('input[name="title"]').fill("Gas cylinders x3");
  await row.getByRole("button", { name: "Save changes" }).click();
  await expect(row).toHaveAttribute("data-sync", "waiting");
  await sql(`update tasks set owner = 'Bola', version = version + 1, updated_by = 'ea' where id = $1`, [t]);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(async () => (await sql(`select title, owner from tasks where id = $1`, [t]))[0], { timeout: 20_000 }).toEqual({ title: "Gas cylinders x3", owner: "Bola" });
  await expect(ask(page)).toHaveCount(0);
});

test("the MD's answer wins over the EA clearing it offline", async ({ page, context }) => {
  const b = await makeBrief(todayLocal(), true);
  const item = await makeItem(b, { kind: "decision", title: "New menu", response: "discuss", responded_at: testNow().toISOString() });
  await signIn(page, PASS.ea);
  await ready(page, ["/ea"]);
  await goOffline(context, page);
  page.once("dialog", (d) => void d.accept());
  await page.locator(`[data-oid="${item}"]`).getByText("Edit", { exact: true }).click();
  await page.locator(`[data-oid="${item}"]`).getByRole("button", { name: "Clear MD's answer" }).click();
  await sql(`update brief_items set response = 'approve', responded_at = now(), version = version + 1 where id = $1`, [item]);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(ask(page)).toContainText(/The MD answered “Approved?” at .* while you were offline, so the MD.s answer was kept/, { timeout: 20_000 });
  expect((await sql(`select response from brief_items where id = $1`, [item]))[0]).toEqual({ response: "approve" });
});

test("edited offline but deleted meanwhile: says so and offers to re-create it", async ({ page, context }) => {
  const t = await makeTask({ title: "Order napkins", owner: "Amina", status: "open", created_by: "ea" });
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await ready(page, ["/ea/followups"]);
  await goOffline(context, page);
  await page.locator(`[data-oid="${t}"]`).getByRole("button", { name: /Done/ }).click();
  const row = (await sql(`select row_to_json(t) as r from tasks t where id = $1`, [t]))[0].r;
  await sql(`insert into deleted_items (token, table_name, row_id, row_data, deleted_by) values (md5(random()::text), 'tasks', $1, $2, 'co_ea')`, [t, row]);
  await sql(`delete from tasks where id = $1`, [t]);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(ask(page)).toContainText("“Order napkins” was deleted by someone else while you were offline", { timeout: 20_000 });
  await ask(page).getByRole("button", { name: "Re-create “Order napkins”" }).click();
  await expect.poll(() => count(`select count(*)::int as n from tasks where title = 'Order napkins' and owner = 'Amina'`), { timeout: 15_000 }).toBe(1);
});

test("Remind MD: 'Will send when you're back online'; late asks first; after the meeting ended it isn't sent", async ({ page, context }) => {
  const now = testNow();
  const lagosHm = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  const b = await makeBrief(todayLocal(), true);
  const soon = await makeItem(b, { kind: "meeting", title: "Landlord", start_time: lagosHm(new Date(now.getTime() + 60 * 60_000)), duration_min: 30 });
  await mdPhone();
  const ending = await makeItem(b, { kind: "meeting", title: "Auditors", start_time: lagosHm(new Date(now.getTime() + 60 * 60_000)), duration_min: 30 });
  await signIn(page, PASS.ea);
  await ready(page, ["/ea"]);
  await goOffline(context, page);
  for (const id of [soon, ending]) {
    await page.locator(`[data-oid="${id}"]`).getByRole("button", { name: "Remind MD" }).click();
    await page.getByRole("button", { name: "Send to MD now" }).click();
    await expect(page.getByText("Will send when you're back online.").first()).toBeVisible();
  }
  // 25 minutes pass with no connection; meanwhile the Auditors meeting is moved earlier and has ended.
  await editQueued(page, "pingMd", { made_at: new Date(now.getTime() - 25 * 60_000).toISOString(), next_at: 0 });
  await sql(`update brief_items set start_time = $1 where id = $2`, [lagosHm(new Date(now.getTime() - 90 * 60_000)), ending]);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(ask(page).filter({ hasText: "This reminder is 25 minutes late. Still send it?" })).toBeVisible({ timeout: 20_000 });
  const auditors = ask(page).filter({ hasText: "Remind MD: Auditors" });
  await expect(auditors).toContainText("Not sent: the meeting has already ended");
  await expect(auditors).not.toContainText("Not saved");
  expect(await count(`select count(*)::int as n from pings`)).toBe(0);
  await ask(page).filter({ hasText: "25 minutes late" }).getByRole("button", { name: "Send it" }).click();
  await expect.poll(() => count(`select count(*)::int as n from pings where item_id = $1`, [soon]), { timeout: 15_000 }).toBe(1);
  expect(await count(`select count(*)::int as n from pings where item_id = $1`, [ending])).toBe(0);
});

test("a device signed out from Manage access is wiped on its next connection, and its queued changes are not sent", async ({ page, context }) => {
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await ready(page, ["/ea/followups"]);
  await goOffline(context, page);
  await page.getByText("New follow-up").click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add follow-up" }) });
  await form.locator('input[name="title"]').fill("Queued before I was removed");
  await form.getByRole("button", { name: "Add follow-up" }).click();
  await expect(pill(page)).toContainText("1 change waiting to send");
  await sql(`update sessions set revoked_at = now(), revoked_reason = 'lead' where role = 'ea'`);
  await context.setOffline(false);
  // A nudge in case the browser's own "online" event is late. It may already have fired, and the phone already
  // be on its way to the sign-in page (that's what this test checks), which ends the page this runs in.
  await page.evaluate(() => window.dispatchEvent(new Event("online"))).catch((e: Error) => {
    if (!/Execution context was destroyed|navigation/.test(e.message)) throw e;
  });
  await page.waitForURL(/\/login/, { timeout: 20_000 });
  await expect.poll(async () => {
    const s = await saved(page);
    return { outbox: s.outbox.length, pages: s.pages.length };
  }, { timeout: 10_000 }).toEqual({ outbox: 0, pages: 0 });
  expect(await count(`select count(*)::int as n from tasks`)).toBe(0);
});

test("signing out with changes not yet sent asks first, and signing out clears the phone", async ({ page, context }) => {
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await ready(page, ["/ea/followups", "/ea/more"]);
  // The server is having trouble: the change stays waiting.
  await context.route("**/api/sync", (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"retry":true}' }));
  await page.getByText("New follow-up").click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add follow-up" }) });
  await form.locator('input[name="title"]').fill("Not sent yet");
  await form.getByRole("button", { name: "Add follow-up" }).click();
  await expect(pill(page)).toContainText("1 change waiting to send", { timeout: 20_000 });
  await page.goto("/ea/more");
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await page.getByRole("button", { name: "Sign out of this device" }).click();
  expect(asked).toBe("1 change hasn't been sent. Sign out anyway?");
  await expect(page).toHaveURL(/\/ea\/more/);
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Sign out of this device" }).click();
  await page.waitForURL(/\/login/);
  const s = await saved(page);
  expect({ outbox: s.outbox.length, pages: s.pages.length }).toEqual({ outbox: 0, pages: 0 });
  await context.unroute("**/api/sync");
});

test("a new version deployed while offline: 'New version available: Refresh' once back online", async ({ page, context }) => {
  await signIn(page, PASS.ea);
  await ready(page, ["/ea", "/ea/followups"]);
  await goOffline(context, page);
  await page.goto("/ea/followups");
  await expect(offlineBar(page)).toBeVisible();
  // The new version is deployed: the server now reports another build.
  await context.route("**/api/state", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, build: "newer-build-123" } });
  });
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const bar = page.getByTestId("update-bar");
  await expect(bar).toContainText("New version available", { timeout: 30_000 });
  await bar.getByRole("button", { name: "Refresh" }).click();
  await page.waitForLoadState("load");
  await expect(page).toHaveURL(/\/ea\/followups/);
  await context.unroute("**/api/state");
});

test("losing the connection while the screen refreshes in the background keeps the screen (no reload), so a tap isn't lost", async ({ page, context }) => {
  const b = await makeBrief(todayLocal(), true);
  await makeItem(b, { kind: "decision", title: "Buy a van" });
  await makeItem(b, { kind: "decision", title: "Open on Sunday" });
  await signIn(page, PASS.boss);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => ((window as unknown as { __samePage: boolean }).__samePage = true));
  // A slow server: the refresh after a saved answer is still on its way when the signal goes.
  let held = 0;
  await page.route("**/boss**", async (route) => {
    if (route.request().headers()["rsc"] === "1") {
      held++;
      await new Promise((r) => setTimeout(r, 1500));
    }
    await route.continue().catch(() => {});
  });
  const first = page.locator(".sec-decision .item").filter({ hasText: "Buy a van" });
  await first.getByRole("button", { name: "Approve" }).click();
  await expect(first).toHaveAttribute("data-sync", "done", { timeout: 5000 });
  await context.setOffline(true);
  await page.waitForTimeout(300); // the held refresh fails now
  expect(held).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage ?? false)).toBe(true); // not reloaded
  const second = page.locator(".sec-decision .item").filter({ hasText: "Open on Sunday" });
  await second.getByRole("button", { name: "Approve" }).click();
  await expect(second.getByText("Approved", { exact: true })).toBeVisible({ timeout: 2000 });
  await expect(second).toHaveAttribute("data-sync", "waiting");
  await page.unroute("**/boss**");

  // Back online: the answer is sent and the screen refreshes again (Next's router isn't left stuck).
  await makeItem(b, { kind: "fyi", title: "Added while offline" });
  await context.setOffline(false);
  await expect.poll(async () => (await sql(`select response from brief_items where title = 'Open on Sunday'`))[0], { timeout: 20_000 }).toEqual({ response: "approve" });
  await expect(page.getByText("Added while offline")).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage ?? false)).toBe(true);
});

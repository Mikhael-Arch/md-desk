// Attacks in a real browser on phone-sized screens: XSS, role escalation by URL, offline saves,
// layout with big text and dark mode, speed on a slow connection, and secrets in what the browser downloads.
import fs from "node:fs";
import path from "node:path";
import { test, expect, resetDb, makeBrief, makeItem, makeTask, sql, signIn, otherPhone, todayLocal, addDays, PASS } from "./fixtures";

test.beforeEach(resetDb);

const XSS = `<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>"'&`;

test("text that looks like code is shown as text on every screen (no XSS)", async ({ page, browser, errors }, info) => {
  const today = todayLocal();
  const b = await makeBrief(today, true, XSS);
  await makeItem(b, { title: XSS, detail: XSS, kind: "decision" });
  await makeItem(b, { title: `Meeting ${XSS}`, kind: "meeting", location: XSS, start_time: "10:00" });
  await makeTask({ title: XSS, owner: XSS, status: "open", due_date: today });
  await sql(`insert into voice_notes (transcript, label) values ($1, $1)`, [XSS]);
  const y = addDays(today, -1);
  const yb = await makeBrief(y, true);
  await makeItem(yb, { title: XSS, response: "discuss", response_note: XSS });

  await signIn(page, PASS.ea);
  for (const p of ["/ea", "/ea/followups", "/ea/inbox", "/ea/history", `/ea/history?date=${y}`, "/ea/week"]) {
    await page.goto(p);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  }
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  for (const p of ["/boss", "/boss/past", `/boss/past/${y}`]) {
    await md.goto(p);
    await expect(md.locator("body")).toContainText("<img src=x");
    expect(await md.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  }
  expect(errors.filter((e) => !/Failed to load resource|404/.test(e))).toEqual([]);
});

test("the MD can't open EA screens or downloads by typing the address", async ({ page }) => {
  await signIn(page, PASS.boss);
  for (const p of ["/ea", "/ea/access", "/ea/backup", "/ea/status", "/ea/followups", "/ea/summary"]) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/boss$/); // sent back to their own screen
  }
  for (const p of ["/api/export?table=tasks", "/api/health", "/api/cron/daily"]) {
    const res = await page.request.get(p);
    expect(res.status(), p).toBe(401);
  }
});

test("saving while offline queues the change, shows it at once, and saves it once back online", async ({ page, context }) => {
  await signIn(page, PASS.ea);
  await page.goto("/ea/followups");
  await page.getByText("New follow-up").click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add follow-up" }) });
  await form.locator('input[name="title"]').fill("Typed while offline");
  await context.setOffline(true);
  await form.getByRole("button", { name: "Add follow-up" }).click();
  const pending = page.locator('.pending-item[data-sync="waiting"]', { hasText: "Typed while offline" });
  await expect(pending).toBeVisible(); // shown at once, marked "waiting to send"
  await expect(page.getByTestId("offline-bar")).toContainText("Offline: last updated"); // the app-wide bar
  await expect(page.getByTestId("outbox-pill")).toContainText("1 change waiting to send");
  expect((await sql(`select count(*)::int as n from tasks where title = 'Typed while offline'`))[0]).toEqual({ n: 0 });
  await context.setOffline(false);
  await expect.poll(async () => (await sql(`select count(*)::int as n from tasks where title = 'Typed while offline'`))[0], { timeout: 20_000 }).toEqual({ n: 1 });
  await expect(page.locator('.item[data-oid]:not(.pending-item)', { hasText: "Typed while offline" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("outbox-pill")).toHaveCount(0);
});

for (const scheme of ["light", "dark"] as const) {
  test(`no sideways scrolling with big text (${scheme} mode)`, async ({ page, browser }, info) => {
    const today = todayLocal();
    const b = await makeBrief(today, true, "A long note for the MD ".repeat(10));
    await makeItem(b, { title: "Averyveryverylongwordwithoutanyspacesatallthatcouldbreakthelayout".repeat(2), detail: "Detail ".repeat(60) });
    await makeItem(b, { title: "Board meeting", kind: "meeting", start_time: "14:30", location: "Head office, Main Street, Lagos" });
    await makeTask({ title: "Follow-up with a long title ".repeat(4), owner: "Accounts department", status: "open", due_date: today });
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, PASS.ea);
    const md = await otherPhone(browser, { ...info.project.use, colorScheme: scheme }, PASS.boss);
    const pages: [typeof page, string][] = [
      [page, "/ea"],
      [page, "/ea/followups"],
      [page, "/ea/decisions"],
      [page, "/ea/inbox"],
      [page, "/ea/more"],
      [page, "/ea/access"],
      [page, "/ea/status"],
      [md, "/boss"],
      [md, "/boss/past"],
      [md, "/boss/help"],
    ];
    for (const [p, url] of pages) {
      await p.goto(url);
      await p.addStyleTag({ content: "html { font-size: 140% !important; }" }); // phone set to larger text
      const { sw, w } = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
      expect(sw, `${url} is wider than the screen`).toBeLessThanOrEqual(w + 1);
      if (scheme === "dark") {
        // Text must not be dark-on-dark.
        const contrastOk = await p.evaluate(() => {
          const lum = (c: string) => {
            const m = c.match(/\d+(\.\d+)?/g)!.map(Number);
            const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
            return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]);
          };
          const body = getComputedStyle(document.body);
          const a = lum(body.color);
          const bg = lum(body.backgroundColor === "rgba(0, 0, 0, 0)" ? "rgb(255,255,255)" : body.backgroundColor);
          return (Math.max(a, bg) + 0.05) / (Math.min(a, bg) + 0.05) >= 4.5;
        });
        expect(contrastOk, `${url} body text contrast`).toBe(true);
      }
    }
    // Main buttons on the MD screen are big enough to tap.
    await md.goto("/boss");
    for (const b of await md.locator("button.btn, a.btn").all()) {
      const box = await b.boundingBox();
      if (box) expect(box.height, await b.innerText()).toBeGreaterThanOrEqual(40);
    }
  });
}

test("with a year of data, main screens load in under 2 seconds on a slow phone connection", async ({ page, browser }, info) => {
  test.setTimeout(180_000);
  await sql(fs.readFileSync(path.join(process.cwd(), "tests/support/seed-year.sql"), "utf8"));
  const today = todayLocal();
  const b = await makeBrief(today, true);
  for (let i = 0; i < 8; i++) await makeItem(b, { title: `Today ${i}`, kind: i % 2 ? "meeting" : "decision", start_time: i % 2 ? "10:00" : null });
  await signIn(page, PASS.ea);
  const md = await otherPhone(browser, info.project.use, PASS.boss);
  const results: Record<string, number> = {};
  for (const [p, url] of [
    [page, "/ea"],
    [page, "/ea/followups"],
    [page, "/ea/decisions"],
    [page, "/ea/inbox"],
    [page, `/ea/history?date=${addDays(today, -5)}`],
    [page, "/ea/week"],
    [md, "/boss"],
    [md, "/boss/past"],
    [md, `/boss/past/${addDays(today, -40)}`],
  ] as [typeof page, string][]) {
    const cdp = await p.context().newCDPSession(p);
    // "Fast 3G": 150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up.
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
    await p.goto(url, { waitUntil: "domcontentloaded" }); // warm (the first visit compiles nothing in production, but warms the database)
    const t0 = Date.now();
    await p.goto(url, { waitUntil: "domcontentloaded" });
    results[url.replace(/\d{4}-\d{2}-\d{2}/, "<date>")] = Date.now() - t0;
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  fs.mkdirSync("test-results", { recursive: true });
  fs.writeFileSync(`test-results/page-times-${info.project.name}.json`, JSON.stringify(results, null, 2));
  for (const [url, ms] of Object.entries(results)) expect(ms, `${url} took ${ms} ms`).toBeLessThan(2000);
});

test("no secret reaches the browser: build files and pages are clean", async ({ page }) => {
  const secrets = JSON.parse(fs.readFileSync(".testdb/e2e-secrets.json", "utf8")) as Record<string, string>;
  const values = Object.entries(secrets);
  // Everything the browser can download from the build.
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(".next-e2e/static");
  walk("public");
  expect(files.length).toBeGreaterThan(5);
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    for (const [k, v] of values) expect(text.includes(v), `${k} found in ${f}`).toBe(false);
    expect(text, f).not.toMatch(/service_role|SUPABASE_SERVICE_ROLE_KEY|VAPID_PRIVATE_KEY|CRON_SECRET|INBOX_API_KEY/);
  }
  // Signed out, not even the live-updates channel name is on the sign-in page.
  await page.goto("/login");
  for (const [k, v] of values) expect((await page.content()).includes(v), `${k} found on /login`).toBe(false);
  // And the pages themselves, as each person sees them (signed in, they get the channel name to listen on).
  const pageSecrets = values.filter(([k]) => k !== "REALTIME_CHANNEL_SECRET");
  for (const [pass, urls] of [
    [PASS.ea, ["/ea", "/ea/more", "/ea/access", "/ea/backup", "/ea/status"]],
    [PASS.boss, ["/boss", "/boss/past", "/boss/help"]],
  ] as [string, string[]][]) {
    await page.context().clearCookies();
    await signIn(page, pass);
    for (const u of urls) {
      await page.goto(u);
      const html = await page.content();
      for (const [k, v] of pageSecrets) expect(html.includes(v), `${k} found on ${u}`).toBe(false);
    }
  }
});

for (const tz of ["Europe/London", "America/New_York", "Asia/Dubai"]) {
  test(`the MD travelling (${tz}) still sees Lagos times and days`, async ({ browser }, info) => {
    const today = todayLocal();
    const b = await makeBrief(today, true);
    await makeItem(b, { title: "Board", kind: "meeting", start_time: "14:30" });
    const y = addDays(today, -1);
    await makeBrief(y, true);
    const md = await otherPhone(browser, { ...info.project.use, timezoneId: tz }, PASS.boss);
    await expect(md.getByText("2:30 pm", { exact: true })).toBeVisible(); // Lagos time, as the EA wrote it
    await md.goto("/boss/past");
    await expect(md.locator(".day-card").first()).toContainText("Yesterday");
    // The calendar link is in UTC, so their phone's calendar shows the right local time wherever they are.
    const href = (await (await md.goto("/boss"), md.getByRole("link", { name: /Add to my calendar/ })).getAttribute("href"))!.replace(/^webcal:/, "http:");
    const ics = await (await md.request.get(href)).text();
    expect(ics).toContain(`DTSTART:${today.replace(/-/g, "")}T133000Z`);
  });
}

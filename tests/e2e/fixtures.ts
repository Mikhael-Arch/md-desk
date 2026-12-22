import { test as base, expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import pg from "pg";
import { clockScript, clockShiftMs } from "../support/clock.mjs";

// The browser tests' own throw-away database (see tests/e2e/server.mjs). Never the real Supabase.
export const pool = new pg.Pool({ host: "127.0.0.1", port: 54393, user: "postgres", password: "test-only-password", database: "mddesk_test", max: 4 });

export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(text, params)).rows as T[];
}

export async function resetDb() {
  const r = await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public'`);
  const truncate = `truncate ${r.map((x) => `public."${x.tablename}"`).join(", ")} cascade`;
  // The app may still be finishing a request from the previous test (a phone syncing in the background), and
  // emptying every table at once can then deadlock with it. Postgres cancels one side: just try again.
  for (let attempt = 1; ; attempt++) {
    try {
      await sql(truncate);
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "40P01" || attempt >= 5) throw e;
      await new Promise((res) => setTimeout(res, 200 * attempt));
    }
  }
  await fault("ok");
}

export async function fault(mode: "ok" | "down" | "paused", delayMs = 0) {
  await fetch("http://127.0.0.1:54394/__test/fault", { method: "POST", body: JSON.stringify({ mode, delayMs }) });
}

/** The time on the browser tests' clock (tests/support/clock.mjs): use this, never the real new Date(). */
export const now = () => new Date(Date.now() + clockShiftMs());
/** A new, separate phone on that clock: use this, never browser.newContext(). */
export async function newPhone(browser: Browser, opts: BrowserContextOptions = {}) {
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(clockScript(clockShiftMs()));
  return ctx;
}

export const todayLocal = (d = now()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(d);
export const addDays = (iso: string, n: number) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export const PASS = { ea: "master-ea-pass", boss: "starting-md-pass" };

export async function signIn(page: Page, passcode: string) {
  await page.goto("/login");
  await page.getByLabel("Passcode").fill(passcode);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

/** A second, separate phone (its own cookies), signed in with this passcode. */
export async function otherPhone(browser: Browser, opts: BrowserContextOptions, passcode: string) {
  const ctx = await newPhone(browser, opts);
  const page = await ctx.newPage();
  await signIn(page, passcode);
  return page;
}

export async function makeBrief(date: string, sent = true, note: string | null = null) {
  return (
    await sql<{ id: string }>(`insert into briefs (brief_date, sent_at, note) values ($1, $2, $3) returning id`, [
      date,
      sent ? `${date}T08:30:00Z` : null,
      note,
    ])
  )[0].id;
}
export async function makeItem(briefId: string, f: Record<string, unknown>) {
  const cols = { brief_id: briefId, kind: "decision", ...f };
  const keys = Object.keys(cols);
  return (
    await sql<{ id: string }>(
      `insert into brief_items (${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
      Object.values(cols)
    )
  )[0].id;
}
export async function makeTask(f: Record<string, unknown>) {
  const keys = Object.keys(f);
  return (
    await sql<{ id: string }>(
      `insert into tasks (${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
      Object.values(f)
    )
  )[0].id;
}

/** Every test collects browser errors; a clean run has none. */
export const test = base.extend<{ errors: string[] }>({
  context: async ({ context }, use) => {
    await context.addInitScript(clockScript(clockShiftMs()));
    await use(context);
  },
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    await use(errors);
  },
});
export { expect };

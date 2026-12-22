// First-time setup in a real browser, against a SECOND test server: same production build, its own brand-new
// throw-away database, no settings-file passcodes and a SETUP_TOKEN, like a new copy of the app on its first day.
// (The main test server has EA_PASSCODE set, so it behaves like an existing site: /setup is a 404 there.)
import { spawn, type ChildProcess } from "node:child_process";
import { test, expect, newPhone, signIn, PASS, resetDb } from "./fixtures";

const BASE = "http://127.0.0.1:3101";
const KEY = "e2e-setup-key-0123456789abcdefghijklmnopq"; // gitleaks:allow (fake test value; same as setup-server.mjs)
const PASSCODE = "lantern harbour mango";

let server: ChildProcess | null = null;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  // A brand-new database each time (each phone size gets its own fresh site).
  // Not Playwright's own module loader (NODE_OPTIONS): the helper is plain Node.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "NODE_OPTIONS" && !k.startsWith("PW_"))) as NodeJS.ProcessEnv;
  server = spawn("node", ["tests/e2e/setup-server.mjs"], { env, stdio: process.env.SETUP_E2E_LOG ? "inherit" : "ignore" });
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${BASE}/setup`)).status === 200) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The setup test server didn't start");
});

test.afterAll(async () => {
  if (!server) return;
  const exited = new Promise((r) => server!.once("exit", r));
  server.kill("SIGTERM");
  await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
  // Wait until the port is free for the next run.
  for (let i = 0; i < 40; i++) {
    try {
      await fetch(`${BASE}/setup`);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
});

test("a new site: every page goes to /setup, APIs refuse, and the owner sets it up with the key", async ({ page, errors }) => {
  // Before setup: pages go to /setup, and APIs give nothing.
  for (const p of ["/", "/login", "/ea", "/boss", "/ea/access", "/login/forgot"]) {
    await page.goto(`${BASE}${p}`);
    await expect(page, p).toHaveURL(`${BASE}/setup`);
  }
  for (const api of ["/api/state", "/api/export?table=tasks", "/api/live-config"]) {
    const res = await page.request.get(`${BASE}${api}`);
    expect(res.status(), api).toBe(503);
    expect(await res.json()).toEqual({ error: "not_set_up" });
  }

  // Step 1: only the key is asked for. A wrong key is refused.
  await expect(page.getByLabel("Setup key")).toBeVisible();
  await expect(page.getByLabel("Your passcode")).toHaveCount(0);
  await page.getByLabel("Setup key").fill("not-the-key");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("setup-error")).toContainText("That setup key isn't right.");
  await page.getByLabel("Setup key").fill(KEY);
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 2: organisation and how to address the MD.
  await expect(page.getByRole("heading", { name: "Your organisation" })).toBeVisible();
  await page.getByLabel("Organisation name (optional)").fill("Northwind Foods");
  await page.getByRole("radio", { name: "Ma" }).click();
  await expect(page.getByText("“Good morning, Ma”")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();

  // Step 3: the lead EA's account. Obvious passcodes are refused.
  await page.getByLabel("Your name").fill("A. Bello");
  await page.getByLabel("Your passcode", { exact: true }).fill("1234567890");
  await page.getByLabel("Your passcode again").fill("1234567890");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByTestId("setup-error")).toContainText("too easy");
  await page.getByLabel("Your passcode", { exact: true }).fill(PASSCODE);
  await expect(page.locator("#pass-strength")).toContainText("Strong");
  await page.getByLabel("Your passcode again").fill(PASSCODE);
  await page.getByRole("button", { name: "Next" }).click();

  // Step 4: the recovery code, once. Finish needs the tick.
  const code = (await page.getByTestId("recovery-code").textContent())!.trim();
  expect(code).toMatch(/^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
  const finish = page.getByRole("button", { name: "Finish setup" });
  await expect(finish).toBeDisabled();
  await page.getByLabel("I've saved it somewhere safe").check();
  await finish.click();

  // Signed in on Today, with the welcome checklist.
  await page.waitForURL(`${BASE}/ea`);
  const welcome = page.getByTestId("welcome-checklist");
  await expect(welcome).toContainText("Set the MD's passcode");
  await expect(welcome).toContainText("Add your co-EA (optional)");
  await expect(welcome).toContainText("Remove SETUP_TOKEN");

  // /setup is now a plain 404, like any unknown address.
  const after = await page.request.get(`${BASE}/setup`);
  expect(after.status()).toBe(404);
  const unknown = await page.request.get(`${BASE}/no-such-page`);
  expect(unknown.status()).toBe(404);
  await page.goto(`${BASE}/setup`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByText(/setup key/i)).toHaveCount(0);

  // Forgot passcode: on a second phone, the recovery code sets a new passcode and shows a new code.
  const other = await newPhone(page.context().browser()!, test.info().project.use);
  const phone = await other.newPage();
  await phone.goto(`${BASE}/login`);
  await phone.getByRole("link", { name: "Forgot passcode?" }).click();
  await phone.getByLabel("Recovery code").fill("AAAAA-BBBBB-CCCCC-DDDDD");
  await phone.getByLabel("New passcode", { exact: true }).fill("garden piano copper");
  await phone.getByLabel("New passcode again").fill("garden piano copper");
  await phone.getByRole("button", { name: "Set new passcode" }).click();
  await expect(phone.getByTestId("forgot-error")).toContainText("Check your recovery code");
  await phone.getByLabel("Recovery code").fill(code.toLowerCase());
  await phone.getByLabel("New passcode", { exact: true }).fill("garden piano copper");
  await phone.getByLabel("New passcode again").fill("garden piano copper");
  await phone.getByRole("button", { name: "Set new passcode" }).click();
  const fresh = (await phone.getByTestId("recovery-code").textContent())!.trim();
  expect(fresh).not.toBe(code);
  await phone.getByLabel("I've saved it somewhere safe").check();
  await phone.getByRole("button", { name: "Go to Today" }).click();
  await phone.waitForURL(`${BASE}/ea`);
  await other.close();

  // The first phone was signed out by the reset.
  await page.goto(`${BASE}/ea`);
  await expect(page).toHaveURL(/\/login/);
  expect(errors).toEqual([]);
});

test("an existing site (the main test server, with EA_PASSCODE): /setup is a 404 and sign-in works as before", async ({ page, request }) => {
  await resetDb();
  // A SETUP_TOKEN is still set on this server: it changes nothing.
  const res = await request.get("/setup");
  expect(res.status()).toBe(404);
  expect(await res.text()).not.toMatch(/setup key|SETUP_TOKEN/i);
  await signIn(page, PASS.ea);
  await expect(page).toHaveURL(/\/ea$/);
  await expect(page.getByTestId("welcome-checklist")).toHaveCount(0);
});

test("an existing site: Manage access › Create a recovery code shows it once", async ({ page, errors }) => {
  await resetDb();
  await signIn(page, PASS.ea);
  await page.goto("/ea/access#recovery");
  await expect(page.getByText("You don't have a recovery code yet.")).toBeVisible();
  await page.getByLabel("Your current passcode").fill("not-my-passcode");
  await page.getByRole("button", { name: "Create a recovery code" }).click();
  await expect(page.getByText("Your current passcode isn't right.").last()).toBeVisible();
  await page.getByLabel("Your current passcode").fill(PASS.ea);
  await page.getByRole("button", { name: "Create a recovery code" }).click();
  const code = (await page.getByTestId("recovery-code").textContent())!.trim();
  expect(code).toMatch(/^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
  await expect(page.getByRole("button", { name: "Done" })).toBeDisabled();
  await page.getByLabel("I've saved it somewhere safe").check();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("recovery-code")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Make a new recovery code" })).toBeVisible();
  expect(await page.content()).not.toContain(code);
  expect(errors).toEqual([]);
});

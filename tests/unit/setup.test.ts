/// <reference types="vite/client" />
// First-time setup (/setup with the SETUP_TOKEN), claiming only once, "Forgot passcode?" with the recovery code,
// and an existing site (made before setup existed) that must keep working exactly as before.
import { readFileSync } from "fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentDevice, expectRedirect, fd, makeBrief, makeItem, makeTask, one, pushes, resetDb, setHeaders, sql, useDevice } from "../support/helpers";
import { login, recoverWithCode, type RecoverResult } from "@/app/login/actions";
import { checkSetupKey, finishSetup, type SetupResult } from "@/app/setup/actions";
import * as eaActions from "@/app/ea/actions";
import * as accessActions from "@/app/ea/access/actions";
import * as inboxActions from "@/app/ea/inbox/actions";
import * as calendarActions from "@/app/ea/calendar-actions";
import * as undoActions from "@/app/ea/undo-actions";
import * as teamActions from "@/app/ea/team-actions";
import * as statusActions from "@/app/ea/status/actions";
import * as pingActions from "@/app/ea/ping-actions";
import * as bossActions from "@/app/boss/actions";
import { GET as exportCsv } from "@/app/api/export/route";
import { getSession, requireRole } from "@/lib/auth";
import { forgetSetupState, isSetUp, setupState } from "@/lib/setup";
import { forgetBrand, getBrand } from "@/lib/brand-server";
import { hashPasscode, normalizeRecoveryCode, verifyRecoveryCode } from "@/lib/passcode";
import { leadPasscodeProblem, passcodeStrength } from "@/lib/passcode-rules";
import { runChecks } from "@/lib/health";

type Fn = (...args: unknown[]) => Promise<unknown>;
const KEY = "setup-key-for-tests-0123456789abcdefghijklmnop"; // gitleaks:allow (fake test value)
const PASS = "lantern harbour mango";
const ENV = { EA_PASSCODE: process.env.EA_PASSCODE, BOSS_PASSCODE: process.env.BOSS_PASSCODE };

/** A brand-new copy of the app: no settings-file passcodes, and the setup key given (or not). */
function freshSite(token: string | null = KEY) {
  delete process.env.EA_PASSCODE;
  delete process.env.BOSS_PASSCODE;
  if (token === null) delete process.env.SETUP_TOKEN;
  else process.env.SETUP_TOKEN = token;
  forgetSetupState();
  forgetBrand();
}

function restoreEnv() {
  process.env.EA_PASSCODE = ENV.EA_PASSCODE;
  process.env.BOSS_PASSCODE = ENV.BOSS_PASSCODE;
  delete process.env.SETUP_TOKEN;
  delete process.env.EA_EMERGENCY_PASSCODE;
  forgetSetupState();
  forgetBrand();
}

beforeEach(async () => {
  await resetDb();
  restoreEnv();
});
afterEach(restoreEnv);

const fns = (mod: Record<string, unknown>) => Object.entries(mod).filter(([, v]) => typeof v === "function") as [string, Fn][];
const ACTION_MODULES = { eaActions, accessActions, inboxActions, calendarActions, undoActions, teamActions, statusActions, pingActions, bossActions };

async function snapshot() {
  const tables = await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' order by tablename`);
  const out: Record<string, number> = {};
  for (const { tablename } of tables) out[tablename] = (await one<{ n: number }>(`select count(*)::int as n from "${tablename}"`))!.n;
  return out;
}

/** Every value in every table, as text: for proving secrets are never stored in plain form. */
async function wholeDatabase(): Promise<string> {
  const tables = await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public'`);
  let out = "";
  for (const { tablename } of tables) {
    for (const r of await sql<{ j: string }>(`select row_to_json(t)::text as j from "${tablename}" t`)) out += r.j + "\n";
  }
  return out;
}

async function keyStep(key = KEY): Promise<SetupResult> {
  return checkSetupKey(null, fd({ key }));
}

function finishForm(recovery: string, over: Record<string, string> = {}) {
  return fd({
    key: KEY,
    org_name: "Northwind Foods",
    md_address: "Ma",
    md_name: "",
    lead_name: "A. Bello",
    passcode: PASS,
    confirm: PASS,
    recovery_code: recovery,
    saved: "on",
    ...over,
  });
}

/** Run the whole setup on this device. Returns the recovery code that was shown. */
async function setUpSite(): Promise<string> {
  const step1 = await keyStep();
  if (!step1.ok) throw new Error(step1.message);
  await expectRedirect(finishSetup(null, finishForm(step1.recoveryCode)), "/ea");
  return step1.recoveryCode;
}

async function signIn(passcode: string, ip = "10.0.0.1") {
  useDevice(undefined);
  setHeaders({ "x-forwarded-for": ip });
  const to = await expectRedirect(login(fd({ passcode })));
  return { to, token: currentDevice()! };
}

describe("a fresh site, before setup", () => {
  it("has no owner: every page goes to /setup and sign-in is refused", async () => {
    freshSite();
    expect(await isSetUp()).toBe(false);
    expect(await setupState()).toBe("open");
    useDevice(undefined);
    await expectRedirect(requireRole("ea"), "/setup");
    await expectRedirect(requireRole("boss"), "/setup");
    await expectRedirect(requireRole("ea", "co_ea"), "/setup");
    await expectRedirect(login(fd({ passcode: "anything-at-all" })), "/setup");
    await expectRedirect(recoverWithCode(null, fd({ code: "x", next: PASS, confirm: PASS })), "/setup");
  });

  it("every API route refuses with no data, even with the right secrets", async () => {
    freshSite();
    const routes = import.meta.glob<Record<string, unknown>>("/app/api/**/route.ts");
    expect(Object.keys(routes).length).toBeGreaterThan(12);
    const headers = {
      authorization: `Bearer ${process.env.CRON_SECRET}`,
      "x-api-key": process.env.INBOX_API_KEY!,
      "content-type": "application/json",
      "x-forwarded-for": "10.0.0.9",
    };
    let n = 0;
    for (const [path, load] of Object.entries(routes)) {
      const mod = await load();
      expect(readFileSync(path.slice(1), "utf8"), path).toContain("notSetUpResponse()");
      for (const method of ["GET", "POST"] as const) {
        const handler = mod[method] as ((req: Request, ctx: unknown) => Promise<Response>) | undefined;
        if (!handler) continue;
        n++;
        const req = new Request(`http://x${path.replace("/app", "").replace("/route.ts", "")}?table=briefs`, {
          method,
          headers,
          body: method === "POST" ? JSON.stringify({ transcript: "x", mutations: [] }) : undefined,
        });
        const res = await handler(req, { params: Promise.resolve({ file: "abc.ics" }) });
        expect(res.status, path).toBe(503);
        expect(await res.json(), path).toEqual({ error: "not_set_up" });
      }
    }
    expect(n).toBeGreaterThan(12);
  });

  it("every server action refuses (goes to /setup) and changes nothing", async () => {
    freshSite();
    const b = await makeBrief("2026-12-22", { sent: true });
    const item = await makeItem(b, { title: "Decide X" });
    const task = await makeTask({ title: "T1" });
    const before = await snapshot();
    useDevice(undefined);
    const nasty = fd({ id: item, title: "HACKED", passcode: "hacked-pass-1234", name: "Hacker", member_id: task, status: "done", response: "approve", body: "x", current: "x" });
    let n = 0;
    for (const [modName, mod] of Object.entries(ACTION_MODULES)) {
      for (const [name, f] of fns(mod as Record<string, unknown>)) {
        n++;
        await expectRedirect(() => f(nasty, nasty), "/setup").catch((e) => {
          throw new Error(`${modName}.${name}: ${e}`);
        });
      }
    }
    expect(n).toBeGreaterThan(30);
    expect(await snapshot()).toEqual(before);
  });

  it("a missing, placeholder or short SETUP_TOKEN blocks setup with a plain message", async () => {
    for (const bad of [null, "", "replace-with-a-long-random-string-0123456789", "x".repeat(31)]) {
      freshSite(bad);
      expect(await setupState(), String(bad)).toBe("no_token");
      const r = await keyStep(bad || "anything");
      expect(r.ok).toBe(false);
      expect(!r.ok && r.message).toContain("Add a SETUP_TOKEN in your hosting settings");
      const f = await finishSetup(null, finishForm("AAAAA-BBBBB-CCCCC-DDDDD", { key: bad || "anything" }));
      expect(f.ok).toBe(false);
    }
    expect(await one(`select count(*)::int as n from site_setup`)).toEqual({ n: 0 });
    expect(await one(`select count(*)::int as n from app_passcodes`)).toEqual({ n: 0 });
  });

  it("the wrong key fails and shows nothing else; the right key gives a recovery code", async () => {
    freshSite();
    for (const wrong of ["", "nope", KEY.slice(0, -1), KEY + "x", KEY.toUpperCase()]) {
      const r = await keyStep(wrong);
      expect(r).toEqual({ ok: false, message: "That setup key isn't right.", step: 1 });
      setHeaders({ "x-forwarded-for": `10.2.0.${wrong.length}` }); // stay under the per-address limit
    }
    const ok = await keyStep(`  ${KEY}  `);
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.recoveryCode).toMatch(/^[2-9A-HJKMNP-Z]{5}(-[2-9A-HJKMNP-Z]{5}){3}$/);
    // The final step checks the key again: a wrong one there fails too, and nothing is created.
    const f = await finishSetup(null, finishForm(ok.ok ? ok.recoveryCode : "", { key: "wrong-key" }));
    expect(f).toEqual({ ok: false, message: "That setup key isn't right.", step: 1 });
    expect(await one(`select count(*)::int as n from site_setup`)).toEqual({ n: 0 });
    const failed = await sql<{ detail: string }>(`select detail from auth_events where kind = 'setup_failed'`);
    expect(failed.length).toBe(6);
    expect(JSON.stringify(failed)).not.toContain("nope");
  });

  it("the right key completes setup in one go, signs the lead EA in, and goes to Today", async () => {
    freshSite();
    setHeaders({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1", "x-forwarded-for": "10.3.3.3" });
    const recovery = await setUpSite();
    const me = await getSession();
    expect(me?.role).toBe("ea");
    expect(me?.via_master).toBe(false);
    expect(await isSetUp()).toBe(true);
    expect(await one(`select how, recovery_hash is not null as has_code from site_setup`)).toEqual({ how: "setup", has_code: true });
    const settings = Object.fromEntries((await sql<{ key: string; value: string }>(`select key, value from app_settings`)).map((r) => [r.key, r.value]));
    expect(settings).toMatchObject({ lead_name: "A. Bello", org_name: "Northwind Foods", md_address: "Ma", welcome: "show" });
    forgetBrand();
    expect(await getBrand()).toMatchObject({ orgName: "Northwind Foods", mdAddress: "Ma", calendarTitle: "Northwind Foods · MD Desk" });
    // The setup event: time and device only.
    const ev = await one<{ role: string; device_label: string; detail: string }>(`select role, device_label, detail from auth_events where kind = 'setup'`);
    expect(ev).toMatchObject({ role: "ea", device_label: "iPhone · Safari" });
    expect(ev!.detail).not.toMatch(/lantern|harbour/i);
    // The new passcode signs in on another phone (any spacing/case), and the recovery code was saved as a hash.
    expect((await signIn("Lantern-Harbour-MANGO", "10.3.3.4")).to).toBe("/ea");
    const stored = (await one<{ recovery_hash: string }>(`select recovery_hash from site_setup`))!.recovery_hash;
    expect(stored).toMatch(/^scrypt-p1\$/);
    expect(await verifyRecoveryCode(recovery.toLowerCase().replace(/-/g, " "), stored)).toBe(true);
  });

  it("'by name' addresses the MD by that name; Sir is the default", async () => {
    freshSite();
    const r = await keyStep();
    await expectRedirect(finishSetup(null, finishForm(r.ok ? r.recoveryCode : "", { md_address: "name", md_name: "Dr Bello", org_name: "" })), "/ea");
    forgetBrand();
    expect(await getBrand()).toMatchObject({ orgName: null, mdAddress: "Dr Bello", calendarTitle: "MD Desk" });
    expect(await one(`select value from app_settings where key = 'org_name'`)).toEqual({ value: null });
  });

  it("the setup screen blocks weak passcodes and missing details (and saves nothing)", async () => {
    freshSite();
    const r = await keyStep();
    const code = r.ok ? r.recoveryCode : "";
    const cases: [Record<string, string>, RegExp, number][] = [
      [{ passcode: "short-1", confirm: "short-1" }, /at least 10/, 3],
      [{ passcode: PASS, confirm: "lantern harbour mangoes" }, /don't match/, 3],
      [{ passcode: "1234567890", confirm: "1234567890" }, /too easy/, 3],
      [{ passcode: "password12345", confirm: "password12345" }, /too easy/, 3],
      [{ passcode: "Northwind Foods 2026", confirm: "Northwind Foods 2026" }, /name/, 3],
      [{ passcode: "a.bello-is-me", confirm: "a.bello-is-me" }, /name/, 3],
      [{ lead_name: "" }, /your name/, 3],
      [{ md_address: "name", md_name: "" }, /address the MD/, 2],
      [{ saved: "" }, /saved it/, 4],
      [{ recovery_code: "not-a-code" }, /start again/, 1],
    ];
    for (const [i, [over, msg, step]] of cases.entries()) {
      setHeaders({ "x-forwarded-for": `10.4.0.${i}` }); // stay under the per-address limit
      const res = await finishSetup(null, finishForm(code, over));
      expect(res.ok, JSON.stringify(over)).toBe(false);
      expect(!res.ok && res.message, JSON.stringify(over)).toMatch(msg);
      expect(!res.ok && res.step, JSON.stringify(over)).toBe(step);
    }
    expect(await one(`select count(*)::int as n from site_setup`)).toEqual({ n: 0 });
  });

  it("rate limits: 5 tries per address in 15 minutes, then even the right key is refused; plus a site-wide cap", async () => {
    freshSite();
    setHeaders({ "x-forwarded-for": "10.6.6.6" });
    for (let i = 0; i < 5; i++) expect((await keyStep("wrong")).ok).toBe(false);
    expect(await keyStep()).toEqual({ ok: false, message: "Too many tries. Please wait 15 minutes and try again.", step: 1 });
    setHeaders({ "x-forwarded-for": "10.6.6.7" });
    expect((await keyStep()).ok).toBe(true);
    // From many addresses: after 30 tries in all, everyone waits.
    for (let i = 0; i < 24; i++) {
      setHeaders({ "x-forwarded-for": `10.7.${i}.1` });
      await keyStep("wrong");
    }
    setHeaders({ "x-forwarded-for": "10.8.8.8" });
    expect(await keyStep()).toMatchObject({ ok: false, message: expect.stringContaining("Too many tries") });
  });
});

describe("after setup", () => {
  it("/setup is a 404 whatever key is given, and a second setup changes nothing", async () => {
    freshSite();
    const first = await keyStep();
    await setUpSite();
    expect(await setupState()).toBe("closed");
    const before = await wholeDatabase();
    for (const key of [KEY, "", "wrong"]) {
      await expectRedirect(checkSetupKey(null, fd({ key })), "/setup");
      await expectRedirect(finishSetup(null, finishForm(first.ok ? first.recoveryCode : "", { key, passcode: "another-pass-phrase", confirm: "another-pass-phrase" })), "/setup");
    }
    expect(await wholeDatabase()).toBe(before);
    // Even with the in-memory state forgotten (a new server), it is still closed.
    forgetSetupState();
    expect(await setupState()).toBe("closed");
    // ...and even if the SETUP_TOKEN leaked: it is useless now.
    expect(await one(`select count(*)::int as n from app_passcodes where role = 'ea'`)).toEqual({ n: 1 });
  });

  it("two people finishing setup at the same moment: only one gets the site", async () => {
    freshSite();
    const a = await keyStep();
    setHeaders({ "x-forwarded-for": "10.9.0.2" });
    const b = await keyStep();
    const tries = [
      finishSetup(null, finishForm(a.ok ? a.recoveryCode : "", { lead_name: "First Person" })),
      finishSetup(null, finishForm(b.ok ? b.recoveryCode : "", { lead_name: "Second Person", passcode: "orange-desk-river", confirm: "orange-desk-river" })),
    ].map((p) => p.then(() => "returned", (e: Error) => e.message));
    const results = (await Promise.all(tries)).sort();
    expect(results).toEqual(["NEXT_REDIRECT /ea", "NEXT_REDIRECT /setup"]);
    expect(await one(`select count(*)::int as n from site_setup`)).toEqual({ n: 1 });
    expect(await one(`select count(*)::int as n from app_passcodes`)).toEqual({ n: 1 });
    expect(await one(`select count(*)::int as n from sessions`)).toEqual({ n: 1 });
    expect(await one(`select count(*)::int as n from auth_events where kind = 'setup'`)).toEqual({ n: 1 });
  });

  it("the claim function itself refuses a second claim (the database decides, not only the app)", async () => {
    freshSite();
    await setUpSite();
    const again = await one<{ r: string | null }>(
      `select md_claim_site('h', 'r', 'X', 'Y', 'Sir', 'tok-hash-x', 'dev', 'ua', '1.2.3.4') as r`
    );
    expect(again).toEqual({ r: null });
    await expect(sql(`insert into site_setup (id, how) values (true, 'setup')`)).rejects.toThrow(/duplicate key/);
    await expect(sql(`insert into site_setup (id, how) values (false, 'setup')`)).rejects.toThrow(/check/);
  });

  it("System status: SETUP_TOKEN still set is a note (not a failure); the welcome list hides", async () => {
    freshSite();
    await setUpSite();
    const checks = await runChecks();
    const note = checks.find((c) => c.name === "Sign-in settings")!;
    expect(note.ok).toBe(true);
    expect(note.detail).toContain("remove it from your hosting settings");
    expect(note.detail).not.toContain(KEY);
    expect(checks.find((c) => c.name === "Database setup")!.ok).toBe(true);
    await accessActions.dismissWelcome();
    expect(await one(`select value from app_settings where key = 'welcome'`)).toEqual({ value: null });
  });
});

describe("Forgot passcode? (the lead EA's recovery code)", () => {
  async function twoLeadDevicesWithPush() {
    freshSite();
    const recovery = await setUpSite();
    const deviceA = currentDevice()!;
    const deviceB = (await signIn(PASS, "10.1.1.2")).token;
    const sessions = await sql<{ id: string }>(`select id from sessions order by created_at`);
    for (const [i, s] of sessions.entries()) {
      await sql(`insert into push_subscriptions (role, endpoint, p256dh, auth, session_id) values ('ea', $1, 'k', 'a', $2)`, [`https://push.test/lead-${i}`, s.id]);
    }
    useDevice(undefined);
    setHeaders({ "x-forwarded-for": "10.1.1.9" });
    return { recovery, deviceA, deviceB };
  }

  const recover = (code: string, next = "new river lantern", confirm = next) => recoverWithCode(null, fd({ code, next, confirm }));

  it("a wrong code fails with the same message every time, and changes nothing", async () => {
    const { recovery } = await twoLeadDevicesWithPush();
    const before = await one(`select hash from app_passcodes where role = 'ea'`);
    const flipped = recovery.slice(0, -1) + (recovery.endsWith("Z") ? "Y" : "Z");
    const messages = new Set<string>();
    for (const code of ["", "AAAAA-BBBBB", flipped, "garbage!!"]) {
      const r = (await recover(code)) as RecoverResult;
      expect(r.ok).toBe(false);
      if (!r.ok) messages.add(r.message);
    }
    expect([...messages]).toEqual(["That didn't work. Check your recovery code and try again."]);
    expect(await one(`select hash from app_passcodes where role = 'ea'`)).toEqual(before);
    expect(await one(`select count(*)::int as n from sessions where revoked_at is not null`)).toEqual({ n: 0 });
    const events = await sql(`select kind, detail, created_at from auth_events order by created_at`);
    expect(events.filter((e) => e.kind === "recovery_failed").length, JSON.stringify(events)).toBe(4);
  });

  it("a weak new passcode is refused before the code is even checked", async () => {
    const { recovery } = await twoLeadDevicesWithPush();
    expect(await recover(recovery, "1234567890")).toMatchObject({ ok: false, message: expect.stringContaining("too easy") });
    expect(await recover(recovery, "short")).toMatchObject({ ok: false, message: expect.stringContaining("at least 10") });
    expect(await recover(recovery, "good river lantern", "good river lanterns")).toMatchObject({ ok: false, message: expect.stringContaining("match") });
    // The code still works afterwards.
    expect((await recover(recovery)).ok).toBe(true);
  });

  it("the right code sets a new passcode, rotates the code, signs out every other lead EA device and tells them", async () => {
    const { recovery, deviceA, deviceB } = await twoLeadDevicesWithPush();
    const r = await recover(recovery.toLowerCase());
    expect(r.ok).toBe(true);
    const fresh = r.ok ? r.code : "";
    expect(fresh).not.toBe(recovery);
    // This device is signed in; the two others are signed out.
    expect((await getSession())?.role).toBe("ea");
    const here = currentDevice();
    useDevice(deviceA);
    expect(await getSession()).toBeNull();
    useDevice(deviceB);
    expect(await getSession()).toBeNull();
    useDevice(here);
    // Both lead EA phones were told, then their (now signed-out) notification links removed.
    expect(pushes().map((p) => p.endpoint).sort()).toEqual(["https://push.test/lead-0", "https://push.test/lead-1"]);
    expect(pushes()[0].payload.title).toContain("passcode was reset");
    expect(await one(`select count(*)::int as n from push_subscriptions`)).toEqual({ n: 0 });
    // New passcode in, old passcode out; old code dead, new code works.
    expect((await signIn("new river lantern", "10.1.2.1")).to).toBe("/ea");
    await expectRedirect(login(fd({ passcode: PASS })), /\/login\?error=/);
    useDevice(undefined);
    setHeaders({ "x-forwarded-for": "10.1.2.2" });
    expect((await recover(recovery, "another-new-passphrase")).ok).toBe(false);
    expect((await recover(fresh, "another-new-passphrase")).ok).toBe(true);
    expect(await one(`select count(*)::int as n from auth_events where kind = 'recovered'`)).toEqual({ n: 2 });
  });

  it("the same code can't be used twice at once", async () => {
    const { recovery } = await twoLeadDevicesWithPush();
    const results = await Promise.all([recover(recovery, "first-new-passphrase"), recover(recovery, "second-new-passphrase")]);
    expect(results.filter((r) => r.ok).length).toBe(1);
  });

  it("is rate-limited: 5 tries per address in 15 minutes, then even the right code is refused", async () => {
    const { recovery } = await twoLeadDevicesWithPush();
    for (let i = 0; i < 5; i++) expect((await recover("AAAAA-BBBBB-CCCCC-DDDDD")).ok).toBe(false);
    expect(await recover(recovery)).toEqual({ ok: false, message: "Too many tries. Please wait 15 minutes and try again." });
    setHeaders({ "x-forwarded-for": "10.1.3.3" });
    expect((await recover(recovery)).ok).toBe(true);
  });

  it("the MD's and co-EA's passcodes don't count as recovery codes, and they have none", async () => {
    const { recovery } = await twoLeadDevicesWithPush();
    expect((await recover("starting-md-pass")).ok).toBe(false);
    expect(await one(`select count(*)::int as n from site_setup where recovery_hash is not null`)).toEqual({ n: 1 });
    expect((await recover(recovery)).ok).toBe(true);
  });
});

describe("an existing site (set up before the setup screen existed)", () => {
  /** The owner's data as it was: MD passcode, a co-EA, devices signed in, a brief. No site_setup row. */
  async function existingSite() {
    await sql(`insert into app_passcodes (role, hash) values ('boss', $1)`, [await hashPasscode("md-own-passcode-77")]);
    const m = await one<{ id: string }>(`insert into team_members (name, passcode_hash) values ('C. Okafor', $1) returning id`, [await hashPasscode("coea-own-pass-55")]);
    const b = await makeBrief("2026-12-21", { sent: true });
    await makeItem(b, { title: "Old decision" });
    return { coEaId: m!.id };
  }

  it("the upgrade marks it as set up; an empty database is left alone", async () => {
    const upgrade = readFileSync("supabase/migrations/0007_first_run_setup.sql", "utf8");
    await sql(upgrade);
    expect(await one(`select count(*)::int as n from site_setup`)).toEqual({ n: 0 });
    await existingSite();
    await sql(upgrade);
    await sql(upgrade); // safe to run again
    expect(await one(`select how from site_setup`)).toEqual({ how: "existing" });
  });

  it("with the settings-file EA_PASSCODE: never sees /setup, and every passcode and sign-in keeps working", async () => {
    await existingSite();
    // A device signed in before the upgrade.
    const md = await signIn("md-own-passcode-77", "10.5.0.1");
    expect(md.to).toBe("/boss");
    await sql(`delete from site_setup`); // as if the upgrade hasn't been run on this data yet
    forgetSetupState();
    expect(await setupState()).toBe("closed");
    useDevice(md.token);
    expect((await getSession())?.role).toBe("boss");
    expect((await signIn("master-ea-pass", "10.5.0.2")).to).toBe("/ea"); // EA_PASSCODE, as before
    expect(await one(`select how from site_setup`)).toEqual({ how: "existing" }); // and now marked for good
    expect((await signIn("coea-own-pass-55", "10.5.0.3")).to).toBe("/ea");
    await expectRedirect(checkSetupKey(null, fd({ key: KEY })), "/setup");
    // BOSS_PASSCODE no longer works once the MD has their own (as before).
    await expectRedirect(login(fd({ passcode: "starting-md-pass" })), /\/login\?error=/);
  });

  it("without any settings-file passcode, its data alone keeps it set up", async () => {
    await existingSite();
    freshSite();
    expect(await isSetUp()).toBe(true);
    expect(await one(`select how from site_setup`)).toEqual({ how: "existing" });
    forgetSetupState();
    await sql(`delete from site_setup`);
    await sql(`delete from team_members`);
    await sql(`insert into app_passcodes (role, hash) values ('ea', $1)`, [await hashPasscode("lead-own-pass-99")]);
    expect(await isSetUp()).toBe(true);
  });

  it("before the upgrade is run (no site_setup table) it is never sent to /setup", async () => {
    freshSite();
    await sql(`alter table site_setup rename to site_setup_hidden`);
    try {
      expect(await isSetUp()).toBe(true);
    } finally {
      await sql(`alter table site_setup_hidden rename to site_setup`);
    }
  });

  it("Manage access › Create a recovery code (current passcode needed, shown once, stored hashed), which then works", async () => {
    await existingSite();
    await signIn("master-ea-pass", "10.5.1.1");
    expect(await accessActions.createRecoveryCode(null, fd({ current: "wrong" }))).toMatchObject({ ok: false });
    const made = await accessActions.createRecoveryCode(null, fd({ current: "master-ea-pass" }));
    expect(made.ok).toBe(true);
    const code = made.code!;
    expect(normalizeRecoveryCode(code)).toHaveLength(20);
    expect(await wholeDatabase()).not.toContain(code.replace(/-/g, ""));
    useDevice(undefined);
    expect((await recoverWithCode(null, fd({ code, next: "fresh lead passphrase", confirm: "fresh lead passphrase" }))).ok).toBe(true);
    expect((await signIn("fresh lead passphrase", "10.5.1.2")).to).toBe("/ea");
    // The emergency passcode still works, and the MD and co-EA are untouched.
    expect((await signIn("master-ea-pass", "10.5.1.3")).to).toBe("/ea");
    expect((await signIn("md-own-passcode-77", "10.5.1.4")).to).toBe("/boss");
    expect((await signIn("coea-own-pass-55", "10.5.1.5")).to).toBe("/ea");
  });

  it("System status asks (once, as a note) to rename EA_PASSCODE; the new name works and is preferred", async () => {
    await existingSite();
    const note = (await runChecks()).find((c) => c.name === "Sign-in settings")!;
    expect(note.ok).toBe(true);
    expect(note.detail).toContain("rename EA_PASSCODE to EA_EMERGENCY_PASSCODE");
    process.env.EA_EMERGENCY_PASSCODE = "new-emergency-passphrase";
    expect((await signIn("new-emergency-passphrase", "10.5.2.1")).to).toBe("/ea");
    await expectRedirect(login(fd({ passcode: "master-ea-pass" })), /\/login\?error=/);
  });
});

describe("passcode rules (setup, forgot passcode, changing your own)", () => {
  it("blocks short, mismatched, common and obvious passcodes", () => {
    const bad = ["", "123456789", "1234567890", "0987654321", "aaaaaaaaaaaa", "abcabcabcabc", "qwertyuiop", "Password123!", "passcode-2026", "letmein-please", "1111111111", "abcdefghij"];
    for (const p of bad) expect(leadPasscodeProblem(p, p), p).not.toBeNull();
    expect(leadPasscodeProblem("lantern harbour mango", "lantern harbour")).toMatch(/match/);
    expect(leadPasscodeProblem("Northwind-Foods-1", "Northwind-Foods-1", ["Northwind Foods"])).toMatch(/name/);
    expect(leadPasscodeProblem("md desk rules", "md desk rules", ["MD Desk"])).not.toBeNull();
    for (const good of ["lantern harbour mango", "Orange Desk River", "7 blue goats dance"]) expect(leadPasscodeProblem(good, good, ["Northwind Foods", "A. Bello"]), good).toBeNull();
  });

  it("gives a strength hint", () => {
    expect(passcodeStrength("short").level).toBe(0);
    expect(passcodeStrength("abcdefghijk").level).toBeGreaterThanOrEqual(1);
    expect(passcodeStrength("lantern harbour mango").level).toBe(3);
  });

  it("changing the lead EA's own passcode in Manage access uses the same rules", async () => {
    await signIn("master-ea-pass", "10.6.1.1");
    const r = await accessActions.changeEaPasscode(null, fd({ current: "master-ea-pass", next: "1234567890", confirm: "1234567890" }));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("too easy") });
    const ok = await accessActions.changeEaPasscode(null, fd({ current: "master-ea-pass", next: "garden piano copper", confirm: "garden piano copper" }));
    expect(ok.ok).toBe(true);
  });
});

describe("secrets: only hashes are stored, nothing is logged, nothing is in the backup", () => {
  it("the passcode, recovery codes and setup key appear nowhere in the database, the logs or the CSV backup", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" "))));
    try {
      freshSite();
      const recovery = await setUpSite();
      useDevice(undefined);
      setHeaders({ "x-forwarded-for": "10.7.7.1" });
      await recoverWithCode(null, fd({ code: "AAAAA-BBBBB-CCCCC-DDDDD", next: "second river lantern", confirm: "second river lantern" }));
      const r = await recoverWithCode(null, fd({ code: recovery, next: "second river lantern", confirm: "second river lantern" }));
      expect(r.ok).toBe(true);
      const fresh = r.ok ? r.code : "";
      await accessActions.createRecoveryCode(null, fd({ current: "second river lantern" }));

      const secrets = [PASS, "lantern-harbour-mango", "second river lantern", "second-river-lantern", recovery, recovery.replace(/-/g, ""), fresh, fresh.replace(/-/g, ""), KEY];
      const everything = (await wholeDatabase()).toLowerCase();
      for (const s of secrets) expect(everything, s).not.toContain(s.toLowerCase());
      expect(everything).toContain("scrypt-p1$"); // what is stored instead

      const csv: string[] = [];
      for (const table of ["briefs", "brief_items", "tasks", "decisions", "day_summaries", "voice_notes", "auth_events", "team_members", "team_activity"]) {
        const res = await exportCsv(new Request(`http://x/api/export?table=${table}`));
        expect(res.status, table).toBe(200);
        csv.push(await res.text());
      }
      const backup = csv.join("\n").toLowerCase();
      expect(backup).toContain("setup"); // the setup event is in the activity log...
      for (const s of [...secrets, "scrypt"]) expect(backup, s).not.toContain(s.toLowerCase()); // ...but no secret or hash

      const logs = logged.join("\n").toLowerCase();
      for (const s of secrets) expect(logs, s).not.toContain(s.toLowerCase());
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

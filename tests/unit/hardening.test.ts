// Attack tests: every server action called directly by the wrong person,
// tampered cookies, secrets, bad input, double taps, Supabase down, push failures, cron twice, undo, restore.
import { beforeEach, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { inject } from "vitest";
import { currentDevice, expectRedirect, failPushTo, fault, fd, makeBrief, makeItem, makeTask, one, pushes, resetDb, setHeaders, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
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
import { GET as cron } from "@/app/api/cron/daily/route";
import { GET as health } from "@/app/api/health/route";
import { POST as voiceNote } from "@/app/api/voice-notes/route";
import { POST as clientError } from "@/app/api/errors/route";
import { POST as subscribe } from "@/app/api/push/subscribe/route";
import { getSession } from "@/lib/auth";
import { csvCell } from "@/lib/csv";
import { logError } from "@/lib/errors";
import { todayLocal } from "@/lib/dates";
import { restoreBackup, parseCsv } from "../../scripts/restore-lib.mjs";

type Fn = (...args: unknown[]) => Promise<unknown>;
// A made-up token shaped like a Supabase key ({"alg":"HS256"}.{"role":"service"}.signature), built from parts so
// secret scanners don't mistake it for a real one.
const FAKE_JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJyb2xlIjoic2VydmljZSJ9", "c2lnbmF0dXJlLXNpZ24"].join(".");
const fns = (mod: Record<string, unknown>) => Object.entries(mod).filter(([, v]) => typeof v === "function") as [string, Fn][];

const EA_MODULES = { eaActions, accessActions, inboxActions, calendarActions, undoActions, teamActions, statusActions, pingActions };
const LEAD_ONLY = {
  eaActions: ["saveNote", "carryOver", "sendBrief", "scheduleBrief", "cancelSchedule", "saveAutoTimes", "clearResponse", "prepareSummary", "saveSummary"],
  accessActions: "all",
  statusActions: "all",
  calendarActions: ["resetMdCalendar", "resetCoEaCalendar"],
} as Record<string, string[] | "all">;

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

/** Row counts of every table, to prove a refused call changed nothing. */
async function snapshot() {
  const tables = await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public' order by tablename`);
  const out: Record<string, number> = {};
  for (const { tablename } of tables) out[tablename] = (await one<{ n: number }>(`select count(*)::int as n from "${tablename}"`))!.n;
  delete out.auth_events; // sign-in attempts are logged on purpose
  return out;
}

async function seedSome() {
  const b = await makeBrief(todayLocal(), { sent: true });
  const item = await makeItem(b, { title: "Decide X" });
  const task = await makeTask({ title: "T1" });
  return { b, item, task };
}

/** A FormData that would do damage if the call were allowed. */
function nasty(ids: { item: string; task: string }) {
  return fd({ id: ids.item, title: "HACKED", passcode: "hacked-pass-1234", name: "Hacker", member_id: ids.task, status: "done", response: "approve", for_date: todayLocal(), body: "x", note: "x", decision: "x", transcript: "x" });
}

beforeEach(resetDb);

describe("Round B: every server action refuses the wrong person (called directly)", () => {
  it("no sign-in: every action redirects to sign-in and changes nothing", async () => {
    const ids = await seedSome();
    const before = await snapshot();
    useDevice(undefined);
    const all = [...Object.values(EA_MODULES), bossActions].flatMap((m) => fns(m as Record<string, unknown>));
    expect(all.length).toBeGreaterThan(30);
    for (const [name, f] of all) {
      await expectRedirect(() => f(nasty(ids), nasty(ids)), "/login").catch((e) => {
        throw new Error(`${name}: ${e}`);
      });
    }
    expect(await snapshot()).toEqual(before);
  });

  it("the MD can't call any EA action", async () => {
    const ids = await seedSome();
    await signIn("starting-md-pass");
    const before = await snapshot();
    for (const [name, f] of Object.values(EA_MODULES).flatMap((m) => fns(m as Record<string, unknown>))) {
      await expectRedirect(() => f(nasty(ids), nasty(ids)), "/login").catch((e) => {
        throw new Error(`${name}: ${e}`);
      });
    }
    expect(await snapshot()).toEqual(before);
  });

  it("the EAs can't answer for the MD", async () => {
    const ids = await seedSome();
    await signIn("master-ea-pass");
    for (const [, f] of fns(bossActions)) await expectRedirect(() => f(null, nasty(ids)), "/login");
    expect(await one(`select response from brief_items`)).toEqual({ response: null });
  });

  it("the co-EA can't call any lead-only action", async () => {
    const ids = await seedSome();
    await signIn("master-ea-pass");
    await accessActions.addCoEa(fd({ name: "Chris" }));
    const m = (await one<{ id: string }>(`select id from team_members`))!;
    await accessActions.setCoEaPasscode(null, fd({ member_id: m.id, passcode: "chris-pass-4821" }));
    await signIn("chris-pass-4821");
    const before = await snapshot();
    let n = 0;
    for (const [modName, list] of Object.entries(LEAD_ONLY)) {
      const mod = EA_MODULES[modName as keyof typeof EA_MODULES] as Record<string, unknown>;
      for (const [name, f] of fns(mod)) {
        if (list !== "all" && !list.includes(name)) continue;
        n++;
        await expectRedirect(() => f(nasty({ ...ids, task: m.id }), nasty({ ...ids, task: m.id })), "/login").catch((e) => {
          throw new Error(`${modName}.${name}: ${e}`);
        });
      }
    }
    expect(n).toBeGreaterThan(15);
    expect(await snapshot()).toEqual(before);
  });
});

describe("Round B: cookies, passcodes, secrets", () => {
  it("tampered, huge, revoked and odd cookies are just 'not signed in'", async () => {
    const real = await signIn("master-ea-pass");
    for (const bad of ["x", "A".repeat(10_000), `${real}x`, real.slice(0, -1), "' or '1'='1", "%00", "../../", real.toUpperCase()]) {
      useDevice(bad);
      expect(await getSession()).toBeNull();
    }
    useDevice(real);
    expect((await getSession())?.role).toBe("ea");
    await sql(`update sessions set revoked_at = now()`);
    expect(await getSession()).toBeNull();
  });

  it("5 wrong passcodes pause sign-in on that device, even for the right passcode; other devices are not affected", async () => {
    useDevice(undefined);
    for (let i = 0; i < 4; i++) await expectRedirect(login(fd({ passcode: `wrong-${i}` })), /\/login\?error=/);
    await expectRedirect(login(fd({ passcode: "wrong-5" })), /\/login\?locked=15/);
    await expectRedirect(login(fd({ passcode: "master-ea-pass" })), /\/login\?locked=/);
    setHeaders({ "x-forwarded-for": "10.9.9.9" });
    await expectRedirect(login(fd({ passcode: "master-ea-pass" })), "/ea");
  });

  it("weird passcode inputs don't crash sign-in", async () => {
    for (const v of ["", " ", "a".repeat(100_000), "\u0000", "😀😀😀😀😀😀"]) {
      useDevice(undefined);
      setHeaders({ "x-forwarded-for": `10.1.1.${v.length % 200}` });
      await expectRedirect(login(fd({ passcode: v })), /\/login\?/);
    }
    const f = new FormData();
    f.append("passcode", new Blob(["master-ea-pass"]));
    useDevice(undefined);
    await expectRedirect(login(f), /\/login\?/); // a file instead of text is not a passcode
  });

  it("API secrets: cron, health and inbox refuse wrong or missing keys", async () => {
    const call = (h?: string) => new Request("http://x/api", { headers: h ? { authorization: h } : {} });
    for (const h of [undefined, "Bearer", "Bearer wrong", "cron-test-secret-0123456789abcdefgh", "Bearer cron-test-secret-012345678", "bearer  cron-test-secret-0123456789abcdefghx"]) {
      expect((await cron(call(h))).status).toBe(401);
      expect((await health(call(h))).status).toBe(401);
    }
    const secret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "short";
    expect((await cron(call("Bearer short"))).status).toBe(401); // a too-short secret is never accepted
    delete process.env.CRON_SECRET;
    expect((await cron(call("Bearer undefined"))).status).toBe(401);
    expect((await cron(call("Bearer "))).status).toBe(401);
    process.env.CRON_SECRET = secret;

    const vn = (h?: string) =>
      voiceNote(new Request("http://x/api/voice-notes", { method: "POST", headers: h ? { authorization: h } : {}, body: JSON.stringify({ transcript: "hi" }) }));
    expect((await vn()).status).toBe(401);
    expect((await vn("Bearer cron-test-secret-0123456789abcdefgh")).status).toBe(401);
    expect((await vn("Bearer inbox-test-key-0123456789abcdefghijkl")).status).toBe(200);
  });

  it("health lists checks but never secret values", async () => {
    const res = await health(new Request("http://x/api/health", { headers: { authorization: "Bearer cron-test-secret-0123456789abcdefgh" } }));
    const text = await res.text();
    for (const k of ["SUPABASE_SERVICE_ROLE_KEY", "VAPID_PRIVATE_KEY", "CRON_SECRET", "INBOX_API_KEY", "EA_PASSCODE", "BOSS_PASSCODE"]) {
      expect(text).not.toContain(process.env[k]!);
    }
    expect(JSON.parse(text).checks.map((c: { name: string }) => c.name)).toContain("Database");
  });

  it("CSV backups never include passcodes, sessions, push keys or calendar links", async () => {
    await signIn("master-ea-pass");
    await accessActions.addCoEa(fd({ name: "Chris" }));
    const m = (await one<{ id: string }>(`select id from team_members`))!;
    await accessActions.setCoEaPasscode(null, fd({ member_id: m.id, passcode: "chris-pass-4821" }));
    const tm = await (await exportCsv(new Request("http://x/api/export?table=team_members"))).text();
    expect(tm).toContain("Chris");
    expect(tm).not.toMatch(/passcode|scrypt/);
    for (const t of ["sessions", "app_passcodes", "push_subscriptions", "calendar_feeds", "deleted_items", "error_log", "constructor", "__proto__"]) {
      expect((await exportCsv(new Request(`http://x/api/export?table=${t}`))).status).toBe(400);
    }
  });

  it("CSV cells that a spreadsheet would run as a formula are made harmless", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("  =cmd|' /C calc'!A0")).toBe("'  =cmd|' /C calc'!A0");
    expect(csvCell("+234 803")).toBe("'+234 803");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("'=x")).toBe("''=x");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell("Hello, \"Sir\"")).toBe('"Hello, ""Sir"""');
    expect(csvCell("plain")).toBe("plain");
  });

  it("the error log never keeps secrets or calendar links", async () => {
    await logError(
      "test",
      "/api/calendar/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg.ics?x=1",
      new Error(`boom ${process.env.CRON_SECRET} Bearer abc.def md_session=zzz ${FAKE_JWT}`)
    );
    const row = (await one<{ path: string; message: string }>(`select path, message from error_log`))!;
    expect(row.path).toBe("/api/calendar/[hidden].ics");
    expect(row.message).not.toContain(process.env.CRON_SECRET!);
    expect(row.message).not.toMatch(/abc\.def|zzz|eyJ/);
  });

  it("browser error reports need a signed-in phone and are size-limited", async () => {
    useDevice(undefined);
    expect((await clientError(new Request("http://x", { method: "POST", body: "{}" }))).status).toBe(401);
    await signIn("master-ea-pass");
    expect((await clientError(new Request("http://x", { method: "POST", body: "not json" }))).status).toBe(400);
    expect((await clientError(new Request("http://x", { method: "POST", body: "x".repeat(30_000) }))).status).toBe(413);
    await clientError(new Request("http://x", { method: "POST", body: JSON.stringify({ message: "x".repeat(10_000), path: "/ea" }) }));
    const row = (await one<{ message: string; source: string }>(`select message, source from error_log`))!;
    expect(row.source).toBe("browser (EA)");
    expect(row.message.length).toBeLessThan(1100);
  });

  it("push subscribe refuses junk", async () => {
    await signIn("master-ea-pass");
    for (const body of ["x", "{}", JSON.stringify({ endpoint: "http://insecure", keys: { p256dh: "a", auth: "b" } }), JSON.stringify({ endpoint: "https://ok", keys: { p256dh: 1, auth: "b" } })]) {
      expect((await subscribe(new Request("http://x", { method: "POST", body }))).status).toBe(400);
    }
  });
});

describe("Round C: bad input, double taps, nothing lost silently", () => {
  it("huge text is cut to size; missing text is refused with a message", async () => {
    await signIn("master-ea-pass");
    const d = todayLocal();
    expect((await eaActions.addItem(fd({ kind: "fyi", title: "", for_date: d }))).ok).toBe(false);
    expect((await eaActions.addItem(fd({ kind: "nonsense", title: "x".repeat(100_000), detail: "y".repeat(100_000), for_date: d }))).ok).toBe(true);
    const r = (await one<{ kind: string; t: number; d: number }>(`select kind, length(title) as t, length(detail) as d from brief_items`))!;
    expect(r).toEqual({ kind: "fyi", t: 300, d: 4000 });
    expect((await eaActions.addTask(fd({ title: "  " }))).ok).toBe(false);
    expect((await eaActions.addTask(fd({ title: "Due nonsense", due_date: "2026-02-30", due_time: "25:99", priority: "urgent!!" }))).ok).toBe(true);
    expect(await one(`select due_date, due_time, priority from tasks`)).toEqual({ due_date: null, due_time: null, priority: "normal" });
    expect((await eaActions.updateTask(fd({ id: "not-a-uuid", title: "x" }))).ok).toBe(false);
  });

  it("a double tap (same one-time key) saves once, for every kind of add", async () => {
    await signIn("master-ea-pass");
    const d = todayLocal();
    for (let i = 0; i < 3; i++) {
      await eaActions.addItem(fd({ kind: "fyi", title: "Once", for_date: d, client_key: "k-item" }));
      await eaActions.addTask(fd({ title: "Once", client_key: "k-task" }));
      await eaActions.addDecision(fd({ decision: "Once", client_key: "k-dec" }));
      await inboxActions.addVoiceNote(fd({ transcript: "Once", client_key: "k-vn" }));
    }
    expect(
      await one(`select (select count(*) from brief_items)::int a, (select count(*) from tasks)::int b, (select count(*) from decisions)::int c, (select count(*) from voice_notes)::int d`)
    ).toEqual({ a: 1, b: 1, c: 1, d: 1 });
  });

  it("two saves of the same item at once: one wins, the other is told (nothing lost silently)", async () => {
    await signIn("master-ea-pass");
    const b = await makeBrief(todayLocal());
    const id = await makeItem(b, { title: "Start" });
    const v = (await one<{ version: number }>(`select version from brief_items`))!.version;
    const [r1, r2] = await Promise.all([
      eaActions.updateItem(fd({ id, version: v, kind: "fyi", title: "First" })),
      eaActions.updateItem(fd({ id, version: v, kind: "fyi", title: "Second" })),
    ]);
    expect([r1.ok, r2.ok].sort()).toEqual([false, true]);
    const loser = (r1.ok ? r2 : r1) as { error: string };
    expect(loser.error).toMatch(/after you opened it/);
  });

  it("editing something that was deleted meanwhile says so", async () => {
    await signIn("master-ea-pass");
    const t = await makeTask({ title: "Gone" });
    await sql(`delete from tasks`);
    expect(await eaActions.updateTask(fd({ id: t, title: "x" }))).toMatchObject({ ok: false, error: expect.stringMatching(/removed/) });
    expect((await eaActions.deleteTask(fd({ id: t }))).ok).toBe(true); // deleting twice is fine
  });
});

describe("Round G: the Whisper helper's inbox API", () => {
  const send = (body: unknown) =>
    voiceNote(new Request("http://x/api/voice-notes", { method: "POST", headers: { authorization: "Bearer inbox-test-key-0123456789abcdefghijkl" }, body: JSON.stringify(body) }));
  it("a retry of the same audio file (same key) saves one note", async () => {
    const key = "whisper:" + "a".repeat(40);
    const a = await (await send({ transcript: "Hello", client_key: key })).json();
    const b = await (await send({ transcript: "Hello", client_key: key })).json();
    expect(b).toMatchObject({ ok: true, duplicate: true, id: a.id });
    expect(await one(`select count(*)::int as n, min(created_by) as by from voice_notes`)).toEqual({ n: 1, by: "system" });
  });
  it("odd bodies are refused or cut to size, never crash", async () => {
    expect((await send("not an object")).status).toBe(400);
    expect((await send({ transcript: "   " })).status).toBe(400);
    expect((await send({ transcript: "x".repeat(200_000), label: "y".repeat(1000), client_key: "not-whisper", suggestions: [{ kind: "evil", title: "t".repeat(1000) }, null, 5] })).status).toBe(200);
    const r = (await one<{ t: number; l: number; k: string | null; s: { kind: string; title: string }[] }>(`select length(transcript) t, length(label) l, client_key k, suggestions s from voice_notes`))!;
    expect(r).toMatchObject({ t: 50000, l: 120, k: null });
    expect(r.s).toEqual([{ kind: "task", title: "t".repeat(300) }]);
    const bad = await voiceNote(new Request("http://x/api/voice-notes", { method: "POST", headers: { authorization: "Bearer inbox-test-key-0123456789abcdefghijkl" }, body: "{broken" }));
    expect(bad.status).toBe(400);
  });
});

describe("Round D: Supabase down or paused, push failures, cron twice", () => {
  it("when the database is down, actions fail with a plain message (no secrets) instead of hanging", async () => {
    await signIn("master-ea-pass");
    await fault("down");
    const t0 = performance.now(); // real time: the test clock stands still
    const err = await eaActions.addTask(fd({ title: "x" })).then(
      () => null,
      (e: Error) => e
    );
    await fault("ok");
    expect(err).toBeTruthy();
    expect(performance.now() - t0).toBeLessThan(25_000);
    expect(String(err)).not.toContain(process.env.SUPABASE_SERVICE_ROLE_KEY!);
  }, 40_000);

  it("a dead phone subscription is removed; the send still succeeds", async () => {
    await signIn("master-ea-pass");
    await subscribe(new Request("http://x", { method: "POST", body: JSON.stringify({ endpoint: "https://push.example/dead", keys: { p256dh: "p", auth: "a" } }) }));
    await sql(`update push_subscriptions set role = 'boss'`);
    failPushTo("https://push.example/dead");
    await eaActions.addItem(fd({ kind: "fyi", title: "x", for_date: todayLocal() }));
    expect((await eaActions.sendBrief(fd({ for_date: todayLocal() }))).ok).toBe(true);
    expect(await one(`select count(*)::int as n from push_subscriptions`)).toEqual({ n: 0 });
  });

  it("cron runs once a day even if called twice at the same moment; ?force=1 runs again", async () => {
    const req = (q = "") => new Request(`http://x/api/cron/daily${q}`, { headers: { authorization: "Bearer cron-test-secret-0123456789abcdefgh" } });
    const [a, b] = await Promise.all([cron(req()), cron(req())]);
    const bodies = [await a.json(), await b.json()];
    expect(bodies.filter((x) => x.skipped === "already ran today")).toHaveLength(1);
    expect((await (await cron(req())).json()).skipped).toBe("already ran today");
    expect((await (await cron(req("?force=1"))).json()).skipped).toBeUndefined();
  });

  it("cron tells the lead EA when something needs attention, and tidies old records", async () => {
    await signIn("master-ea-pass");
    await subscribe(new Request("http://x", { method: "POST", body: JSON.stringify({ endpoint: "https://push.example/lead", keys: { p256dh: "p", auth: "a" } }) }));
    await sql(`insert into error_log (source, message, created_at) values ('x', 'old', now() - interval '100 days')`);
    await sql(`insert into deleted_items (token, table_name, row_id, row_data, created_at) values ('tok-old-0123456789abcdefghij', 'tasks', gen_random_uuid(), '{}', now() - interval '8 days')`);
    pushes().length = 0;
    const res = await cron(new Request("http://x", { headers: { authorization: "Bearer cron-test-secret-0123456789abcdefgh" } }));
    const body = await res.json();
    expect(body.health.problems.join(" ")).toMatch(/MD's phone/); // no MD phone has notifications on
    expect(pushes().map((p) => p.payload.title)).toContain("MD Desk needs attention");
    expect(await one(`select count(*)::int as n from error_log`)).toEqual({ n: 0 });
    expect(await one(`select count(*)::int as n from deleted_items`)).toEqual({ n: 0 });
  });
});

describe("Round H: undo deletes; backup and restore drill", () => {
  it("undo puts a deleted follow-up back, with its links; only once; only the deleter or the lead", async () => {
    const lead = await signIn("master-ea-pass");
    await eaActions.addDecision(fd({ decision: "Buy van", make_task: "on", owner: "Amina" }));
    const task = (await one<{ id: string }>(`select id from tasks`))!;
    const r = await eaActions.deleteTask(fd({ id: task.id }));
    expect(r).toMatchObject({ ok: true, undo: { label: "Undo" } });
    const token = (r as { undo: { token: string } }).undo.token;
    expect(await one(`select follow_up_task_id from decisions`)).toEqual({ follow_up_task_id: null });

    await accessActions.addCoEa(fd({ name: "Chris" }));
    const m = (await one<{ id: string }>(`select id from team_members`))!;
    await accessActions.setCoEaPasscode(null, fd({ member_id: m.id, passcode: "chris-pass-4821" }));
    await signIn("chris-pass-4821");
    expect(await undoActions.undoDelete(token)).toMatchObject({ ok: false });

    useDevice(lead);
    expect(await undoActions.undoDelete(token)).toMatchObject({ ok: true });
    expect(await undoActions.undoDelete(token)).toMatchObject({ ok: true });
    expect(await one(`select count(*)::int as n from tasks`)).toEqual({ n: 1 });
    expect(await one(`select follow_up_task_id from decisions`)).toEqual({ follow_up_task_id: task.id });
    expect(await undoActions.undoDelete("made-up-token-0123456789")).toMatchObject({ ok: false });
  });

  it("undo works for items, decisions and voice notes, but not after 10 minutes", async () => {
    await signIn("master-ea-pass");
    const d = todayLocal();
    await eaActions.addItem(fd({ kind: "fyi", title: "Item", for_date: d }));
    await eaActions.addDecision(fd({ decision: "Dec" }));
    await inboxActions.addVoiceNote(fd({ transcript: "Note" }));
    const tokens = [
      await eaActions.removeItem(fd({ id: (await one<{ id: string }>(`select id from brief_items`))!.id })),
      await eaActions.deleteDecision(fd({ id: (await one<{ id: string }>(`select id from decisions`))!.id })),
      await inboxActions.deleteVoiceNote(fd({ id: (await one<{ id: string }>(`select id from voice_notes`))!.id })),
    ].map((r) => (r as { undo: { token: string } }).undo.token);
    await sql(`update deleted_items set created_at = now() - interval '11 minutes' where token = $1`, [tokens[2]]);
    expect((await undoActions.undoDelete(tokens[0])).ok).toBe(true);
    expect((await undoActions.undoDelete(tokens[1])).ok).toBe(true);
    expect(await undoActions.undoDelete(tokens[2])).toMatchObject({ ok: false, error: expect.stringMatching(/too late/) });
    expect(await one(`select (select count(*) from brief_items)::int a, (select count(*) from decisions)::int b, (select count(*) from voice_notes)::int c`)).toEqual({ a: 1, b: 1, c: 0 });
  });

  it("restore drill: download every backup file, wipe the data, restore, and get exactly the same rows back", async () => {
    await signIn("master-ea-pass");
    await accessActions.addCoEa(fd({ name: "Chris" }));
    const d = todayLocal();
    await eaActions.addItem(fd({ kind: "meeting", title: '=HYPERLINK("x"), "quoted"\nline 2 🍲', start_time: "10:30", location: "HQ, floor 3", for_date: d }));
    await eaActions.addItem(fd({ kind: "decision", title: "+234 803 000 0000", for_date: d }));
    await eaActions.sendBrief(fd({ for_date: d }));
    await eaActions.addDecision(fd({ decision: "-5% budget", make_task: "on", owner: "Amina", due_date: d }));
    await sql(`update tasks set brief_item_id = (select id from brief_items limit 1)`);
    await sql(`insert into voice_notes (transcript, suggestions) values ('@note', '[{"kind":"task","title":"x, y"}]')`);
    await sql(`insert into day_summaries (summary_date, body, sent_at) values ($1, 'Done today:\n• a', now())`, [d]);

    const tables = ["team_members", "briefs", "tasks", "brief_items", "decisions", "day_summaries", "voice_notes", "team_activity", "auth_events"];
    const dump = async () => {
      const out: Record<string, unknown[]> = {};
      for (const t of tables) {
        const cols = t === "team_members" ? "id, role, name, active, created_at, updated_at" : "*";
        out[t] = await sql(`select ${cols} from ${t} order by id`);
      }
      return out;
    };
    const before = await dump();
    const files: Record<string, string> = {};
    for (const t of tables) {
      const res = await exportCsv(new Request(`http://x/api/export?table=${t}`));
      expect(res.status).toBe(200);
      files[t] = await res.text();
    }
    expect(parseCsv(files.brief_items)[0]).toContain("title");

    await sql(`truncate ${tables.join(", ")} cascade`);
    const t = inject("testdb");
    const client = createClient(t.url, t.serviceKey, { auth: { persistSession: false } });
    await restoreBackup(client, files);
    await restoreBackup(client, files); // safe to run twice
    expect(await dump()).toEqual(before);
  });
});

describe("earlier security findings stay fixed", () => {
  it("R1: the end-of-day summary leaves out internal follow-ups", async () => {
    await signIn("master-ea-pass");
    await makeTask({ title: "SECRET cashier check", on_md_calendar: false });
    await makeTask({ title: "Visible follow-up" });
    await makeTask({ title: "SECRET done internal", status: "done", done_at: new Date().toISOString(), on_md_calendar: false });
    await eaActions.prepareSummary();
    const s = (await one<{ body: string }>(`select body from day_summaries`))!.body;
    expect(s).toContain("Visible follow-up");
    expect(s).not.toContain("SECRET");
  });

  it("R2: the health check is all green on a healthy setup (app_settings has no id column)", async () => {
    await signIn("master-ea-pass");
    await subscribe(new Request("http://x", { method: "POST", body: JSON.stringify({ endpoint: "https://push.example/md", keys: { p256dh: "p", auth: "a" } }) }));
    await sql(`update push_subscriptions set role = 'boss'`);
    await sql(`insert into app_settings (key, value) values ('cron_last_run', now()::text)`);
    await sql(`insert into app_settings (key, value) values ('reminder_tick_last', now()::text)`); // the every-minute reminder check
    const res = await health(new Request("http://x", { headers: { authorization: "Bearer cron-test-secret-0123456789abcdefgh" } }));
    const body = await res.json();
    expect(body.checks.filter((c: { ok: boolean }) => !c.ok)).toEqual([]);
    expect(res.status).toBe(200);
  });

  it("R3: the other EA can't undo their item back into a brief that was sent meanwhile", async () => {
    const lead = await signIn("master-ea-pass");
    await accessActions.addCoEa(fd({ name: "Chris" }));
    const m = (await one<{ id: string }>(`select id from team_members`))!;
    await accessActions.setCoEaPasscode(null, fd({ member_id: m.id, passcode: "chris-pass-4821" }));
    const co = await signIn("chris-pass-4821");
    const d = todayLocal();
    await eaActions.addItem(fd({ kind: "fyi", title: "Mine", for_date: d }));
    const r = await eaActions.removeItem(fd({ id: (await one<{ id: string }>(`select id from brief_items`))!.id }));
    const token = (r as { undo: { token: string } }).undo.token;
    useDevice(lead);
    await eaActions.addItem(fd({ kind: "fyi", title: "Lead", for_date: d }));
    await eaActions.sendBrief(fd({ for_date: d }));
    useDevice(co);
    expect(await undoActions.undoDelete(token)).toMatchObject({ ok: false, error: expect.stringMatching(/sent/) });
    useDevice(lead);
    expect((await undoActions.undoDelete(token)).ok).toBe(true); // the lead still can
  });

  it("R4: a status change made on an old copy is refused, and the version always goes up", async () => {
    await signIn("master-ea-pass");
    const id = await makeTask({ title: "T" });
    await sql(`update tasks set version = 1`);
    const r1 = await eaActions.setTaskStatus(fd({ id, status: "done" }));
    expect(r1.ok).toBe(true);
    expect(await one(`select version from tasks`)).toEqual({ version: 2 });
    await sql(`update tasks set version = 5`); // another save happened after a page loaded v2
    const r2 = await eaActions.updateTask(fd({ id, version: 2, title: "stale edit" }));
    expect(r2.ok).toBe(false);
  });

  it("R5/R6: the MD's name picker has no internal owners; odd query strings don't crash", async () => {
    const { knownOwners } = await import("@/lib/data");
    await makeTask({ title: "x", owner: "SecretOwner", on_md_calendar: false });
    await makeTask({ title: "y", owner: "Amina" });
    expect(await knownOwners(8, { forMd: true })).toEqual(["Amina"]);
    expect((await knownOwners(8)).sort()).toEqual(["Amina", "SecretOwner"]);
  });

  it("R7: only the server role can call the database functions", async () => {
    for (const fn of ["search_past_items(text, date, integer)", "md_respond(uuid, text, text, text, date, boolean, text)", "md_parse_time(text)"]) {
      const r = (await one<{ anon: boolean; svc: boolean }>(
        `select has_function_privilege('anon', '${fn}', 'execute') as anon, has_function_privilege('service_role', '${fn}', 'execute') as svc`
      ))!;
      expect(r, fn).toEqual({ anon: false, svc: true });
    }
  });

  it("R8: two taps on Send or Carry over at the same moment: one notification, no copies; carried items keep who added them", async () => {
    await signIn("master-ea-pass");
    const y = (await one<{ d: string }>(`select (($1::date) - 1)::text as d`, [todayLocal()]))!.d;
    const yb = await makeBrief(y, { sent: true });
    await makeItem(yb, { title: "Undecided", extra: { created_by: "co_ea" } });
    const d = todayLocal();
    await Promise.all([eaActions.carryOver(fd({ for_date: d })), eaActions.carryOver(fd({ for_date: d }))]);
    expect(await sql(`select title, created_by from brief_items where carried_from is not null`)).toEqual([{ title: "Undecided", created_by: "co_ea" }]);

    await subscribe(new Request("http://x", { method: "POST", body: JSON.stringify({ endpoint: "https://push.example/md", keys: { p256dh: "p", auth: "a" } }) }));
    await sql(`update push_subscriptions set role = 'boss'`);
    pushes().length = 0;
    await Promise.all([eaActions.sendBrief(fd({ for_date: d })), eaActions.sendBrief(fd({ for_date: d }))]);
    expect(pushes().filter((p) => /today.s plan is ready/i.test(p.payload.title))).toHaveLength(1);
  });

  it("R9: undo puts back links to a deleted brief item, and drops links to things gone meanwhile", async () => {
    await signIn("master-ea-pass");
    const b = await makeBrief(todayLocal());
    const item = await makeItem(b, { title: "Item" });
    const task = await makeTask({ title: "From item", brief_item_id: item });
    const r = await eaActions.removeItem(fd({ id: item }));
    expect(await one(`select brief_item_id from tasks`)).toEqual({ brief_item_id: null });
    expect((await undoActions.undoDelete((r as { undo: { token: string } }).undo.token)).ok).toBe(true);
    expect(await one(`select brief_item_id from tasks where id = $1`, [task])).toEqual({ brief_item_id: item });

    // A decision whose follow-up was deleted meanwhile still comes back (without the link).
    await eaActions.addDecision(fd({ decision: "D", make_task: "on" }));
    const dec = (await one<{ id: string; follow_up_task_id: string }>(`select id, follow_up_task_id from decisions`))!;
    const rd = await eaActions.deleteDecision(fd({ id: dec.id }));
    await sql(`delete from tasks where id = $1`, [dec.follow_up_task_id]);
    expect((await undoActions.undoDelete((rd as { undo: { token: string } }).undo.token)).ok).toBe(true);
    expect(await one(`select follow_up_task_id from decisions`)).toEqual({ follow_up_task_id: null });
  });

  it("R10: a stranger guessing from many places can't lock out a phone that signed in before", async () => {
    setHeaders({ "x-forwarded-for": "10.0.0.50" });
    await signIn("master-ea-pass"); // the office, earlier
    for (let i = 0; i < 31; i++) await sql(`insert into auth_events (kind, ip) values ('failed', $1)`, [`192.0.2.${i}`]);
    setHeaders({ "x-forwarded-for": "10.0.0.50" });
    await signIn("master-ea-pass");
    setHeaders({ "x-forwarded-for": "10.0.0.99" }); // a never-seen address is still paused
    useDevice(undefined);
    await expectRedirect(login(fd({ passcode: "master-ea-pass" })), /locked/);
  });
});

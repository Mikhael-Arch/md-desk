// The second EA ("co-EA"): what they can and can't do, checked by calling server actions and API routes
// directly (as a tampered phone could), plus who-added-what stamps and grouped notifications.
import { beforeEach, describe, expect, it } from "vitest";
import { at, currentDevice, expectRedirect, fd, makeBrief, makeItem, makeTask, one, pushes, resetDb, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import * as ea from "@/app/ea/actions";
import * as access from "@/app/ea/access/actions";
import * as inbox from "@/app/ea/inbox/actions";
import { respond } from "@/app/boss/actions";
import { flushActivity, ownerMatches } from "@/lib/team";
import { todayLocal } from "@/lib/dates";
import { POST as subscribe } from "@/app/api/push/subscribe/route";
import { GET as exportCsv } from "@/app/api/export/route";
import { GET as cron } from "@/app/api/cron/daily/route";

const CO_PASS = "Chris-Pass-4821";

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

async function subscribeThisPhone(endpoint: string) {
  const res = await subscribe(
    new Request("http://x/api/push/subscribe", { method: "POST", body: JSON.stringify({ endpoint, keys: { p256dh: "p", auth: "a" } }) })
  );
  expect(res.status).toBe(200);
}

const pushesTo = (endpoint: string) => pushes().filter((p) => p.endpoint === endpoint).map((p) => p.payload);

/** Lead signs in, adds Chris, gives them a passcode; both phones subscribe to notifications. */
async function setup() {
  const lead = await signIn("master-ea-pass");
  await subscribeThisPhone("https://push.example/lead");
  expect((await access.addCoEa(fd({ name: "Chris Okafor" }))).ok).toBe(true);
  const member = (await one<{ id: string }>(`select id from team_members where name = 'Chris Okafor'`))!;
  const r = await access.setCoEaPasscode(null, fd({ member_id: member.id, passcode: CO_PASS }));
  expect(r.ok).toBe(true);
  const co = await signIn(CO_PASS);
  await subscribeThisPhone("https://push.example/chris");
  pushes().length = 0;
  return { lead, co, memberId: member.id };
}

const today = () => todayLocal();
const itemFd = (title: string, extra: Record<string, string> = {}) => fd({ kind: "decision", title, for_date: today(), ...extra });

beforeEach(resetDb);

describe("signing in", () => {
  it("the co-EA signs in with their own passcode, lands on the EA screen, and it's logged with their name", async () => {
    const { co, memberId } = await setup();
    const s = await one(`select role, member_id from sessions where revoked_at is null and member_id = $1`, [memberId]);
    expect(s).toMatchObject({ role: "co_ea", member_id: memberId });
    useDevice(undefined);
    await expectRedirect(login(fd({ passcode: CO_PASS })), "/ea");
    const ev = await sql<{ detail: string }>(`select detail from auth_events where kind = 'signin' order by created_at`);
    expect(ev.some((e) => /Chris Okafor/.test(e.detail ?? ""))).toBe(true);
    expect(co).toBeTruthy();
  });

  it("after the lead removes them, their phone is signed out and their passcode stops working", async () => {
    const { lead, co, memberId } = await setup();
    useDevice(lead);
    await access.removeCoEa(fd({ member_id: memberId }));
    useDevice(co);
    await expectRedirect(ea.addItem(itemFd("Sneaky")), "/login");
    useDevice(undefined);
    await expectRedirect(login(fd({ passcode: CO_PASS })), /\/login\?error=/);
  });

  it("only one other EA can be added", async () => {
    const { lead } = await setup();
    useDevice(lead);
    const r = await access.addCoEa(fd({ name: "Second Person" }));
    expect(r.ok).toBe(false);
  });

  it("their passcode can't be the same as the MD's or the lead's", async () => {
    const { lead, memberId } = await setup();
    useDevice(lead);
    await access.setBossPasscode(null, fd({ passcode: "md-pass-7391" }));
    const r = await access.setCoEaPasscode(null, fd({ member_id: memberId, passcode: "md-pass-7391" }));
    expect(r.ok).toBe(false);
  });
});

describe("what the co-EA can't do (direct calls are refused on the server)", () => {
  it("lead-only actions redirect them to sign-in and change nothing", async () => {
    const { co, memberId } = await setup();
    const b = await makeBrief(today());
    const item = await makeItem(b, { title: "Lead's item", response: "approve" });
    useDevice(co);
    const attempts: (() => Promise<unknown>)[] = [
      () => ea.sendBrief(fd({ for_date: today() })),
      () => ea.saveNote(fd({ note: "x" })),
      () => ea.carryOver(fd({ for_date: today() })),
      () => ea.clearResponse(fd({ id: item })),
      () => ea.prepareSummary(),
      () => ea.saveSummary(fd({ body: "hi", intent: "send" })),
      () => access.setBossPasscode(null, fd({ passcode: "stolen-pass-1234" })),
      () => access.setCoEaPasscode(null, fd({ member_id: memberId, passcode: "another-pass-1234" })),
      () => access.changeEaPasscode(null, fd({ passcode: "another-pass-1234" })),
      () => access.addCoEa(fd({ name: "Friend" })),
      () => access.removeCoEa(fd({ member_id: memberId })),
      () => access.revokeAllBossDevices(),
      () => access.saveLeadName(fd({ name: "Me" })),
    ];
    for (const attempt of attempts) await expectRedirect(attempt, "/login");
    expect(await one(`select sent_at from briefs where id = $1`, [b])).toEqual({ sent_at: null });
    expect(await one(`select response from brief_items where id = $1`, [item])).toEqual({ response: "approve" });
    expect(await one(`select count(*)::int as n from app_passcodes`)).toEqual({ n: 0 });
    expect(await one(`select count(*)::int as n from day_summaries`)).toEqual({ n: 0 });
  });

  it("they can't edit or remove the lead's or the MD's items (but can change a follow-up's status)", async () => {
    const { co } = await setup();
    const b = await makeBrief(today());
    const leadItem = await makeItem(b, { title: "Lead's item" });
    const leadTask = await makeTask({ title: "Lead's task", created_by: "ea" });
    const mdTask = await makeTask({ title: "Delegated", created_by: "boss" });
    useDevice(co);
    expect((await ea.updateItem(fd({ id: leadItem, kind: "fyi", title: "Changed" }))).ok).toBe(false);
    expect((await ea.removeItem(fd({ id: leadItem }))).ok).toBe(false);
    expect((await ea.updateTask(fd({ id: leadTask, title: "Changed" }))).ok).toBe(false);
    expect((await ea.deleteTask(fd({ id: mdTask }))).ok).toBe(false);
    expect(await one(`select title from brief_items where id = $1`, [leadItem])).toEqual({ title: "Lead's item" });
    expect(await one(`select count(*)::int as n from tasks`)).toEqual({ n: 2 });

    expect((await ea.setTaskStatus(fd({ id: leadTask, status: "done" }))).ok).toBe(true);
    expect(await one(`select status, updated_by from tasks where id = $1`, [leadTask])).toEqual({ status: "done", updated_by: "co_ea" });
  });

  it("CSV export (Backup) is refused", async () => {
    const { co } = await setup();
    useDevice(co);
    const res = await exportCsv(new Request("http://x/api/export?table=tasks"));
    expect(res.status).toBe(401);
  });
});

describe("what the co-EA can do", () => {
  it("adds items stamped with their name, edits and removes their own until the brief is sent", async () => {
    const { co, lead, memberId } = await setup();
    useDevice(co);
    expect((await ea.addItem(itemFd("Approve new menu", { client_key: "k1" }))).ok).toBe(true);
    const row = (await one<{ id: string; created_by: string; created_by_member: string; version: number }>(
      `select id, created_by, created_by_member, version from brief_items where title = 'Approve new menu'`
    ))!;
    expect(row).toMatchObject({ created_by: "co_ea", created_by_member: memberId });

    expect((await ea.updateItem(fd({ id: row.id, version: row.version, kind: "decision", title: "Approve new menu v2" }))).ok).toBe(true);
    useDevice(lead);
    expect((await ea.sendBrief(fd({ for_date: today() }))).ok).toBe(true);
    useDevice(co);
    const r = await ea.updateItem(fd({ id: row.id, kind: "decision", title: "Too late" }));
    expect(r).toMatchObject({ ok: false });
    expect((await ea.removeItem(fd({ id: row.id }))).ok).toBe(false);
  });

  it("items they add after sending go into the brief, the lead is told, and only the lead can re-send", async () => {
    const { co, lead } = await setup();
    useDevice(lead);
    await ea.addItem(itemFd("First"));
    await ea.sendBrief(fd({ for_date: today() }));
    pushes().length = 0;
    useDevice(co);
    const r = await ea.addItem(itemFd("Late addition"));
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/lead EA has been told/) });
    expect(pushesTo("https://push.example/lead").map((p) => p.title)).toEqual([expect.stringMatching(/Chris Okafor added to the sent brief: .*Late addition/)]);
    expect(pushesTo("https://push.example/chris")).toEqual([]);
    await expectRedirect(ea.sendBrief(fd({ for_date: today() })), "/login");
  });

  it("logs decisions with a follow-up, both stamped as theirs", async () => {
    const { co, memberId } = await setup();
    useDevice(co);
    const r = await ea.addDecision(fd({ decision: "Switch suppliers", owner: "Amina", make_task: "on", due_date: "2027-01-05", client_key: "d1" }));
    expect(r.ok).toBe(true);
    expect(await one(`select created_by, created_by_member from decisions`)).toEqual({ created_by: "co_ea", created_by_member: memberId });
    expect(await one(`select title, owner, created_by from tasks`)).toMatchObject({ owner: "Amina", created_by: "co_ea" });
    // A double tap (same client_key) doesn't make two.
    await ea.addDecision(fd({ decision: "Switch suppliers", owner: "Amina", make_task: "on", due_date: "2027-01-05", client_key: "d1" }));
    expect(await one(`select (select count(*) from decisions)::int as d, (select count(*) from tasks)::int as t`)).toEqual({ d: 1, t: 1 });
  });

  it("uses the Inbox, but can't delete the lead's notes", async () => {
    const { co, lead } = await setup();
    useDevice(lead);
    await inbox.addVoiceNote(fd({ transcript: "Lead's note" }));
    useDevice(co);
    await inbox.addVoiceNote(fd({ transcript: "Chris's note" }));
    const notes = await sql<{ id: string; transcript: string; created_by: string }>(`select id, transcript, created_by from voice_notes order by transcript`);
    const leadNote = notes.find((n) => n.transcript === "Lead's note")!;
    const mine = notes.find((n) => n.transcript === "Chris's note")!;
    expect(mine.created_by).toBe("co_ea");
    expect((await inbox.deleteVoiceNote(fd({ id: leadNote.id }))).ok).toBe(false);
    expect((await inbox.setVoiceNoteStatus(fd({ id: leadNote.id, status: "done" }))).ok).toBe(true);
    expect((await inbox.deleteVoiceNote(fd({ id: mine.id }))).ok).toBe(true);
  });

  it("the lead can still edit and delete anything the co-EA added", async () => {
    const { co, lead } = await setup();
    useDevice(co);
    await ea.addTask(fd({ title: "Call the plumber", owner: "Chris" }));
    const t = (await one<{ id: string }>(`select id from tasks`))!;
    useDevice(lead);
    expect((await ea.updateTask(fd({ id: t.id, title: "Call the plumber today", owner: "Chris" }))).ok).toBe(true);
    expect(await one(`select created_by, updated_by from tasks`)).toEqual({ created_by: "co_ea", updated_by: "ea" });
    expect((await ea.deleteTask(fd({ id: t.id }))).ok).toBe(true);
  });
});

describe("notifications", () => {
  it("groups their changes: the first is sent at once, the rest wait for the 5-minute window", async () => {
    const { co } = await setup();
    useDevice(co);
    await ea.addItem(itemFd("One"));
    await ea.addItem(itemFd("Two"));
    await ea.addTask(fd({ title: "Three" }));
    const lead = () => pushesTo("https://push.example/lead");
    expect(lead()).toHaveLength(1);
    expect(lead()[0].title).toMatch(/Chris Okafor added: .*One/);
    expect(await flushActivity(new Date(Date.now() + 60_000))).toBe(0); // still inside 5 minutes
    expect(await flushActivity(new Date(Date.now() + 5 * 60_000 + 1000))).toBe(2);
    expect(lead()).toHaveLength(2);
    expect(lead()[1].title).toBe("Chris Okafor made 2 changes");
    expect(lead()[1].tag).toBe("team-activity");
    expect(await flushActivity(new Date(Date.now() + 20 * 60_000))).toBe(0); // nothing sent twice
  });

  it("the lead's own changes don't go in the activity log or notify anyone", async () => {
    const { lead } = await setup();
    useDevice(lead);
    await ea.addItem(itemFd("Lead's own"));
    expect(await one(`select count(*)::int as n from team_activity`)).toEqual({ n: 0 });
    expect(pushes()).toEqual([]);
  });

  it("they're told when the brief is sent, and when the MD answers a decision they added", async () => {
    const { co, lead } = await setup();
    useDevice(co);
    await ea.addItem(itemFd("Chris's decision"));
    useDevice(lead);
    await ea.addItem(itemFd("Lead's decision"));
    await flushActivity(new Date(Date.now() + 10 * 60_000));
    await ea.sendBrief(fd({ for_date: today() }));
    expect(pushesTo("https://push.example/chris").map((p) => p.title)).toEqual(["Today's brief was sent to the MD"]);

    await access.setBossPasscode(null, fd({ passcode: "md-pass-7391" }));
    await signIn("md-pass-7391");
    pushes().length = 0;
    const ids = await sql<{ id: string; title: string }>(`select id, title from brief_items`);
    for (const i of ids) expect((await respond(null, fd({ id: i.id, response: "approve" }))).ok).toBe(true);
    expect(pushesTo("https://push.example/chris").map((p) => p.body)).toEqual(["Chris's decision"]);
    expect(pushesTo("https://push.example/lead")).toHaveLength(2);
  });

  it("the daily cron reminds them of follow-ups assigned to them that are due", async () => {
    await setup();
    const d = today();
    await makeTask({ title: "Pay gas bill", owner: "chris", due_date: d });
    await makeTask({ title: "Fix fridge", owner: "Chris Okafor", due_date: "2020-01-01" });
    await makeTask({ title: "Not theirs", owner: "Amina", due_date: d });
    await makeTask({ title: "Done already", owner: "Chris", due_date: d, status: "done" });
    const res = await cron(new Request("http://x/api/cron/daily", { headers: { authorization: "Bearer cron-test-secret-0123456789abcdefgh" } }));
    expect(res.status).toBe(200);
    const mine = pushesTo("https://push.example/chris");
    expect(mine).toHaveLength(1);
    expect(mine[0].body).toMatch(/^2 for you \(1 overdue\)/);
    expect(mine[0].body).not.toMatch(/Not theirs|Done already/);
  });

  it("owner names match by full or first name only", () => {
    expect(ownerMatches(" CHRIS ", "Chris Okafor")).toBe(true);
    expect(ownerMatches("Chris  Okafor", "Chris Okafor")).toBe(true);
    expect(ownerMatches("Chr", "Chris Okafor")).toBe(false);
    expect(ownerMatches("Okafor", "Chris Okafor")).toBe(false);
    expect(ownerMatches(null, "Chris Okafor")).toBe(false);
  });
});

describe("edit clashes", () => {
  it("when both EAs edit the same follow-up, the second save is refused and nothing is silently lost", async () => {
    const { co, lead } = await setup();
    useDevice(co);
    await ea.addTask(fd({ title: "Shared task" }));
    const t = (await one<{ id: string; version: number }>(`select id, version from tasks`))!;
    useDevice(lead);
    expect((await ea.updateTask(fd({ id: t.id, version: t.version, title: "Lead's edit" }))).ok).toBe(true);
    useDevice(co);
    const r = await ea.updateTask(fd({ id: t.id, version: t.version, title: "Chris's edit" }));
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/changed this.*after you opened it/) });
    expect(await one(`select title from tasks`)).toEqual({ title: "Lead's edit" });
  });
});

describe("midnight", () => {
  it("a form opened yesterday doesn't add to today's brief", async () => {
    const { co } = await setup();
    useDevice(co);
    at("2026-12-20T23:10:00Z"); // 00:10 Lagos on the 21st
    const r = await ea.addItem(fd({ kind: "fyi", title: "Old page", for_date: "2026-12-20" }));
    expect(r.ok).toBe(false);
    expect(await one(`select count(*)::int as n from brief_items`)).toEqual({ n: 0 });
  });
});

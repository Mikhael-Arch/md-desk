// Working offline: the phone's outbox (public/offline-core.js), the server's exactly-once
// /api/sync, and the conflict rules (lib/conflicts.ts, lib/sync.ts). Lagos = UTC+1; time is frozen with at().
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { at, currentDevice, expectRedirect, fd, makeBrief, makeItem, makeTask, one, pushes, resetDb, setHeaders, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import * as access from "@/app/ea/access/actions";
import * as ea from "@/app/ea/actions";
import { POST as syncRoute } from "@/app/api/sync/route";
import { GET as stateRoute } from "@/app/api/state/route";
import { GET as manifestRoute } from "@/app/api/offline/manifest/route";
import { revokeSessions } from "@/lib/auth";
import { EDIT_FIELDS, planMerge, simpleClash } from "@/lib/conflicts";
import { core, type Entry } from "@/lib/offline/core";
import type { Mutation, SyncOp } from "@/lib/sync-types";

const D = "2027-03-10"; // a Wednesday
const ORIGIN = "https://md-desk.example";
const lagos = (hhmm: string, date = D) => new Date(`${date}T${hhmm}:00+01:00`).toISOString();

beforeEach(async () => {
  await resetDb();
  setHeaders({ host: "md-desk.example" });
});

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

/** Lead EA, co-EA "Chris" and the MD, each signed in on their own phone. */
async function team() {
  const lead = await signIn("master-ea-pass");
  await access.addCoEa(fd({ name: "Chris" }));
  const member = (await one<{ id: string }>(`select id from team_members`))!.id;
  await access.setCoEaPasscode(null, fd({ member_id: member, passcode: "chris-pass-4821" }));
  const co = await signIn("chris-pass-4821");
  const md = await signIn("starting-md-pass");
  await sql(
    `insert into push_subscriptions (role, endpoint, p256dh, auth, member_id) values
     ('boss', 'https://push.test/md', 'k', 'a', null), ('ea', 'https://push.test/lead', 'k', 'a', null), ('co_ea', 'https://push.test/chris', 'k', 'a', $1)`,
    [member]
  );
  return { lead, co, md, member };
}

function mut(op: SyncOp, fields: Record<string, string>, extra: Partial<Mutation> = {}): Mutation {
  return { id: randomUUID(), op, fields, made_at: new Date().toISOString(), person: "ea", ...extra };
}

async function send(m: Mutation, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-host": "md-desk.example" };
  if (origin) headers.origin = origin;
  const r = await syncRoute(new Request(`${ORIGIN}/api/sync`, { method: "POST", headers, body: JSON.stringify(m) }));
  return { status: r.status, body: (await r.json()) as Record<string, any> };
}

const conflictLog = () => sql<{ actor_name: string; summary: string }>(`select actor_name, summary from team_activity where action = 'conflict' order by created_at`);

// ─────────────────────────────────────────────────────────────────────────────

describe("each queued change is applied exactly once", () => {
  it("sending the same change twice adds one follow-up and gives the same answer", async () => {
    at(lagos("09:00"));
    await signIn("master-ea-pass");
    const m = mut("addTask", { title: "Call the gas supplier", owner: "Bola", priority: "normal" });
    const first = await send(m);
    const again = await send(m);
    expect(first.status).toBe(200);
    expect(first.body.outcome).toBe("ok");
    expect(first.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(again.body).toEqual(first.body);
    expect((await sql(`select id from tasks where title = 'Call the gas supplier'`)).length).toBe(1);
    expect((await one<{ status: string }>(`select status from processed_mutations where id = $1`, [m.id]))!.status).toBe("done");
  });

  it("a change claimed by a send that is still running is not applied twice (try again shortly)", async () => {
    at(lagos("09:00"));
    await signIn("master-ea-pass");
    const m = mut("addTask", { title: "Busy" });
    await sql(`insert into processed_mutations (id, person, op, status, claimed_at) values ($1, 'ea', 'addTask', 'pending', now())`, [m.id]);
    const r = await send(m);
    expect(r.status).toBe(409);
    expect(r.body.retry).toBe(true);
    expect((await sql(`select id from tasks where title = 'Busy'`)).length).toBe(0);
  });

  it("a change queued by one person is refused for another person on the same phone", async () => {
    at(lagos("09:00"));
    await signIn("master-ea-pass");
    const r = await send(mut("addTask", { title: "Not mine" }, { person: "boss" }));
    expect(r.status).toBe(409);
    expect(r.body.wrongPerson).toBe(true);
    expect((await sql(`select id from tasks`)).length).toBe(0);
  });

  it("refuses other sites, bad ids and unknown kinds of change", async () => {
    at(lagos("09:00"));
    await signIn("master-ea-pass");
    expect((await send(mut("addTask", { title: "x" }), "https://evil.example")).status).toBe(403);
    expect((await send({ ...mut("addTask", { title: "x" }), id: "not-a-uuid" })).status).toBe(400);
    expect((await send({ ...mut("addTask", { title: "x" }), op: "dropTables" as SyncOp })).status).toBe(400);
  });

  it("the MD cannot send EA-only changes through the outbox", async () => {
    at(lagos("09:00"));
    await signIn("starting-md-pass");
    const r = await send(mut("addTask", { title: "Sneaky" }, { person: "boss" }));
    expect(r.status).toBe(200);
    expect(r.body.outcome).toBe("failed");
    expect((await sql(`select id from tasks`)).length).toBe(0);
  });
});

describe("signed out, signed out by the lead EA", () => {
  it("no sign-in: 401, keep the queued changes", async () => {
    useDevice(undefined);
    const r = await send(mut("addTask", { title: "x" }));
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ signedOut: true, wipe: false });
  });

  it("a device signed out from Manage access: 401 with wipe, and nothing is applied", async () => {
    at(lagos("09:00"));
    const { co } = await team();
    const s = (await one<{ id: string }>(`select id from sessions where role = 'co_ea'`))!;
    await revokeSessions([s.id], "lead");
    useDevice(co);
    const member = (await one<{ id: string }>(`select id from team_members`))!.id;
    const r = await send(mut("addTask", { title: "Queued before removal" }, { person: `co_ea:${member}` }));
    expect(r.status).toBe(401);
    expect(r.body.wipe).toBe(true);
    expect((await sql(`select id from tasks`)).length).toBe(0);
  });

  it("/api/state says who is signed in, and that a revoked device was revoked", async () => {
    at(lagos("09:00"));
    const lead = await signIn("master-ea-pass");
    let body = (await (await stateRoute()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ signedIn: true, person: "ea", role: "ea" });
    expect(typeof body.build).toBe("string");
    const s = (await one<{ id: string }>(`select id from sessions where role = 'ea'`))!;
    await revokeSessions([s.id], "lead");
    useDevice(lead);
    body = (await (await stateRoute()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ signedIn: false, revoked: true });
  });
});

describe("the list of screens to keep for offline use", () => {
  it("the MD's list has only MD screens; the EA's has EA screens", async () => {
    at(lagos("09:00"));
    await makeBrief(D, { sent: true });
    await signIn("starting-md-pass");
    const md = (await (await manifestRoute()).json()) as { urls: { url: string }[] };
    const mdUrls = md.urls.map((u) => u.url);
    expect(mdUrls).toContain("/boss");
    expect(mdUrls.some((u) => u.startsWith("/ea"))).toBe(false);
    await signIn("master-ea-pass");
    const lead = (await (await manifestRoute()).json()) as { urls: { url: string }[] };
    const eaUrls = lead.urls.map((u) => u.url);
    expect(eaUrls).toEqual(expect.arrayContaining(["/ea", "/ea/followups", "/ea/decisions", "/ea/inbox"]));
    for (const never of ["/ea/access", "/ea/backup", "/ea/status", "/login"]) expect(eaUrls).not.toContain(never);
  });
});

describe("conflict rules", () => {
  it("planMerge keeps both sides' different fields and reports the same field as a clash", () => {
    const specs = EDIT_FIELDS.tasks;
    const base = { title: "Gas", owner: "Bola", due_time: "14:00" };
    const p = planMerge(specs, base, { title: "Gas cylinders", owner: "Bola", due_time: "15:00" }, { title: "Gas", owner: "Chris", due_time: "14:45:00" });
    expect(p.merged.title).toBe("Gas cylinders");
    expect(p.merged.owner).toBe("Chris");
    expect(p.clashes.map((c) => c.key)).toEqual(["due_time"]);
    expect(p.clashes[0].serverText).toMatch(/2:45/);
    expect(p.clashes[0].mineText).toMatch(/3:00/);
    expect(simpleClash("open", "done", "done")).toBe("same");
    expect(simpleClash("open", "done", "blocked")).toBe("clash");
  });

  it("different fields changed by two EAs: both changes are kept, and the merge is logged", async () => {
    at(lagos("09:00"));
    const { lead, co, member } = await team();
    const t = await makeTask({ title: "Gas supplier", owner: "Bola", created_by: "ea" });
    // Chris (online) changes the owner…
    useDevice(co);
    const r1 = await send(mut("setTaskStatus", { id: t, status: "in_progress" }, { person: `co_ea:${member}`, base: { values: { status: "open" } } }));
    expect(r1.body.outcome).toBe("ok");
    // …while the lead EA, offline, had renamed it from version 1.
    useDevice(lead);
    const r2 = await send(
      mut("updateTask", { id: t, version: "1", title: "Gas supplier: 3 cylinders", owner: "Bola", priority: "normal", status: "open" }, { offline: true, base: { version: 1, values: { title: "Gas supplier", owner: "Bola", status: "open", priority: "normal" } } })
    );
    expect(r2.body.outcome).toBe("ok");
    const row = (await one<{ title: string; status: string }>(`select title, status from tasks where id = $1`, [t]))!;
    expect(row).toEqual({ title: "Gas supplier: 3 cylinders", status: "in_progress" });
    expect((await conflictLog()).some((c) => /Merged automatically/.test(c.summary))).toBe(true);
  });

  it("same field: the server's value is kept, the late person chooses, and the choice is logged", async () => {
    at(lagos("09:00"));
    const { lead, md } = await team();
    const b = await makeBrief(D, { sent: true });
    const item = await makeItem(b, { kind: "meeting", title: "Bank", extra: { start_time: "14:00", duration_min: 30 } });
    // The MD moves it to 2:45 pm…
    useDevice(md);
    expect((await send(mut("mdMoveItem", { kind: "meeting", id: item, to: `${D}T14:45` }, { person: "boss", base: { values: { date: D, time: "14:00" } } }))).body.outcome).toBe("ok");
    // …while the lead EA, offline, had moved it to 3:00 pm from 2:00 pm.
    useDevice(lead);
    const r = await send(mut("eaMoveItem", { kind: "meeting", id: item, to: `${D}T15:00` }, { offline: true, base: { values: { date: D, time: "14:00" } } }));
    expect(r.body.outcome).toBe("conflict");
    expect(r.body.conflict.message).toMatch(/MD moved this to .*2:45.*while you were offline/);
    expect(r.body.conflict.keepLabel).toMatch(/Keep .*2:45/);
    expect(r.body.conflict.useLabel).toMatch(/Use your .*3:00/);
    expect((await one<{ t: string }>(`select to_char(start_time, 'HH24:MI') as t from brief_items where id = $1`, [item]))!.t).toBe("14:45");
    // "Use your 3:00 pm"
    const retry = r.body.conflict.retry;
    const r2 = await send(mut(retry.op, retry.fields, { base: retry.base }));
    expect(r2.body.outcome).toBe("ok");
    expect((await one<{ t: string }>(`select to_char(start_time, 'HH24:MI') as t from brief_items where id = $1`, [item]))!.t).toBe("15:00");
    const log = (await conflictLog()).map((c) => c.summary);
    expect(log.some((s) => /Conflict on “Bank”/.test(s))).toBe(true);
    expect(log.some((s) => /^Resolved/.test(s))).toBe(true);
  });

  it("the MD's answer wins over the EA clearing it offline", async () => {
    at(lagos("09:00"));
    const { lead, md } = await team();
    const b = await makeBrief(D, { sent: true });
    const item = await makeItem(b, { kind: "decision", title: "Approve new menu" });
    useDevice(md);
    expect((await send(mut("respond", { id: item, response: "approve" }, { person: "boss" }))).body.outcome).toBe("ok");
    useDevice(lead);
    const r = await send(mut("clearResponse", { id: item }, { offline: true, base: { values: { response: "", responded_at: "" } } }));
    expect(r.body.outcome).toBe("conflict");
    expect(r.body.conflict.message).toMatch(/MD answered/);
    expect((await one<{ response: string }>(`select response from brief_items where id = $1`, [item]))!.response).toBe("approve");
  });

  it("edited offline but deleted meanwhile: says so and offers to re-create it", async () => {
    at(lagos("09:00"));
    await signIn("master-ea-pass");
    const t = await makeTask({ title: "Order napkins", owner: "Amina", created_by: "ea" });
    expect((await ea.deleteTask(fd({ id: t }))).ok).toBe(true);
    const r = await send(mut("setTaskStatus", { id: t, status: "done" }, { offline: true, base: { values: { status: "open" } } }));
    expect(r.body.outcome).toBe("gone");
    expect(r.body.message).toMatch(/Order napkins.*deleted/);
    expect(r.body.recreate.op).toBe("addTask");
    const again = await send(mut(r.body.recreate.op, r.body.recreate.fields));
    expect(again.body.outcome).toBe("ok");
    expect((await one<{ owner: string }>(`select owner from tasks where title = 'Order napkins'`))!.owner).toBe("Amina");
  });
});

describe("time-sensitive changes", () => {
  it("a Remind MD more than 15 minutes late asks first; sent once confirmed", async () => {
    at(lagos("10:00"));
    await team();
    const b = await makeBrief(D, { sent: true });
    const item = await makeItem(b, { kind: "meeting", title: "Landlord", extra: { start_time: "11:00", duration_min: 30 } });
    useDevice((await signIn("master-ea-pass")));
    const m = mut("pingMd", { kind: "meeting", id: item, message: "gentle" }, { made_at: lagos("09:35"), offline: true });
    const r = await send(m);
    expect(r.body).toMatchObject({ outcome: "confirm", minutesLate: 25 });
    expect(r.body.message).toBe("This reminder is 25 minutes late. Still send it?");
    expect((await sql(`select id from pings`)).length).toBe(0);
    const yes = await send({ ...m, confirm_late: true });
    expect(yes.body.outcome).toBe("ok");
    expect((await sql(`select id from pings`)).length).toBe(1);
  });

  it("a Remind MD for a meeting that has ended is not sent", async () => {
    at(lagos("12:00"));
    await signIn("master-ea-pass");
    const b = await makeBrief(D, { sent: true });
    const item = await makeItem(b, { kind: "meeting", title: "Landlord", extra: { start_time: "11:00", duration_min: 30 } });
    const r = await send(mut("pingMd", { kind: "meeting", id: item, message: "gentle" }, { made_at: lagos("10:50"), offline: true, confirm_late: true }));
    expect(r.body.outcome).toBe("failed");
    expect(r.body.error).toMatch(/already ended/);
    expect((await sql(`select id from pings`)).length).toBe(0);
  });

  it("a brief queued offline and sent after the MD reminder time says it went out late", async () => {
    at(lagos("10:05"));
    await signIn("master-ea-pass");
    const b = await makeBrief(D);
    await makeItem(b, { kind: "fyi", title: "Sales up" });
    const r = await send(mut("sendBrief", { for_date: D }, { made_at: lagos("08:50"), offline: true }));
    expect(r.body.outcome).toBe("ok");
    expect(r.body.message).toMatch(/went out late, at 10:05 am: after 9:30 am \(you tapped Send at 8:50 am, while offline\)/);
  });

  it("the MD's Change time made offline tells the EAs when it was made", async () => {
    at(lagos("09:40"));
    const { md } = await team();
    const b = await makeBrief(D, { sent: true });
    const item = await makeItem(b, { kind: "meeting", title: "Bank", extra: { start_time: "14:00", duration_min: 30 } });
    pushes().length = 0;
    useDevice(md);
    const r = await send(mut("mdMoveItem", { kind: "meeting", id: item, to: `${D}T15:00` }, { person: "boss", made_at: lagos("09:20"), offline: true, base: { values: { date: D, time: "14:00" } } }));
    expect(r.body.outcome).toBe("ok");
    const toLead = pushes().filter((p) => p.endpoint === "https://push.test/lead").map((p) => p.payload.body);
    expect(toLead.some((t) => /changed offline at 9:20 am\)/.test(t))).toBe(true);
  });
});

// ─── The phone's outbox (the same code runs in the page and the service worker) ───

function server() {
  const calls: Mutation[] = [];
  let mode: "ok" | "down" | "auth" = "ok";
  const ids = new Map<string, string>();
  const fetch = async (_url: string, init: RequestInit) => {
    const m = JSON.parse(String(init.body)) as Mutation;
    calls.push(m);
    if (mode === "down") throw new TypeError("Failed to fetch");
    if (mode === "auth") return { status: 401, json: async () => ({ signedOut: true, wipe: true }) };
    if (!ids.has(m.id)) ids.set(m.id, randomUUID());
    return { status: 200, json: async () => ({ outcome: "ok", id: m.op.startsWith("add") ? ids.get(m.id) : undefined }) };
  };
  return { calls, fetch, set: (v: typeof mode) => (mode = v), ids };
}

describe("the outbox", () => {
  it("keeps changes while offline and sends them once, in order, when back online", async () => {
    const s = server();
    let t = 1_000_000;
    const store = core.memoryStore();
    const box = core.createOutbox({ store, fetch: s.fetch, now: () => t, lockName: `t-${randomUUID()}` });
    s.set("down");
    await box.enqueue({ op: "addTask", fields: { title: "A" }, person: "ea" });
    await box.enqueue({ op: "addTask", fields: { title: "B" }, person: "ea" });
    const off = await box.sync({ person: "ea" });
    expect(off.stop).toBe("network");
    expect(core.waitingCount(await box.list())).toBe(2);
    // "Close and reopen": a new outbox on the same store still has them.
    const reopened = core.createOutbox({ store, fetch: s.fetch, now: () => t, lockName: `t-${randomUUID()}` });
    s.set("ok");
    t += 120_000; // past the back-off
    const on = await reopened.sync({ person: "ea" });
    expect(on.stop).toBe("done");
    const sent = s.calls.filter((c) => c.fields.title);
    const lastTwo = sent.slice(-2).map((c) => c.fields.title);
    expect(lastTwo).toEqual(["A", "B"]);
    expect((await reopened.list()).every((e: Entry) => e.state === "done")).toBe(true);
  });

  it("replaces a temporary id with the real one in later queued changes", async () => {
    const s = server();
    const box = core.createOutbox({ store: core.memoryStore(), fetch: s.fetch, lockName: `t-${randomUUID()}` });
    const add = await box.enqueue({ op: "addTask", fields: { title: "New" }, person: "ea", makesItem: true });
    expect(add.tempId).toMatch(/^tmp-/);
    await box.enqueue({ op: "setTaskStatus", fields: { id: add.tempId!, status: "done" }, person: "ea" });
    await box.sync({ person: "ea" });
    const status = s.calls.find((c) => c.op === "setTaskStatus")!;
    expect(status.fields.id).toBe(s.ids.get(add.id));
  });

  it("discarding an unsaved add also discards the changes that depend on it", async () => {
    const s = server();
    s.set("down");
    const box = core.createOutbox({ store: core.memoryStore(), fetch: s.fetch, lockName: `t-${randomUUID()}` });
    const add = await box.enqueue({ op: "addTask", fields: { title: "New" }, person: "ea", makesItem: true });
    await box.enqueue({ op: "setTaskStatus", fields: { id: add.tempId!, status: "done" }, person: "ea" });
    await box.discard(add.id);
    expect(await box.list()).toHaveLength(0);
  });

  it("a signed-out answer stops sending and asks the phone to wipe", async () => {
    const s = server();
    s.set("auth");
    const box = core.createOutbox({ store: core.memoryStore(), fetch: s.fetch, lockName: `t-${randomUUID()}` });
    await box.enqueue({ op: "addTask", fields: { title: "A" }, person: "ea" });
    await box.enqueue({ op: "addTask", fields: { title: "B" }, person: "ea" });
    const r = await box.sync({ person: "ea" });
    expect(r).toMatchObject({ stop: "auth", wipe: true });
    expect(s.calls).toHaveLength(1); // B was never sent
  });

  it("a different person signing in on the phone wipes the previous person's saved data and outbox", async () => {
    const store = core.memoryStore();
    await core.adoptPerson(store, "ea");
    const box = core.createOutbox({ store, fetch: server().fetch, lockName: `t-${randomUUID()}` });
    server().set("down");
    await box.enqueue({ op: "addTask", fields: { title: "Lead's change" }, person: "ea" });
    expect(await core.adoptPerson(store, "boss")).toBe(true);
    expect(await store.listOutbox()).toHaveLength(0);
  });

  it("storage full: the change is refused cleanly, not lost silently", async () => {
    const store = core.memoryStore();
    const quota = new Error("full");
    quota.name = "QuotaExceededError";
    store.failWrites = quota;
    const box = core.createOutbox({ store, fetch: server().fetch, lockName: `t-${randomUUID()}` });
    await expect(box.enqueue({ op: "addTask", fields: { title: "A" }, person: "ea" })).rejects.toThrow();
    expect(core.isQuota(quota)).toBe(true);
  });
});

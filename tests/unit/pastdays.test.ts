import { beforeEach, describe, expect, it } from "vitest";
import { at, expectRedirect, fd, makeBrief, makeItem, makeTask, one, resetDb, sql, useDevice, currentDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import { changeAnswer, respond } from "@/app/boss/actions";
import { getDay, listPastDays, searchPastDays } from "@/lib/pastdays";
import { pastDayLabel, todayLocal } from "@/lib/dates";

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

beforeEach(resetDb);

describe("Lagos date boundaries", () => {
  it("at 00:30 Lagos (23:30 UTC the day before) yesterday is the right day", () => {
    at("2026-12-19T23:30:00Z");
    expect(todayLocal()).toBe("2026-12-20");
    expect(pastDayLabel("2026-12-19")).toBe("Yesterday · Sat 19 Dec");
    expect(pastDayLabel("2026-12-18")).toBe("Fri 18 Dec");
  });
  it("at 23:30 Lagos it is still the same day", () => {
    at("2026-12-19T22:30:00Z");
    expect(todayLocal()).toBe("2026-12-19");
    expect(pastDayLabel("2026-12-18")).toBe("Yesterday · Fri 18 Dec");
  });
  it("over New Year and 29 February", () => {
    expect(pastDayLabel("2026-12-31", "2027-01-01")).toBe("Yesterday · Thu 31 Dec");
    expect(pastDayLabel("2026-12-30", "2027-01-01")).toBe("Wed 30 Dec 2026");
    expect(pastDayLabel("2028-02-29", "2028-03-01")).toBe("Yesterday · Tue 29 Feb");
  });
  it("lists yesterday (and not today) at 00:30 Lagos", async () => {
    await makeBrief("2026-12-19", { sent: true });
    await makeBrief("2026-12-20", { sent: "2026-12-19T23:20:00Z" });
    at("2026-12-19T23:30:00Z");
    const { days } = await listPastDays();
    expect(days.map((d) => d.date)).toEqual(["2026-12-19"]);
  });
  it("puts a follow-up closed at 23:59 Lagos on that day, and one closed at 00:01 on the next", async () => {
    await makeBrief("2026-12-18", { sent: true });
    await makeBrief("2026-12-19", { sent: true });
    await makeTask({ title: "Late", status: "done", done_at: "2026-12-18T22:59:00Z" }); // 23:59 Lagos on the 18th
    await makeTask({ title: "Early", status: "done", done_at: "2026-12-18T23:01:00Z" }); // 00:01 Lagos on the 19th
    const { days } = await listPastDays({ today: "2026-12-20" });
    expect(days.find((d) => d.date === "2026-12-18")!.closed.map((t) => t.title)).toEqual(["Late"]);
    expect(days.find((d) => d.date === "2026-12-19")!.closed.map((t) => t.title)).toEqual(["Early"]);
  });
});

describe("Past days list", () => {
  it("shows only sent days before today, newest first, with answers and meetings", async () => {
    const b17 = await makeBrief("2026-12-17", { sent: true });
    await makeBrief("2026-12-18"); // never sent: skipped
    const b19 = await makeBrief("2026-12-19", { sent: true });
    const b20 = await makeBrief("2026-12-20", { sent: true }); // today: not a past day
    await makeItem(b17, { title: "Buy freezer", response: "approve" });
    await makeItem(b19, { title: "Hire chef", response: "discuss", response_note: "After prayers" });
    await makeItem(b19, { title: "Board meeting", kind: "meeting", time_label: "10:00" });
    await makeItem(b20, { title: "Today thing" });
    const { days } = await listPastDays({ today: "2026-12-20" });
    expect(days.map((d) => d.date)).toEqual(["2026-12-19", "2026-12-17"]);
    expect(days[0].items.map((i) => i.title)).toEqual(["Hire chef", "Board meeting"]);
    expect(days[0].items[0].response_note).toBe("After prayers");
  });

  it("pages through 30 days at a time with Load older", async () => {
    for (const d of ["2026-12-19", "2026-11-25", "2026-11-19", "2026-10-01"]) await makeBrief(d, { sent: true });
    const p1 = await listPastDays({ today: "2026-12-20" });
    expect(p1.days.map((d) => d.date)).toEqual(["2026-12-19", "2026-11-25"]);
    expect(p1.from).toBe("2026-11-20");
    expect(p1.hasOlder).toBe(true);
    const p2 = await listPastDays({ today: "2026-12-20", before: p1.from });
    expect(p2.days.map((d) => d.date)).toEqual(["2026-11-19"]);
    expect(p2.hasOlder).toBe(true);
    const p3 = await listPastDays({ today: "2026-12-20", before: p2.from });
    expect(p3.days.map((d) => d.date)).toEqual(["2026-10-01"]);
    expect(p3.hasOlder).toBe(false);
  });

  it("only links a summary that was actually sent", async () => {
    await makeBrief("2026-12-18", { sent: true });
    await makeBrief("2026-12-19", { sent: true });
    await sql(`insert into day_summaries (summary_date, body, sent_at) values ('2026-12-18', 'S1', now()), ('2026-12-19', 'draft', null)`);
    const { days } = await listPastDays({ today: "2026-12-20" });
    expect(days.find((d) => d.date === "2026-12-18")!.summarySent).toBe(true);
    expect(days.find((d) => d.date === "2026-12-19")!.summarySent).toBe(false);
  });
});

describe("Search", () => {
  beforeEach(async () => {
    const b = await makeBrief("2026-12-18", { sent: true });
    await makeItem(b, { title: "Central generator", detail: "Diesel 50% up" });
    await makeItem(b, { title: "Supplier", response: "discuss", response_note: "Call Chris first" });
    const unsent = await makeBrief("2026-12-19");
    await makeItem(unsent, { title: "Central secret draft" });
    const today = await makeBrief("2026-12-20", { sent: true });
    await makeItem(today, { title: "Central today" });
  });
  it("finds titles, details and their notes, ignoring case", async () => {
    expect((await searchPastDays("central", { today: "2026-12-20" })).flatMap((h) => h.items.map((i) => i.title))).toEqual(["Central generator"]);
    expect((await searchPastDays("DIESEL", { today: "2026-12-20" }))[0].items[0].title).toBe("Central generator");
    expect((await searchPastDays("chris", { today: "2026-12-20" }))[0].items[0].title).toBe("Supplier");
  });
  it("treats % and _ as plain text, not wildcards", async () => {
    expect((await searchPastDays("50%", { today: "2026-12-20" })).length).toBe(1);
    expect((await searchPastDays("5_%", { today: "2026-12-20" })).length).toBe(0);
    expect((await searchPastDays('"),or(', { today: "2026-12-20" })).length).toBe(0);
  });
  it("never finds unsent plans or today", async () => {
    const titles = (await searchPastDays("central", { today: "2026-12-20" })).flatMap((h) => h.items.map((i) => i.title));
    expect(titles).not.toContain("Central secret draft");
    expect(titles).not.toContain("Central today");
  });
});

describe("Full day for the MD", () => {
  it("is null for unsent days, today and the future", async () => {
    await makeBrief("2026-12-18");
    await makeBrief("2026-12-20", { sent: true });
    expect(await getDay("2026-12-18", "boss", { today: "2026-12-20" })).toBeNull();
    expect(await getDay("2026-12-20", "boss", { today: "2026-12-20" })).toBeNull();
    expect(await getDay("2026-12-25", "boss", { today: "2026-12-20" })).toBeNull();
    expect(await getDay("2026-12-18", "ea", { today: "2026-12-20" })).not.toBeNull(); // the EA still sees it in History
  });
  it("hides an unsent end-of-day summary from the MD", async () => {
    await makeBrief("2026-12-18", { sent: true });
    await sql(`insert into day_summaries (summary_date, body) values ('2026-12-18', 'draft only')`);
    expect((await getDay("2026-12-18", "boss", { today: "2026-12-20" }))!.summary).toBeNull();
    expect((await getDay("2026-12-18", "ea", { today: "2026-12-20" }))!.summary?.body).toBe("draft only");
  });
});

describe("Past days are read-only for the MD, even when calling actions directly", () => {
  it("refuses Approve and Change answer on yesterday's plan", async () => {
    at("2026-12-20T09:00:00Z");
    const y = await makeBrief("2026-12-19", { sent: true });
    const open = await makeItem(y, { title: "Old decision" });
    const answered = await makeItem(y, { title: "Old answered", response: "approve" });
    await signIn("starting-md-pass");
    const r1 = await respond(null, fd({ id: open, response: "approve" }));
    expect(r1.ok).toBe(false);
    expect(r1.message).toMatch(/ask your EA/);
    const r2 = await changeAnswer(null, fd({ id: answered }));
    expect(r2.ok).toBe(false);
    const r3 = await respond(null, fd({ id: answered, response: "delegate", delegate_to: "Chris" }));
    expect(r3.ok).toBe(false);
    const rows = await sql<{ title: string; response: string | null }>(`select title, response from brief_items order by title`);
    expect(rows).toEqual([
      { title: "Old answered", response: "approve" },
      { title: "Old decision", response: null },
    ]);
    expect((await one<{ n: number }>(`select count(*)::int n from tasks`))!.n).toBe(0);
  });

  it("refuses answers on an unsent plan, but accepts today's sent plan", async () => {
    at("2026-12-20T09:00:00Z");
    const t = await makeBrief("2026-12-20");
    const item = await makeItem(t, { title: "Today" });
    await signIn("starting-md-pass");
    expect((await respond(null, fd({ id: item, response: "approve" }))).ok).toBe(false);
    await sql(`update briefs set sent_at = now()`);
    expect((await respond(null, fd({ id: item, response: "approve" }))).ok).toBe(true);
  });

  it("an EA can't use the MD's actions, and nobody signed out can", async () => {
    at("2026-12-20T09:00:00Z");
    const t = await makeBrief("2026-12-20", { sent: true });
    const item = await makeItem(t, { title: "Today" });
    await signIn("master-ea-pass");
    await expectRedirect(respond(null, fd({ id: item, response: "approve" })), "/login");
    useDevice(undefined);
    await expectRedirect(changeAnswer(null, fd({ id: item })), "/login");
    expect((await one(`select response from brief_items`))!.response).toBeNull();
  });
});

describe("Changing answers quickly (Approve › Delegate › Discuss)", () => {
  it("creates and removes the delegated follow-up correctly, with no duplicates", async () => {
    at("2026-12-20T09:00:00Z");
    const t = await makeBrief("2026-12-20", { sent: true });
    const item = await makeItem(t, { title: "Fix the cold room", detail: "Harbour" });
    await signIn("starting-md-pass");
    expect((await respond(null, fd({ id: item, response: "approve" }))).ok).toBe(true);
    expect((await respond(null, fd({ id: item, response: "delegate", delegate_to: "Chris" }))).ok).toBe(true);
    let tasks = await sql<{ owner: string; source: string; detail: string }>(`select owner, source, detail from tasks`);
    expect(tasks).toEqual([{ owner: "Chris", source: "Delegated by MD", detail: "Harbour" }]);
    // Double tap / two phones at once: still one follow-up.
    await Promise.all([
      respond(null, fd({ id: item, response: "delegate", delegate_to: "Bola" })),
      respond(null, fd({ id: item, response: "delegate", delegate_to: "Bola" })),
    ]);
    tasks = await sql(`select owner from tasks`);
    expect(tasks).toEqual([{ owner: "Bola" }]);
    expect((await respond(null, fd({ id: item, response: "discuss", note: "Let's talk" }))).ok).toBe(true);
    expect(await sql(`select id from tasks`)).toEqual([]);
    const row = await one(`select response, response_note, delegate_to, follow_up_task_id from brief_items`);
    expect(row).toEqual({ response: "discuss", response_note: "Let's talk", delegate_to: null, follow_up_task_id: null });
  });

  it("keeps a delegated follow-up that someone already started on", async () => {
    at("2026-12-20T09:00:00Z");
    const t = await makeBrief("2026-12-20", { sent: true });
    const item = await makeItem(t, { title: "Cold room" });
    await signIn("starting-md-pass");
    await respond(null, fd({ id: item, response: "delegate", delegate_to: "Chris" }));
    await sql(`update tasks set status = 'in_progress'`);
    await changeAnswer(null, fd({ id: item }));
    expect(await sql(`select status from tasks`)).toEqual([{ status: "in_progress" }]);
  });
});

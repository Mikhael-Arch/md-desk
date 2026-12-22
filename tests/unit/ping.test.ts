// "Remind MD" pings, quick rescheduling, and reminders at the new time.
// Time is frozen with at(...) so every Lagos time below is exact. Lagos = UTC+1.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { at, currentDevice, errorPushTo, expectRedirect, failPushTo, fd, makeBrief, makeItem, makeTask, one, pushes, resetDb, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import * as access from "@/app/ea/access/actions";
import * as ea from "@/app/ea/actions";
import * as boss from "@/app/boss/actions";
import { eaMoveItem, pingMd } from "@/app/ea/ping-actions";
import { runReminderCheck } from "@/app/ea/status/actions";
import { undoDelete } from "@/app/ea/undo-actions";
import { POST as tickRoute } from "@/app/api/reminders/tick/route";
import { GET as itemRoute } from "@/app/api/calendar/item/route";
import { GET as feedRoute } from "@/app/api/calendar/[file]/route";
import { ensureFeed } from "@/lib/calendar";
import { getBrief } from "@/lib/data";
import { reminderCheck } from "@/lib/health";
import { describeMove } from "@/lib/moves";
import { clip, pingMessage, pingPush } from "@/lib/ping-text";
import { reminderText } from "@/lib/reminders";
import { diffLabel, localParts, parseTarget, quickDateOptions, quickTimeOptions, roundTo5, whenLabel } from "@/lib/reschedule";

const D = "2027-03-10"; // a Wednesday; every test below happens on this Lagos day unless it says otherwise
const NEXT = "2027-03-11";
const PREV = "2027-03-09";
const ORIGIN = "https://md-desk.example";
const SECRET = "Bearer cron-test-secret-0123456789abcdefgh";
const lagos = (hhmm: string, date = D) => new Date(`${date}T${hhmm}:00+01:00`).toISOString();
const SEG = new Intl.Segmenter("en", { granularity: "grapheme" });
const graphemes = (s: string) => Array.from(SEG.segment(s)).length;

beforeEach(resetDb);

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

/** Lead EA, co-EA "Chris" and the MD, each signed in on a phone with notifications on. */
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
const to = (who: "md" | "lead" | "chris") => pushes().filter((p) => p.endpoint === `https://push.test/${who}`).map((p) => p.payload);

async function meeting(title = "Supplier meeting", start = "14:00", opts: { date?: string; sent?: boolean; by?: string; member?: string } = {}) {
  const b = await makeBrief(opts.date ?? D, { sent: opts.sent ?? true });
  return makeItem(b, {
    kind: "meeting",
    title,
    extra: { start_time: start, duration_min: 30, location: "HQ", created_by: opts.by ?? "ea", created_by_member: opts.member ?? null },
  });
}

const reminders = (id: string, status = "pending") =>
  sql<{ recipient: string; recipient_member: string | null; send_at: string; body: string; title: string; url: string }>(
    `select recipient, recipient_member, to_char(send_at at time zone 'Africa/Lagos', 'HH24:MI') as send_at, body, title, url
     from scheduled_notifications where item_id = $1 and status = $2 order by send_at, recipient`,
    [id, status]
  );
const tick = () => tickRoute(new Request(`${ORIGIN}/api/reminders/tick`, { method: "POST", headers: { authorization: SECRET } }));

// ─────────────────────────────────────────────────────────────────────────────

describe("the change-time choices show the real resulting time", () => {
  it("adds to the scheduled time when it's still ahead", () => {
    const r = quickTimeOptions({ date: D, time: "14:00" }, new Date(lagos("12:00")));
    expect(r.base).toBe("scheduled");
    expect(r.options.map((o) => o.label)).toEqual(["+15 min (2:15 pm)", "+30 min (2:30 pm)", "+45 min (2:45 pm)", "+1 hour (3:00 pm)"]);
    expect(r.options[1].value).toBe(`${D}T14:30`);
  });

  it("adds to the current time when the meeting has passed, rounded to the nearest 5 minutes", () => {
    const r = quickTimeOptions({ date: D, time: "14:00" }, new Date(lagos("14:07")));
    expect(r.base).toBe("now");
    expect(r.options.map((o) => o.result)).toEqual(["2:20 pm", "2:35 pm", "2:50 pm", "3:05 pm"]); // 2:22 → 2:20, 2:37 → 2:35 …
    // Exactly half way rounds up: 14:07:30 + 15 = 14:22:30 → 2:25 pm.
    expect(quickTimeOptions({ date: D, time: "14:00" }, new Date(new Date(lagos("14:07")).getTime() + 30_000)).options[0].result).toBe("2:25 pm");
    // A scheduled time that isn't on a 5-minute mark is rounded too: 2:03 + 15 = 2:18 → 2:20 pm.
    expect(quickTimeOptions({ date: D, time: "14:03" }, new Date(lagos("12:00"))).options[0].result).toBe("2:20 pm");
    expect(roundTo5(new Date(lagos("10:02"))).toISOString()).toBe(lagos("10:00"));
  });

  it("is right around noon", () => {
    expect(quickTimeOptions({ date: D, time: "11:50" }, new Date(lagos("09:00"))).options.map((o) => o.result)).toEqual([
      "12:05 pm",
      "12:20 pm",
      "12:35 pm",
      "12:50 pm",
    ]);
    expect(quickTimeOptions({ date: D, time: "11:45" }, new Date(lagos("09:00"))).options[0].result).toBe("12:00 pm");
    expect(quickTimeOptions({ date: D, time: "11:00" }, new Date(lagos("09:00"))).options[3].result).toBe("12:00 pm");
  });

  it("is right around Lagos midnight (and Lagos is not UTC)", () => {
    // Follow-up at 11:50 pm: the choices go into tomorrow and say so.
    const f = quickTimeOptions({ date: D, time: "23:50" }, new Date(lagos("23:00")));
    expect(f.options.map((o) => o.label)).toEqual([
      "+15 min (12:05 am tomorrow)",
      "+30 min (12:20 am tomorrow)",
      "+45 min (12:35 am tomorrow)",
      "+1 hour (12:50 am tomorrow)",
    ]);
    expect(f.options[0].value).toBe(`${NEXT}T00:05`);
    // A meeting stays on its own day: choices after midnight are left out.
    const m = quickTimeOptions({ date: D, time: "23:30" }, new Date(lagos("22:00")), { sameDayOnly: true });
    expect(m.options.map((o) => o.result)).toEqual(["11:45 pm"]);
    expect(m.leftOut).toBe(3);
    // 00:20 in Lagos is still 23:20 the day before in UTC: "today" must be the Lagos day.
    const now = new Date(`${D}T23:20:00Z`); // = 00:20 on NEXT in Lagos
    expect(localParts(now)).toEqual({ date: NEXT, time: "00:20" });
    expect(quickTimeOptions({ date: NEXT, time: null }, now).options[0].label).toBe("+15 min (12:35 am)");
    expect(quickDateOptions({ date: null }, now).map((o) => o.label)).toEqual(["+1 day (tomorrow)", "+2 days (Sat 13 Mar)", "+1 week (Thu 18 Mar)"]);
  });

  it("all-day follow-ups move by days, counted from the due date (or today if it has passed)", () => {
    expect(quickDateOptions({ date: "2027-03-15" }, new Date(lagos("10:00"))).map((o) => o.value)).toEqual(["2027-03-16", "2027-03-17", "2027-03-22"]);
    expect(quickDateOptions({ date: PREV }, new Date(lagos("10:00")))[0]).toMatchObject({ value: NEXT, result: "tomorrow" });
  });

  it("reads what the buttons send, and nothing else", () => {
    expect(parseTarget(`${D}T14:45`)).toEqual({ date: D, time: "14:45" });
    expect(parseTarget(D)).toEqual({ date: D, time: null });
    for (const bad of ["", "2027-02-30T10:00", `${D}T24:00`, `${D}T10:60`, `${D} 10:00`, "tomorrow", `${D}T10:00'; drop table tasks;--`]) {
      expect(parseTarget(bad)).toBeNull();
    }
    expect(whenLabel(D, "00:05", D)).toBe("12:05 am");
    expect(whenLabel(D, "12:00", D)).toBe("12:00 pm");
    expect(diffLabel(45)).toBe("+45 min");
    expect(diffLabel(60)).toBe("+1 hr");
    expect(diffLabel(75)).toBe("+1 hr 15 min");
    expect(diffLabel(-30)).toBe("−30 min");
    expect(describeMove({ from_date: D, from_time: "14:00:00", to_date: D, to_time: "14:45:00" }, D).arrow).toBe("2:00 pm › 2:45 pm (+45 min)");
    expect(describeMove({ from_date: D, from_time: null, from_label: "after Jumat", to_date: D, to_time: "14:45" }, D).arrow).toBe("after Jumat › 2:45 pm");
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("the MD changes a meeting's time", () => {
  it("+45 applies at once: same length, original kept, history written, both EAs told, calendar moves the same event", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    useDevice(t.md);
    const before = await (await itemRoute(new Request(`${ORIGIN}/api/calendar/item?kind=meeting&id=${id}`))).text();
    expect(before).toContain("DTSTART:20270310T130000Z");
    expect(before).toContain("SEQUENCE:1");

    const r = await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:45`, note: "Still with the bank", client_key: "k1" }));
    expect(r).toEqual({ ok: true, message: "Moved to 2:45 pm. Your EAs have been told." });

    expect(
      await one(
        `select to_char(start_time, 'HH24:MI') as start, duration_min, to_char(original_start_time, 'HH24:MI') as original, moved_by, version, updated_by
         from brief_items where id = $1`,
        [id]
      )
    ).toEqual({ start: "14:45", duration_min: 30, original: "14:00", moved_by: "boss", version: 2, updated_by: "boss" });
    expect(
      await sql(`select item_kind, to_char(from_time, 'HH24:MI') as f, to_char(to_time, 'HH24:MI') as t, to_date::text as d, note, changed_by from time_changes`)
    ).toEqual([{ item_kind: "meeting", f: "14:00", t: "14:45", d: D, note: "Still with the bank", changed_by: "boss" }]);

    const expected = {
      title: "MD moved “Supplier meeting”",
      body: "2:00 pm › 2:45 pm (+45 min). Note: Still with the bank. Please tell anyone else involved.",
      url: `/ea#item-${id}`,
    };
    expect(to("lead")).toEqual([expect.objectContaining(expected)]);
    expect(to("chris")).toEqual([expect.objectContaining(expected)]);
    expect(to("md")).toEqual([]);

    // 2:00–2:30 moved to 2:45 is now 2:45–3:15, same calendar event (UID), higher SEQUENCE.
    const after = await (await itemRoute(new Request(`${ORIGIN}/api/calendar/item?kind=meeting&id=${id}`))).text();
    expect(after).toContain(`UID:meeting-${id}@md-desk`);
    expect(after).toContain("DTSTART:20270310T134500Z");
    expect(after).toContain("DTEND:20270310T141500Z");
    expect(after).toContain("SEQUENCE:2");
    // …and on their calendar link.
    const feed = await ensureFeed("boss");
    const ics = await (await feedRoute(new Request(`${ORIGIN}/api/calendar/${feed.token}.ics`), { params: Promise.resolve({ file: `${feed.token}.ics` }) })).text();
    expect(ics.match(new RegExp(`UID:meeting-${id}@md-desk`, "g"))).toHaveLength(1);
    expect(ics).toContain("DTSTART:20270310T134500Z");
  });

  it("the day's order follows the new time, and a second change keeps the first original time", async () => {
    at(lagos("12:00"));
    const t = await team();
    const a = await meeting("A meeting", "14:00");
    const b = (await one<{ brief_id: string }>(`select brief_id from brief_items where id = $1`, [a]))!.brief_id;
    await makeItem(b, { kind: "meeting", title: "B meeting", extra: { start_time: "14:30" } });
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id: a, to: `${D}T15:00`, client_key: "m1" }));
    expect((await getBrief(D)).items.map((i) => i.title)).toEqual(["B meeting", "A meeting"]);
    useDevice(t.lead);
    expect(await eaMoveItem(fd({ kind: "meeting", id: a, to_date: D, to_time: "15:30", client_key: "m2" }))).toMatchObject({ ok: true });
    expect(await one(`select to_char(original_start_time, 'HH24:MI') as o, to_char(start_time, 'HH24:MI') as s, version from brief_items where id = $1`, [a])).toEqual({
      o: "14:00",
      s: "15:30",
      version: 3,
    });
    expect((await sql(`select changed_by from time_changes order by created_at`)).map((r) => r.changed_by)).toEqual(["boss", "ea"]);
  });

  it("a double tap moves once and notifies once", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    useDevice(t.md);
    const f = () => boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:30`, client_key: "same-tap" }));
    const [r1, r2] = await Promise.all([f(), f()]);
    expect([r1, r2].every((r) => r.ok)).toBe(true);
    expect(await one(`select count(*)::int as n from time_changes`)).toEqual({ n: 1 });
    expect(to("lead")).toHaveLength(1);
    expect((await one<{ version: number }>(`select version from brief_items where id = $1`, [id]))!.version).toBe(2);
    // Tapping the same time again later (new tap) changes nothing.
    expect(await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:30`, client_key: "later" }))).toEqual({ ok: true, message: "It's already at 2:30 pm." });
  });
});

describe("who may change times", () => {
  it("the MD: today's and future items they can see, never past days, never into the past", async () => {
    at(lagos("12:00"));
    const t = await team();
    const past = await meeting("Yesterday's meeting", "14:00", { date: PREV });
    const unsent = await meeting("Unsent meeting", "15:00", { date: NEXT, sent: false });
    const today = await meeting("Today's meeting", "16:00");
    const internal = await makeTask({ title: "SECRET internal", due_date: NEXT, on_md_calendar: false });
    const overdue = await makeTask({ title: "Overdue", due_date: PREV });
    const done = await makeTask({ title: "Done one", due_date: NEXT, status: "done" });
    const future = await makeTask({ title: "Call the bank", due_date: NEXT, due_time: "10:00" });
    useDevice(t.md);
    const m = (kind: string, id: string, target: string) => boss.mdMoveItem(fd({ kind, id, to: target, client_key: `${id}${target}` }));

    expect(await m("meeting", past, `${D}T15:00`)).toEqual({ ok: false, error: expect.stringContaining("day that has passed") });
    expect(await m("meeting", past, `${PREV}T15:00`)).toEqual({ ok: false, error: expect.stringContaining("day that has passed") });
    expect(await m("meeting", unsent, `${NEXT}T16:00`)).toEqual({ ok: false, error: expect.stringContaining("isn't on the plan") });
    expect(await m("followup", internal, `${NEXT}T10:00`)).toEqual({ ok: false, error: expect.stringContaining("isn't on the plan") });
    expect(await m("followup", overdue, `${NEXT}T10:00`)).toEqual({ ok: false, error: expect.stringContaining("day that has passed") });
    expect(await m("followup", done, `${NEXT}T10:00`)).toEqual({ ok: false, error: "This follow-up is already done." });
    expect(await m("meeting", today, `${D}T11:00`)).toEqual({ ok: false, error: expect.stringContaining("already passed") });
    expect(await m("meeting", today, `${NEXT}T09:00`)).toEqual({ ok: false, error: expect.stringContaining("within its own day") });
    expect(await m("meeting", today, "nonsense")).toEqual({ ok: false, error: "Please pick a time." });
    expect(await one(`select count(*)::int as n from time_changes`)).toEqual({ n: 0 });
    expect(pushes()).toEqual([]);

    expect(await m("meeting", today, `${D}T16:30`)).toMatchObject({ ok: true });
    expect(await m("followup", future, `${NEXT}T10:30`)).toMatchObject({ ok: true });
  });

  it("the co-EA can change any item's time: the MD and the lead EA are told", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    useDevice(t.co);
    const r = await eaMoveItem(fd({ kind: "meeting", id, to: `${D}T14:30`, note: "Supplier is stuck in traffic", client_key: "c1" }));
    expect(r).toEqual({ ok: true, message: "Moved to 2:30 pm. The MD has been told." });
    expect(to("md")).toEqual([
      expect.objectContaining({ title: "Time changed: Supplier meeting", body: "Now 2:30 pm (was 2:00 pm). Note: Supplier is stuck in traffic.", url: `/boss/item/meeting/${id}` }),
    ]);
    expect(to("lead")).toEqual([expect.objectContaining({ title: "Chris moved “Supplier meeting”", body: expect.stringContaining("2:00 pm › 2:30 pm (+30 min)") })]);
    expect(to("chris")).toEqual([]);
    expect(await one(`select actor_name, action, notified_at is not null as quiet from team_activity`)).toEqual({ actor_name: "Chris", action: "moved", quiet: true });
    // The lead EA moving it tells the MD and Chris.
    pushes().length = 0;
    useDevice(t.lead);
    await eaMoveItem(fd({ kind: "meeting", id, to: `${D}T15:00`, client_key: "l1" }));
    expect(to("md")).toHaveLength(1);
    expect(to("chris")).toEqual([expect.objectContaining({ title: "The lead EA moved “Supplier meeting”" })]);
  });

  it("calls without a sign-in, or by the wrong person, are refused", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    const body = fd({ kind: "meeting", id, to: `${D}T14:30`, message: "ready" });
    useDevice(undefined);
    for (const f of [boss.mdMoveItem, boss.gotIt, boss.markSeen, eaMoveItem, pingMd, runReminderCheck]) await expectRedirect(() => f(body), "/login");
    useDevice(t.lead);
    for (const f of [boss.mdMoveItem, boss.gotIt, boss.markSeen]) await expectRedirect(() => f(body), "/login");
    useDevice(t.md);
    for (const f of [eaMoveItem, pingMd, runReminderCheck]) await expectRedirect(() => f(body), "/login");
    useDevice(t.co);
    await expectRedirect(() => runReminderCheck(), "/login"); // lead EA only
    expect(await one(`select count(*)::int as n from time_changes`)).toEqual({ n: 0 });
    expect(await one(`select count(*)::int as n from pings`)).toEqual({ n: 0 });
  });

  it("follow-ups: the picker changes the due time, or the date for all-day ones", async () => {
    at(lagos("12:00"));
    const t = await team();
    const timed = await makeTask({ title: "Call the bank", due_date: D, due_time: "16:00" });
    const allDay = await makeTask({ title: "Sign the lease", due_date: D });
    useDevice(t.md);
    expect(await boss.mdMoveItem(fd({ kind: "followup", id: timed, to: `${D}T16:30`, client_key: "f1" }))).toMatchObject({ ok: true });
    expect(await boss.mdMoveItem(fd({ kind: "followup", id: allDay, to: NEXT, client_key: "f2" }))).toEqual({
      ok: true,
      message: "Moved to tomorrow. Your EAs have been told.",
    });
    expect(
      await sql(`select title, due_date::text as d, to_char(due_time, 'HH24:MI') as t, original_due_date::text as od from tasks order by title`)
    ).toEqual([
      { title: "Call the bank", d: D, t: "16:30", od: D },
      { title: "Sign the lease", d: NEXT, t: null, od: D },
    ]);
    expect(to("lead").map((p) => p.body)).toEqual([
      "4:00 pm › 4:30 pm (+30 min). Please tell anyone else involved.",
      "today › tomorrow. Please tell anyone else involved.",
    ]);
    expect(await reminders(timed)).toHaveLength(4); // MD + lead EA, 10 minutes before and at 4:30
    expect(await reminders(allDay)).toHaveLength(0); // no time, no reminders (the calendar alerts still apply)
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("Remind MD", () => {
  it("sends the MD a push straight away, with the title, the time and the message; records who and when", async () => {
    at(lagos("13:30"));
    const t = await team();
    const id = await meeting();
    useDevice(t.lead);
    expect(await pingMd(fd({ kind: "meeting", id, message: "starts_in", client_key: "p1" }))).toEqual({ ok: true, message: "Sent to the MD" });
    const p = (await one<{ id: string; message: string; sent_by: string; delivered: number }>(`select id, message, sent_by, delivered from pings`))!;
    expect(p).toMatchObject({ message: "Your meeting starts in 30 minutes", sent_by: "ea", delivered: 1 });
    expect(to("md")).toEqual([
      { title: "Supplier meeting · 2:00 pm", body: "Your meeting starts in 30 minutes", url: `/boss/item/meeting/${id}?ping=${p.id}`, tag: `ping-${id}`, renotify: true },
    ]);
    expect(to("lead")).toEqual([]);
  });

  it("offers 'starts in' only before the meeting starts, and the other messages", async () => {
    at(lagos("14:01"));
    const t = await team();
    const id = await meeting();
    useDevice(t.lead);
    expect(await pingMd(fd({ kind: "meeting", id, message: "starts_in" }))).toEqual({ ok: false, error: expect.stringContaining("already started") });
    expect(await pingMd(fd({ kind: "meeting", id, message: "gentle", client_key: "g" }))).toMatchObject({ ok: true });
    expect(to("md")[0].body).toBe("Gentle reminder: Supplier meeting at 2:00 pm");
    const item = { kind: "meeting" as const, title: "X", date: D, time: "14:00" };
    expect(pingMessage("ready", item, new Date(lagos("13:59")))).toEqual({ ok: true, text: "Sir, they're ready for you" });
    expect(pingMessage("starts_in", item, new Date(lagos("13:59")))).toEqual({ ok: true, text: "Your meeting starts in 1 minute" });
    expect(pingMessage("starts_in", item, new Date(lagos("13:00")))).toEqual({ ok: true, text: "Your meeting starts in 1 hour" });
    expect(pingMessage("starts_in", item, new Date(lagos("01:00")))).toEqual({ ok: true, text: "Your meeting starts in 13 hours" });
    expect(pingMessage("starts_in", item, new Date(lagos("11:53")))).toEqual({ ok: true, text: "Your meeting starts in 2 hours 7 minutes" });
    expect(pingMessage("starts_in", { ...item, kind: "followup" }, new Date(lagos("13:00")))).toMatchObject({ ok: false });
    expect(pingMessage("custom", item, new Date(), "   ")).toMatchObject({ ok: false });
  });

  it("anti-spam: no second ping on the same item for 3 minutes, by either EA, and it says when", async () => {
    at(lagos("13:30"));
    const t = await team();
    const id = await meeting();
    useDevice(t.lead);
    await pingMd(fd({ kind: "meeting", id, message: "gentle", client_key: "a" }));
    at(new Date(new Date(lagos("13:30")).getTime() + 2 * 60_000 + 59_000).toISOString());
    useDevice(t.co);
    expect(await pingMd(fd({ kind: "meeting", id, message: "ready", client_key: "b" }))).toEqual({
      ok: false,
      error: "The lead EA reminded the MD at 13:30. To avoid too many alerts, you can send another reminder at 13:33.",
    });
    expect(to("md")).toHaveLength(1);
    // A different item isn't affected.
    const other = await makeTask({ title: "Call the bank", due_date: D });
    expect(await pingMd(fd({ kind: "followup", id: other, message: "ready", client_key: "c" }))).toMatchObject({ ok: true });
    at(lagos("13:33"));
    expect(await pingMd(fd({ kind: "meeting", id, message: "ready", client_key: "d" }))).toMatchObject({ ok: true });
    expect(to("md")).toHaveLength(3);
    expect(await one(`select count(*)::int as n from pings where sent_by = 'co_ea'`)).toEqual({ n: 2 });
  });

  it("double taps never send two pings; two EAs tapping at once send one", async () => {
    at(lagos("13:30"));
    const t = await team();
    const id = await meeting();
    useDevice(t.lead);
    const same = () => pingMd(fd({ kind: "meeting", id, message: "ready", client_key: "tap" }));
    const results = await Promise.all([same(), same(), same()]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await one(`select count(*)::int as n from pings`)).toEqual({ n: 1 });
    expect(to("md")).toHaveLength(1);

    const id2 = await makeTask({ title: "Sign the lease", due_date: D });
    const [r1, r2] = await Promise.all([
      pingMd(fd({ kind: "followup", id: id2, message: "ready", client_key: "lead-tap" })),
      pingMd(fd({ kind: "followup", id: id2, message: "ready", client_key: "co-tap" })),
    ]);
    expect([r1.ok, r2.ok].sort()).toEqual([false, true]);
    expect(await one(`select count(*)::int as n from pings where item_id = $1`, [id2])).toEqual({ n: 1 });
  });

  it("warns straight away when the MD's phone can't get notifications", async () => {
    at(lagos("13:30"));
    const t = await team();
    const id = await meeting();
    useDevice(t.lead);
    await sql(`delete from push_subscriptions where role = 'boss'`);
    expect(await pingMd(fd({ kind: "meeting", id, message: "ready" }))).toEqual({ ok: false, error: "MD's phone isn't receiving notifications. Call instead." });
    expect(await one(`select count(*)::int as n from pings`)).toEqual({ n: 0 }); // nothing recorded, so no 3-minute wait

    // Their phone's subscription has expired (the push service says "gone"): same warning, and it's tidied away.
    await sql(`insert into push_subscriptions (role, endpoint, p256dh, auth) values ('boss', 'https://push.test/old-md', 'k', 'a')`);
    failPushTo("https://push.test/old-md");
    expect(await pingMd(fd({ kind: "meeting", id, message: "ready", client_key: "x" }))).toEqual({ ok: false, error: "MD's phone isn't receiving notifications. Call instead." });
    expect(await one(`select delivered from pings`)).toEqual({ delivered: 0 });
    expect(await one(`select count(*)::int as n from push_subscriptions where role = 'boss'`)).toEqual({ n: 0 });
  });

  it("only items the MD can see: sent meetings and follow-ups on their calendar", async () => {
    at(lagos("13:30"));
    const t = await team();
    const unsent = await meeting("Unsent", "15:00", { sent: false });
    const internal = await makeTask({ title: "SECRET", due_date: D, on_md_calendar: false });
    const done = await makeTask({ title: "Done", due_date: D, status: "done" });
    useDevice(t.co);
    expect(await pingMd(fd({ kind: "meeting", id: unsent, message: "ready" }))).toEqual({ ok: false, error: expect.stringContaining("send the brief first") });
    expect(await pingMd(fd({ kind: "followup", id: internal, message: "ready" }))).toEqual({ ok: false, error: expect.stringContaining("internal") });
    expect(await pingMd(fd({ kind: "followup", id: done, message: "ready" }))).toEqual({ ok: false, error: expect.stringContaining("done") });
    expect(await pingMd(fd({ kind: "meeting", id: unsent, message: "nonsense" }))).toEqual({ ok: false, error: "Please choose a message." });
    expect(pushes()).toEqual([]);
  });

  it("the MD opening it shows 'Seen', and 'Got it' tells whoever reminded them", async () => {
    at(lagos("13:30"));
    const t = await team();
    const id = await meeting();
    useDevice(t.co);
    await pingMd(fd({ kind: "meeting", id, message: "ready", client_key: "p" }));
    at(lagos("13:32"));
    useDevice(t.md);
    await boss.markSeen(fd({ kind: "meeting", id }));
    expect(await one(`select to_char(opened_at at time zone 'Africa/Lagos', 'HH24:MI') as o, acknowledged_at from pings`)).toEqual({ o: "13:32", acknowledged_at: null });
    pushes().length = 0;
    expect(await boss.gotIt(fd({ kind: "meeting", id }))).toEqual({ ok: true, message: "Thank you. Your EA can see you've got it." });
    expect(await one(`select acknowledged_at is not null as ack from pings`)).toEqual({ ack: true });
    expect(to("chris")).toEqual([expect.objectContaining({ title: "MD: Got it", body: "Supplier meeting" })]);
    expect(to("lead")).toEqual([]);
    // "Got it" with nothing to acknowledge just goes back.
    expect(await boss.gotIt(fd({ kind: "meeting", id }))).toEqual({ ok: true, message: "OK" });
  });

  it("notification text copes with emoji, long titles and Pidgin", async () => {
    at(lagos("13:30"));
    const t = await team();
    const long = `🍲 Jollof tasting with Chef Ruth 👩🏾‍🍳 ${"and the new suppliers from the north ".repeat(9)}`.slice(0, 300);
    const id = await meeting(long, "14:00");
    useDevice(t.lead);
    const pidgin = "Oga, dem don reach o. Make you come abeg 🙏🏾";
    expect(await pingMd(fd({ kind: "meeting", id, message: "custom", note: pidgin, client_key: "pid" }))).toMatchObject({ ok: true });
    const push = to("md")[0];
    expect(push.body).toBe(pidgin);
    expect(push.title.startsWith("🍲 Jollof tasting with Chef Ruth 👩🏾‍🍳")).toBe(true);
    expect(push.title).toContain("… · 2:00 pm");
    expect(graphemes(push.title)).toBeLessThanOrEqual(62);
    expect(push.title).not.toMatch(/\uFFFD/);
    // Too long a note is refused (140 characters; an emoji counts once).
    at(lagos("13:40"));
    expect(await pingMd(fd({ kind: "meeting", id, message: "custom", note: "a".repeat(141) }))).toEqual({ ok: false, error: "Please keep the note to 140 characters." });
    expect(pingMessage("custom", { kind: "meeting", title: "x", date: D, time: null }, new Date(), "🙏🏾".repeat(140))).toMatchObject({ ok: false });
    expect(pingMessage("custom", { kind: "meeting", title: "x", date: D, time: null }, new Date(), "🙏".repeat(140))).toMatchObject({ ok: true });
    // Cutting never breaks a family emoji or a skin tone apart.
    expect(clip("👨‍👩‍👧‍👦".repeat(5), 3)).toBe("👨‍👩‍👧‍👦👨‍👩‍👧‍👦…");
    expect(clip("🙏🏾🙏🏾🙏🏾", 2)).toBe("🙏🏾…");
    expect(pingPush({ kind: "followup", title: "Call Mama Grace 📞", date: null, time: null }, "Abeg remember", new Date())).toEqual({
      title: "Call Mama Grace 📞",
      body: "Abeg remember",
    });
    // The MD moving it with a Pidgin note: the EAs' notification keeps it whole.
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:30`, note: "Abeg, I still dey with bank people 🙏🏾", client_key: "mv" }));
    const moved = to("lead").find((p) => p.title.startsWith("MD moved"))!;
    expect(moved.body).toBe("2:00 pm › 2:30 pm (+30 min). Note: Abeg, I still dey with bank people 🙏🏾. Please tell anyone else involved.");
    expect(graphemes(moved.title)).toBeLessThanOrEqual(72);
    const rem = await reminders(id);
    expect(rem[0].body).toMatch(/^🍲 Jollof tasting .*… at 2:30 pm \(moved from 2:00 pm\), in 10 minutes\.$/u);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("reminders at the new time", () => {
  it("after a move: 10 minutes before and at the start, to the MD and the lead EA", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:45`, client_key: "m" }));
    expect(await reminders(id)).toEqual([
      { recipient: "boss", recipient_member: null, send_at: "14:35", title: "In 10 minutes: Supplier meeting", body: "Supplier meeting at 2:45 pm (moved from 2:00 pm), in 10 minutes.", url: `/boss/item/meeting/${id}` },
      { recipient: "ea", recipient_member: null, send_at: "14:35", title: "In 10 minutes: Supplier meeting", body: "Supplier meeting at 2:45 pm (moved from 2:00 pm), in 10 minutes.", url: `/ea#item-${id}` },
      { recipient: "boss", recipient_member: null, send_at: "14:45", title: "Now: Supplier meeting", body: "Supplier meeting at 2:45 pm (moved from 2:00 pm) is starting now.", url: `/boss/item/meeting/${id}` },
      { recipient: "ea", recipient_member: null, send_at: "14:45", title: "Now: Supplier meeting", body: "Supplier meeting at 2:45 pm (moved from 2:00 pm) is starting now.", url: `/ea#item-${id}` },
    ]);
  });

  it("the co-EA is included if they added, pinged or changed the item", async () => {
    at(lagos("12:00"));
    const t = await team();
    const added = await meeting("His meeting", "14:00", { by: "co_ea", member: t.member });
    const pinged = await meeting("Pinged meeting", "15:00");
    const other = await meeting("Other meeting", "16:00");
    useDevice(t.co);
    await pingMd(fd({ kind: "meeting", id: pinged, message: "ready", client_key: "p" }));
    useDevice(t.md);
    for (const [id, time] of [[added, "14:30"], [pinged, "15:30"], [other, "16:30"]]) await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T${time}`, client_key: id }));
    const co = async (id: string) => (await reminders(id)).filter((r) => r.recipient === "co_ea").map((r) => r.recipient_member);
    expect(await co(added)).toEqual([t.member, t.member]);
    expect(await co(pinged)).toEqual([t.member, t.member]);
    expect(await co(other)).toEqual([]);
    // They changed it: now they're included too.
    useDevice(t.co);
    await eaMoveItem(fd({ kind: "meeting", id: other, to: `${D}T17:00`, client_key: "c" }));
    expect(await co(other)).toEqual([t.member, t.member]);
  });

  it("a second change cancels the old reminders and schedules new ones; Done, delete and undo follow", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    const task = await makeTask({ title: "Call the bank", due_date: D, due_time: "16:00" });
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:45`, client_key: "1" }));
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T15:30`, client_key: "2" }));
    expect((await reminders(id)).map((r) => r.send_at)).toEqual(["15:20", "15:20", "15:30", "15:30"]);
    expect(await reminders(id, "cancelled")).toHaveLength(4);
    expect((await reminders(id))[0].body).toBe("Supplier meeting at 3:30 pm (moved from 2:00 pm), in 10 minutes.");

    // Deleted → cancelled; Undo → back.
    useDevice(t.lead);
    const removed = await ea.removeItem(fd({ id }));
    expect(await reminders(id)).toEqual([]);
    expect(removed.ok && removed.undo).toBeTruthy();
    await sql(`update deleted_items set created_at = $1`, [lagos("12:00")]); // the trash uses the database clock; time is frozen here
    expect(await undoDelete((removed as { undo: { token: string } }).undo.token)).toMatchObject({ ok: true });
    expect(await reminders(id)).toHaveLength(4);

    // A follow-up marked Done → cancelled; reopened → back; edited time → reminders follow it.
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "followup", id: task, to: `${D}T16:30`, client_key: "3" }));
    expect(await reminders(task)).toHaveLength(4);
    useDevice(t.co);
    await ea.setTaskStatus(fd({ id: task, status: "done" }));
    expect(await reminders(task)).toEqual([]);
    await ea.setTaskStatus(fd({ id: task, status: "open" }));
    expect(await reminders(task)).toHaveLength(6); // + the co-EA, who changed it
    useDevice(t.lead);
    const v = (await one<{ version: number }>(`select version from tasks where id = $1`, [task]))!.version;
    await ea.updateTask(fd({ id: task, version: v, title: "Call the bank", due_date: D, due_time: "17:00", status: "open" }));
    expect([...new Set((await reminders(task)).map((r) => r.send_at))]).toEqual(["16:50", "17:00"]);
    await ea.deleteTask(fd({ id: task }));
    expect(await reminders(task)).toEqual([]);
  });

  it("the tick sends each due reminder exactly once, even when two ticks run at the same moment", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:45`, client_key: "m" }));
    pushes().length = 0;

    at(lagos("14:34"));
    expect(await (await tick()).json()).toMatchObject({ ok: true, claimed: 0 });
    at(lagos("14:35"));
    const [a, b] = await Promise.all([tick(), tick()]);
    const both = [await a.json(), await b.json()];
    expect(both.map((x) => x.claimed).sort()).toEqual([0, 2]);
    expect(to("md")).toEqual([expect.objectContaining({ body: "Supplier meeting at 2:45 pm (moved from 2:00 pm), in 10 minutes.", renotify: true })]);
    expect(to("lead")).toHaveLength(1);
    await tick();
    expect(pushes()).toHaveLength(2);
    expect((await reminders(id, "sent")).length).toBe(2);

    // Many ticks at once at the start time: still one each.
    at(lagos("14:45"));
    await Promise.all(Array.from({ length: 5 }, () => tick()));
    expect(to("md").map((p) => p.title)).toEqual(["In 10 minutes: Supplier meeting", "Now: Supplier meeting"]);
    expect(to("lead")).toHaveLength(2);
    expect(await one(`select count(*)::int as n from scheduled_notifications where status = 'sent'`)).toEqual({ n: 4 });
  });

  it("anything more than 15 minutes late is marked missed, not sent", async () => {
    at(lagos("12:00"));
    const t = await team();
    const id = await meeting();
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:45`, client_key: "m" }));
    pushes().length = 0;
    at(lagos("14:59")); // the 2:35 one is 24 minutes late, the 2:45 one 14
    await tick();
    expect(await reminders(id, "missed")).toHaveLength(2);
    expect(to("md").map((p) => p.title)).toEqual(["Now: Supplier meeting"]);
    expect(await one(`select count(*)::int as n from scheduled_notifications where status = 'pending'`)).toEqual({ n: 0 });
  });

  it("a failed send is retried once, then marked failed", async () => {
    at(lagos("12:00"));
    const t = await team();
    const a = await meeting("Meeting A", "14:00");
    const b = await meeting("Meeting B", "15:00");
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id: a, to: `${D}T14:45`, client_key: "a" }));
    await boss.mdMoveItem(fd({ kind: "meeting", id: b, to: `${D}T15:45`, client_key: "b" }));
    pushes().length = 0;
    errorPushTo("https://push.test/md");
    at(lagos("14:35"));
    expect(await (await tick()).json()).toMatchObject({ sent: 1, retrying: 1 });
    expect(await one(`select status, attempts from scheduled_notifications where item_id = $1 and recipient = 'boss' and status <> 'cancelled' order by send_at limit 1`, [a])).toEqual({
      status: "pending",
      attempts: 1,
    });
    at(lagos("14:36"));
    expect(await (await tick()).json()).toMatchObject({ sent: 0, failed: 1 });
    expect(await one(`select status, attempts, last_error from scheduled_notifications where item_id = $1 and recipient = 'boss' order by send_at limit 1`, [a])).toEqual({
      status: "failed",
      attempts: 2,
      last_error: "1 phone(s) refused it",
    });
    expect(await one(`select count(*)::int as n from push_subscriptions where role = 'boss'`)).toEqual({ n: 1 }); // a temporary failure keeps their phone
    // Fails once, then works on the retry.
    at(lagos("15:35"));
    await tick();
    errorPushTo("https://push.test/md", true);
    at(lagos("15:36"));
    await tick();
    expect(to("md").map((p) => p.body)).toEqual(["Meeting B at 3:45 pm (moved from 3:00 pm), in 10 minutes."]);
  });

  it("the tick route needs the secret; System status warns when it stops; the manual button works", async () => {
    at(lagos("12:00"));
    for (const h of [undefined, "Bearer wrong", "cron-test-secret-0123456789abcdefgh", "Bearer inbox-test-key-0123456789abcdefghijkl"]) {
      const res = await tickRoute(new Request(`${ORIGIN}/api/reminders/tick`, { method: "POST", headers: h ? { authorization: h } : {} }));
      expect(res.status).toBe(401);
    }
    expect(await one(`select count(*)::int as n from app_settings where key = 'reminder_tick_last'`)).toEqual({ n: 0 });
    expect(await reminderCheck()).toMatchObject({ ok: false, detail: expect.stringContaining("Hasn't run yet") });
    expect((await tick()).status).toBe(200);
    expect(await reminderCheck()).toMatchObject({ ok: true, detail: "Last ran less than a minute ago" });
    expect(await reminderCheck(new Date(lagos("12:11")).getTime())).toMatchObject({ ok: false, detail: expect.stringContaining("Hasn't run for 11 minutes") });

    const t = await team();
    const id = await meeting();
    useDevice(t.md);
    await boss.mdMoveItem(fd({ kind: "meeting", id, to: `${D}T14:45`, client_key: "m" }));
    pushes().length = 0;
    at(lagos("14:35"));
    useDevice(t.lead);
    expect(await runReminderCheck()).toEqual({ ok: true, message: "Checked: 2 sent" });
    expect(await runReminderCheck()).toEqual({ ok: true, message: "Checked: nothing due right now" });
    expect(pushes()).toHaveLength(2);
  });

  it("reminder wording", () => {
    const base = { kind: "followup" as const, title: "Call the bank", date: D, time: "16:30", original: "4:00 pm" };
    expect(reminderText(base, 10, new Date(lagos("16:20")))).toEqual({
      title: "In 10 minutes: Call the bank",
      body: "Follow-up: Call the bank at 4:30 pm (moved from 4:00 pm), in 10 minutes.",
    });
    expect(reminderText({ ...base, original: null }, 0, new Date(lagos("16:30"))).body).toBe("Follow-up: Call the bank at 4:30 pm is due now.");
  });
});

// Plan tomorrow the night before, the automatic 7:00 send, the 9:30 reminder, greetings, live signals and the
// one-trip loaders. Time is frozen with at(...); Lagos = UTC+1.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { at, currentDevice, expectRedirect, fd, makeBrief, makeItem, one, pushes, resetDb, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import * as access from "@/app/ea/access/actions";
import * as ea from "@/app/ea/actions";
import * as boss from "@/app/boss/actions";
import { POST as tickRoute } from "@/app/api/reminders/tick/route";
import { GET as cronRoute } from "@/app/api/cron/daily/route";
import { carryOverCandidates, getBrief } from "@/lib/data";
import { morningText, runMorningReminder, runScheduledSends, getTimes } from "@/lib/schedule";
import { scheduledSendCheck } from "@/lib/health";
import { setSetting } from "@/lib/team";
import { ensureFeed, feedIcs } from "@/lib/calendar";
import { dayPart, greeting, localHour, msUntilNextPart } from "@/lib/greeting";
import { broadcast, liveChannel, liveConfig } from "@/lib/live";
import { getSession } from "@/lib/auth";
import { dateForDay, parseDay } from "@/lib/dates";

const D = "2027-03-10"; // Wednesday
const NEXT = "2027-03-11";
const DAY_AFTER = "2027-03-12";
const PREV = "2027-03-09";
const lagos = (hhmm: string, date = D) => new Date(`${date}T${hhmm}:00+01:00`).toISOString();
const SECRET = "Bearer cron-test-secret-0123456789abcdefgh";
const tick = () => tickRoute(new Request("https://md-desk.example/api/reminders/tick", { method: "POST", headers: { authorization: SECRET } }));

beforeEach(resetDb);

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

/** Lead EA, co-EA "Chris" and the MD, each with a phone that gets notifications. */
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
const briefRow = (date: string) =>
  one<{ id: string; sent_at: string | null; scheduled_send_at: string | null; auto_send_status: string | null }>(
    `select id, sent_at, to_char(scheduled_send_at at time zone 'Africa/Lagos', 'YYYY-MM-DD HH24:MI') as scheduled_send_at, auto_send_status from briefs where brief_date = $1`,
    [date]
  );

// ─────────────────────────────────────────────────────────────────────────────

describe("Today | Tomorrow: working on tomorrow's plan", () => {
  it("'Tomorrow' is the next Lagos day, also just before and after midnight", () => {
    expect(dateForDay("tomorrow", new Date(lagos("23:59")))).toBe(NEXT);
    expect(dateForDay("tomorrow", new Date(lagos("00:00", NEXT)))).toBe(DAY_AFTER);
    expect(dateForDay("today", new Date("2027-03-10T23:30:00Z"))).toBe(NEXT); // 00:30 Lagos
    expect(parseDay("tomorrow")).toBe("tomorrow");
    expect(parseDay("nonsense")).toBe("today");
  });

  it("adding, the note and editing work on tomorrow's plan; other days are refused", async () => {
    at(lagos("21:00"));
    await signIn("master-ea-pass");
    expect(await ea.addItem(fd({ kind: "decision", title: "Hire chef", for_date: NEXT }))).toMatchObject({ ok: true });
    expect(await ea.saveNote(fd({ note: "Early start", for_date: NEXT }))).toMatchObject({ ok: true });
    const plan = await getBrief(NEXT);
    expect(plan.brief?.note).toBe("Early start");
    expect(plan.items.map((i) => i.title)).toEqual(["Hire chef"]);
    expect((await getBrief(D)).items).toEqual([]);
    const id = plan.items[0].id;
    expect(await ea.updateItem(fd({ id, version: 1, kind: "decision", title: "Hire head chef" }))).toMatchObject({ ok: true });
    expect((await getBrief(NEXT)).items[0].title).toBe("Hire head chef");
    // Two days ahead and yesterday are not offered: refused, nothing saved.
    for (const d of [DAY_AFTER, PREV]) {
      const r = await ea.addItem(fd({ kind: "fyi", title: "Wrong day", for_date: d }));
      expect(r).toMatchObject({ ok: false });
    }
    expect((await one<{ n: number }>(`select count(*)::int as n from brief_items where title = 'Wrong day'`))!.n).toBe(0);
  });

  it("a page showing Tomorrow, saved after midnight, still lands on that day (now today)", async () => {
    at(lagos("00:05", NEXT));
    await signIn("master-ea-pass");
    expect(await ea.addItem(fd({ kind: "fyi", title: "Late add", for_date: NEXT }))).toMatchObject({ ok: true });
    expect((await getBrief(NEXT)).items.map((i) => i.title)).toEqual(["Late add"]);
  });

  it("carry over from today into tomorrow: open decisions of a sent plan, never twice", async () => {
    at(lagos("20:00"));
    const b = await makeBrief(D, { sent: true });
    await makeItem(b, { title: "Open one" });
    await makeItem(b, { title: "Talk later", response: "discuss", response_note: "after lunch" });
    await makeItem(b, { title: "Done one", response: "approve" });
    await makeItem(b, { kind: "fyi", title: "FYI" });
    await signIn("master-ea-pass");
    const c = await carryOverCandidates(NEXT);
    expect(c.from).toBe(D);
    expect(c.unsent).toBe(false);
    expect(c.items.map((i) => i.title).sort()).toEqual(["Open one", "Talk later"]);
    expect(await ea.carryOver(fd({ for_date: NEXT }))).toMatchObject({ ok: true, message: "2 carried over" });
    expect(await ea.carryOver(fd({ for_date: NEXT }))).toMatchObject({ ok: true, message: "Nothing to carry over" });
    const items = (await getBrief(NEXT)).items;
    expect(items.map((i) => i.title).sort()).toEqual(["Open one", "Talk later"]);
    expect(items.find((i) => i.title === "Talk later")?.detail).toContain("MD's note: after lunch");
  });

  it("carry over from an UNSENT plan offers all its items (same as before)", async () => {
    const b = await makeBrief(PREV);
    await makeItem(b, { kind: "meeting", title: "M" });
    await makeItem(b, { kind: "fyi", title: "F" });
    const c = await carryOverCandidates(D);
    expect(c).toMatchObject({ from: PREV, unsent: true });
    expect(c.items.map((i) => i.title)).toEqual(["M", "F"]);
    expect(await carryOverCandidates("2000-01-01")).toEqual({ from: null, unsent: false, items: [] });
  });

  it("the co-EA's additions to tomorrow are labelled and the lead is notified; only the lead schedules or sends", async () => {
    at(lagos("21:00"));
    const { co } = await team();
    useDevice(co);
    expect(await ea.addItem(fd({ kind: "meeting", title: "Supplier visit", start_time: "11:00", for_date: NEXT }))).toMatchObject({ ok: true });
    const row = await one<{ created_by: string }>(`select created_by from brief_items where title = 'Supplier visit'`);
    expect(row).toEqual({ created_by: "co_ea" });
    expect((await one<{ summary: string }>(`select summary from team_activity`))!.summary).toMatch(/^added to tomorrow's brief: Supplier visit/);
    expect(to("lead").map((p) => p.title)).toEqual([expect.stringMatching(/^Chris added to tomorrow's brief/)]);
    for (const f of [ea.scheduleBrief, ea.sendBrief, ea.cancelSchedule]) await expectRedirect(() => f(fd({ for_date: NEXT })), "/login");
    expect((await briefRow(NEXT))!.scheduled_send_at).toBeNull();
  });
});

describe("Sending tomorrow's plan: schedule, send now, change, cancel", () => {
  it("Schedule for 7:00 sets tomorrow 07:00 Lagos; Change picks another time; Cancel clears it", async () => {
    at(lagos("21:00"));
    await signIn("master-ea-pass");
    await ea.addItem(fd({ kind: "fyi", title: "A", for_date: NEXT }));
    expect(await ea.scheduleBrief(fd({ for_date: NEXT }))).toMatchObject({ ok: true, message: "Will be sent automatically at 7:00 am tomorrow" });
    expect((await briefRow(NEXT))!.scheduled_send_at).toBe(`${NEXT} 07:00`);
    // Change: tonight at 21:30 (e.g. to test it).
    expect(await ea.scheduleBrief(fd({ for_date: NEXT, send_day: D, send_time: "21:30" }))).toMatchObject({ ok: true });
    expect((await briefRow(NEXT))!.scheduled_send_at).toBe(`${D} 21:30`);
    // A time that has passed, or a day that isn't offered, is refused / ignored.
    expect(await ea.scheduleBrief(fd({ for_date: NEXT, send_day: D, send_time: "20:00" }))).toMatchObject({ ok: false });
    expect(await ea.scheduleBrief(fd({ for_date: NEXT, send_day: DAY_AFTER, send_time: "08:00" }))).toMatchObject({ ok: true });
    expect((await briefRow(NEXT))!.scheduled_send_at).toBe(`${NEXT} 08:00`); // the other day was ignored
    expect(await ea.cancelSchedule(fd({ for_date: NEXT }))).toMatchObject({ ok: true });
    expect((await briefRow(NEXT))!.scheduled_send_at).toBeNull();
  });

  it("the default time comes from More › Automatic times", async () => {
    at(lagos("21:00"));
    await signIn("master-ea-pass");
    expect(await ea.saveAutoTimes(fd({ auto_send_time: "06:45", md_reminder_time: "09:15" }))).toMatchObject({ ok: true });
    expect(await getTimes()).toEqual({ autoSend: "06:45", mdReminder: "09:15" });
    expect(await ea.saveAutoTimes(fd({ auto_send_time: "25:00", md_reminder_time: "09:15" }))).toMatchObject({ ok: false });
    await ea.scheduleBrief(fd({ for_date: NEXT }));
    expect((await briefRow(NEXT))!.scheduled_send_at).toBe(`${NEXT} 06:45`);
  });

  it("Send now: the MD sees tomorrow's plan tonight, labelled Tomorrow, and the schedule is cleared", async () => {
    at(lagos("21:00"));
    const { lead, md } = await team();
    useDevice(lead);
    await ea.addItem(fd({ kind: "decision", title: "Approve budget", for_date: NEXT }));
    await ea.scheduleBrief(fd({ for_date: NEXT }));
    useDevice(md);
    expect((await getBrief(NEXT, { sentOnly: true })).brief).toBeNull(); // not sent: the MD sees nothing
    useDevice(lead);
    expect(await ea.sendBrief(fd({ for_date: NEXT }))).toMatchObject({ ok: true, message: "Sent to the MD" });
    expect((await briefRow(NEXT))!.scheduled_send_at).toBeNull();
    expect(to("md")).toEqual([
      expect.objectContaining({ title: "Tomorrow's plan is ready · Thu 11 Mar", body: "1 item · 1 needs your decision", url: "/boss?day=tomorrow" }),
    ]);
    expect(to("chris").map((p) => p.title)).toEqual(["Tomorrow's brief was sent to the MD"]);
    expect((await getBrief(NEXT, { sentOnly: true })).items.map((i) => i.title)).toEqual(["Approve budget"]);
    // The MD can answer tomorrow's decisions tonight (it was sent), but not a plan two days ahead.
    const item = (await getBrief(NEXT)).items[0].id;
    useDevice(md);
    expect(await boss.respond(null, fd({ id: item, response: "approve" }))).toMatchObject({ ok: true });
    const far = await makeBrief(DAY_AFTER, { sent: true });
    const farItem = await makeItem(far, { title: "Far" });
    expect(await boss.respond(null, fd({ id: farItem, response: "approve" }))).toMatchObject({ ok: false });
    // A scheduled plan that was already sent by hand is not sent again at 7:00.
    pushes().length = 0;
    await sql(`update briefs set scheduled_send_at = $1 where brief_date = $2`, [lagos("07:00", NEXT), NEXT]);
    expect(await runScheduledSends(new Date(lagos("07:00", NEXT)))).toEqual({ sent: 0, empty: 0, missed: 0 });
    expect(to("md")).toEqual([]);
    expect((await briefRow(NEXT))!.scheduled_send_at).toBeNull();
  });

  it("can't schedule a plan that was sent, or today's plan at a time that has passed", async () => {
    at(lagos("08:00"));
    await signIn("master-ea-pass");
    await ea.addItem(fd({ kind: "fyi", title: "A", for_date: D }));
    expect(await ea.scheduleBrief(fd({ for_date: D }))).toMatchObject({ ok: false, error: expect.stringContaining("has already passed") });
    await ea.sendBrief(fd({ for_date: D }));
    expect(await ea.scheduleBrief(fd({ for_date: D, send_time: "10:00" }))).toMatchObject({ ok: false, error: expect.stringContaining("already been sent") });
  });
});

describe("The automatic send (every-minute check)", () => {
  async function scheduled(title: string | null = "Board pack") {
    at(lagos("22:00"));
    const t = await team();
    useDevice(t.lead);
    if (title) await ea.addItem(fd({ kind: "decision", title, for_date: NEXT }));
    else await ea.saveNote(fd({ note: "nothing yet", for_date: NEXT }));
    await ea.scheduleBrief(fd({ for_date: NEXT }));
    pushes().length = 0;
    return t;
  }

  it("at midnight Tomorrow becomes Today with its schedule still in place", async () => {
    await scheduled();
    at(lagos("00:01", NEXT));
    const plan = await getBrief(NEXT);
    expect(plan.brief?.scheduled_send_at).toBeTruthy();
    expect((await briefRow(NEXT))!.scheduled_send_at).toBe(`${NEXT} 07:00`);
  });

  it("sends at 7:00 with the latest version, exactly once even when checks overlap", async () => {
    await scheduled();
    // Edited after scheduling: the send uses what is there at 7:00.
    at(lagos("06:30", NEXT));
    await ea.addItem(fd({ kind: "meeting", title: "Supplier meeting", start_time: "10:30", for_date: NEXT }));
    pushes().length = 0;
    expect(await runScheduledSends(new Date(lagos("06:59", NEXT)))).toEqual({ sent: 0, empty: 0, missed: 0 });
    const now = new Date(lagos("07:00", NEXT));
    const results = await Promise.all(Array.from({ length: 5 }, () => runScheduledSends(now)));
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(to("md")).toEqual([expect.objectContaining({ title: "Good morning, Sir. Today's plan is ready", body: "2 items · 1 needs your decision", url: "/boss" })]);
    expect(to("lead")).toEqual([expect.objectContaining({ title: "Today's plan was sent to the MD" })]);
    expect(to("chris").map((p) => p.title)).toEqual(["Today's brief was sent to the MD"]);
    const row = (await briefRow(NEXT))!;
    expect(row.sent_at).toBeTruthy();
    expect(row.scheduled_send_at).toBeNull();
    expect(row.auto_send_status).toBe("sent");
    // A later check sends nothing more.
    expect(await runScheduledSends(new Date(lagos("07:01", NEXT)))).toEqual({ sent: 0, empty: 0, missed: 0 });
    expect(to("md")).toHaveLength(1);
  });

  it("the every-minute route does it too, and a 'Send now' at the same moment still notifies the MD once", async () => {
    const t = await scheduled();
    at(lagos("07:00", NEXT));
    useDevice(t.lead);
    await Promise.all([tick(), ea.sendBrief(fd({ for_date: NEXT, first_send: 1 })), tick()]);
    expect(to("md")).toHaveLength(1);
  });

  it("an empty plan is not sent: the automatic send is cancelled and the lead EA is told", async () => {
    await scheduled(null);
    const r = await runScheduledSends(new Date(lagos("07:00", NEXT)));
    expect(r).toEqual({ sent: 0, empty: 1, missed: 0 });
    expect(to("md")).toEqual([]);
    expect(to("lead")).toEqual([expect.objectContaining({ title: "Today's plan was not sent: it's empty" })]);
    expect(await briefRow(NEXT)).toMatchObject({ sent_at: null, scheduled_send_at: null, auto_send_status: "empty" });
  });

  it("if the check was down and comes back later the same day, it still sends; after the day has passed, it doesn't", async () => {
    await scheduled();
    expect(await runScheduledSends(new Date(lagos("08:40", NEXT)))).toMatchObject({ sent: 1 });
    await resetDb();
    await scheduled();
    expect(await runScheduledSends(new Date(lagos("00:10", DAY_AFTER)))).toEqual({ sent: 0, empty: 0, missed: 1 });
    expect(to("md")).toEqual([]);
    expect(to("lead")[0].title).toMatch(/was not sent/);
  });

  it("System status and the daily check show a scheduled send that is overdue or can't happen", async () => {
    await scheduled();
    const at7 = new Date(lagos("07:00", NEXT)).getTime();
    expect(await scheduledSendCheck(true, at7 - 3600_000)).toMatchObject({ ok: true, detail: expect.stringContaining("7:00") });
    expect(await scheduledSendCheck(false, at7 - 3600_000)).toMatchObject({ ok: false, detail: expect.stringContaining("isn't running") });
    expect(await scheduledSendCheck(true, at7 + 10 * 60_000)).toMatchObject({ ok: false, detail: expect.stringContaining("overdue") });
    await sql(`update briefs set scheduled_send_at = null`);
    expect(await scheduledSendCheck(false)).toMatchObject({ ok: true, detail: "Nothing scheduled" });
  });

  it("the 9:00 'brief not sent' reminder doesn't nag when a 7:00 send is scheduled or done", async () => {
    await scheduled();
    at(lagos("06:50", NEXT)); // scheduled, not yet sent
    const cron = () => cronRoute(new Request("https://x/api/cron/daily?force=1", { headers: { authorization: SECRET } }));
    expect(await (await cron()).json()).toMatchObject({ reason: "nothing to remind" });
    expect(to("lead").filter((p) => p.tag === "daily-reminder")).toEqual([]);
    await sql(`update briefs set scheduled_send_at = null`);
    expect(await (await cron()).json()).toMatchObject({ notSent: true });
    expect(to("lead").filter((p) => /brief not sent/i.test(p.title))).toHaveLength(1);
  });
});

describe("The 9:30 reminder to the MD", () => {
  const items = (spec: [string, string, string | null, string | null][]) =>
    spec.map(([kind, title, start_time, response]) => ({ kind, title, start_time, response }));

  it("sums up the day", () => {
    const now = new Date(lagos("09:30"));
    const day = items([
      ["meeting", "Supplier meeting", "10:30:00", null],
      ["meeting", "Bank", "14:00:00", null],
      ["meeting", "Staff", "16:00:00", null],
      ["decision", "A", null, null],
      ["decision", "B", null, null],
      ["decision", "C", null, "approve"],
    ]);
    expect(morningText(day, now)).toEqual({
      title: "Good morning, Sir",
      body: "Today: 3 meetings, first at 10:30 am (Supplier meeting). 2 decisions waiting for you.",
    });
    expect(morningText(items([["decision", "A", null, "approve"]]), now)).toEqual({ title: "Good morning, Sir", body: "No meetings today." });
    expect(morningText(items([["meeting", "Lunch", "13:00:00", null], ["decision", "A", null, null]]), now).body).toBe(
      "Today: 1 meeting, at 1:00 pm (Lunch). 1 decision waiting for you."
    );
    // A meeting already over: the next one is named.
    expect(morningText(items([["meeting", "Early", "08:00:00", null], ["meeting", "Later", "11:00:00", null]]), now).body).toBe(
      "Today: 2 meetings, next at 11:00 am (Later)."
    );
    // No exact times known.
    expect(morningText(items([["meeting", "Sometime", null, null]]), now).body).toBe("Today: 1 meeting.");
    // A later reminder time gives a later greeting (Lagos time).
    expect(morningText([], new Date(lagos("13:00"))).title).toBe("Good afternoon, Sir");
  });

  it("at 9:30 the MD gets it once (even when checks overlap); tapping opens their Today screen", async () => {
    const t = await team();
    const b = await makeBrief(D, { sent: true });
    await makeItem(b, { kind: "meeting", title: "Supplier meeting", extra: { start_time: "10:30" } });
    await makeItem(b, { title: "Hire chef" });
    void t;
    expect(await runMorningReminder(new Date(lagos("09:29")))).toBe("not_time");
    const now = new Date(lagos("09:30"));
    const r = await Promise.all([runMorningReminder(now), runMorningReminder(now), runMorningReminder(now)]);
    expect(r.filter((x) => x === "md")).toHaveLength(1);
    expect(to("md")).toEqual([
      expect.objectContaining({
        title: "Good morning, Sir",
        body: "Today: 1 meeting, at 10:30 am (Supplier meeting). 1 decision waiting for you.",
        url: "/boss",
      }),
    ]);
    expect(await runMorningReminder(new Date(lagos("09:45")))).toBe("already_done");
    expect(to("lead")).toEqual([]);
  });

  it("if today's plan hasn't been sent, the MD gets nothing and the lead EA is told", async () => {
    await team();
    await makeBrief(D);
    expect(await runMorningReminder(new Date(lagos("09:31")))).toBe("ea_not_sent");
    expect(to("md")).toEqual([]);
    expect(to("lead")).toEqual([expect.objectContaining({ title: "Today's plan hasn't been sent yet.", url: "/ea" })]);
  });

  it("is skipped if the check was down for over an hour; a new time (for testing) runs again the same day", async () => {
    await team();
    await makeBrief(D, { sent: true });
    expect(await runMorningReminder(new Date(lagos("10:31")))).toBe("not_time");
    expect(await runMorningReminder(new Date(lagos("09:30")))).toBe("md");
    await setSetting("md_reminder_time", "15:05");
    expect(await runMorningReminder(new Date(lagos("15:06")))).toBe("md");
    expect(to("md").map((p) => p.title)).toEqual(["Good morning, Sir", "Good afternoon, Sir"]);
  });

  it("runs inside the every-minute check", async () => {
    await team();
    await makeBrief(D, { sent: true });
    at(lagos("09:30"));
    const res = await (await tick()).json();
    expect(res.daily).toMatchObject({ morning: "md", plans: { sent: 0 } });
  });
});

describe("Only sent plans reach the MD", () => {
  it("tomorrow's calendar items appear in their calendar only once that plan is sent", async () => {
    at(lagos("21:00"));
    await signIn("master-ea-pass");
    await ea.addItem(fd({ kind: "meeting", title: "Tomorrow board", start_time: "10:00", for_date: NEXT }));
    const feed = await ensureFeed("boss");
    expect(await feedIcs(feed, "https://x")).not.toContain("Tomorrow board");
    await ea.sendBrief(fd({ for_date: NEXT }));
    expect(await feedIcs(feed, "https://x")).toContain("Tomorrow board");
  });
});

describe("Greeting", () => {
  it("morning until 11:59, afternoon until 15:59, evening from 16:00", () => {
    expect([0, 11, 12, 15, 16, 23].map(dayPart)).toEqual(["morning", "morning", "afternoon", "afternoon", "evening", "evening"]);
    expect(greeting(9, "Sir")).toBe("Good morning, Sir");
    expect(greeting(17, "Daniel")).toBe("Good evening, Daniel");
    expect(greeting(13)).toBe("Good afternoon");
    expect(localHour(new Date("2027-03-10T10:59:00Z"))).toBe(11);
    expect(localHour(new Date("2027-03-10T23:30:00Z"))).toBe(0);
  });

  it("knows when it next changes (so an open screen updates by itself)", () => {
    expect(msUntilNextPart(new Date(2027, 2, 10, 11, 59, 30))).toBe(30_000);
    expect(msUntilNextPart(new Date(2027, 2, 10, 15, 0, 0))).toBe(3600_000);
    expect(msUntilNextPart(new Date(2027, 2, 10, 23, 0, 0))).toBe(3600_000);
  });
});

describe("Live updates: a signal with no data, on a secret channel", () => {
  const sent: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    sent.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/realtime/v1/api/broadcast")) {
        sent.push({ url, body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
        return new Response("", { status: 202 });
      }
      return realFetch(input as RequestInfo, init);
    });
    process.env.REALTIME_CHANNEL_SECRET = "secret-channel-0123456789abcdefghij";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.REALTIME_CHANNEL_SECRET;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  it("the broadcast holds only {changed}, goes to the channel named with the secret, with the server key", async () => {
    expect(await broadcast("brief")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ messages: [{ topic: "md-desk-secret-channel-0123456789abcdefghij", event: "changed", payload: { changed: "brief" }, private: false }] });
    expect(sent[0].headers.apikey).toBe(process.env.SUPABASE_SERVICE_ROLE_KEY);
    expect(liveConfig()).toEqual({ url: "https://proj.supabase.co", key: "anon-key", channel: "md-desk-secret-channel-0123456789abcdefghij" });
  });

  it("no secret (or a weak one): no live channel, nothing sent, screens fall back to refreshing", async () => {
    process.env.REALTIME_CHANNEL_SECRET = "short";
    expect(liveChannel()).toBeNull();
    expect(liveConfig()).toBeNull();
    expect(await broadcast("brief")).toBe(false);
    process.env.REALTIME_CHANNEL_SECRET = "has spaces and / slashes 0123456789";
    expect(liveChannel()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("every kind of change sends a signal: an EA's add, the MD's answer, a status change", async () => {
    at(lagos("10:00"));
    const t = await team();
    useDevice(t.lead);
    await ea.addItem(fd({ kind: "decision", title: "X", for_date: D }));
    await ea.sendBrief(fd({ for_date: D }));
    const id = (await getBrief(D)).items[0].id;
    useDevice(t.md);
    await boss.respond(null, fd({ id, response: "approve" }));
    useDevice(t.co);
    await ea.addTask(fd({ title: "Call bank" }));
    const task = (await one<{ id: string }>(`select id from tasks`))!.id;
    await ea.setTaskStatus(fd({ id: task, status: "done" }));
    await new Promise((r) => setTimeout(r, 50)); // signals go out after the response
    expect(sent.length).toBeGreaterThanOrEqual(5);
    for (const s of sent) expect(JSON.stringify(s.body)).not.toMatch(/"X"|Call bank|approve/);
  });

  it("a failing Realtime never breaks a save", async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("/realtime/")) throw new Error("network down");
      return realFetch(input as RequestInfo, init);
    });
    await signIn("master-ea-pass");
    expect(await ea.addItem(fd({ kind: "fyi", title: "Still saved" }))).toMatchObject({ ok: true });
  });
});

describe("Speed: one database trip for the session and for a day's plan", () => {
  async function requests() {
    const { inject } = await import("vitest");
    return (await (await fetch(`${inject("testdb").url}/__test/stats`)).json()).requests as number;
  }

  it("getSession is one trip (and still refuses revoked or deactivated sign-ins)", async () => {
    const { co } = await team();
    useDevice(co);
    const r0 = await requests();
    const s = await getSession();
    expect((await requests()) - r0).toBe(1);
    expect(s).toMatchObject({ role: "co_ea", member_name: "Chris" });
    await sql(`update team_members set active = false`);
    expect(await getSession()).toBeNull(); // (cache() is per request; this test calls it outside one)
  });

  it("getBrief is one trip, with the moved meetings' history", async () => {
    const b = await makeBrief(D, { sent: true });
    const id = await makeItem(b, { kind: "meeting", title: "M", extra: { start_time: "10:00", moved_at: new Date().toISOString() } });
    await sql(
      `insert into time_changes (item_kind, item_id, item_title, from_date, from_time, to_date, to_time, changed_by) values ('meeting', $1, 'M', $2, '09:00', $2, '10:00', 'boss')`,
      [id, D]
    );
    const r0 = await requests();
    const plan = await getBrief(D);
    expect((await requests()) - r0).toBe(1);
    expect(plan.items).toHaveLength(1);
    expect(plan.moves).toEqual([expect.objectContaining({ item_id: id, changed_by: "boss" })]);
    expect((await getBrief(NEXT, { sentOnly: true })).brief).toBeNull();
  });
});

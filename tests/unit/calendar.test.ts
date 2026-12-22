// Calendar sync: the .ics writer, time parsing (TS and SQL agree), the private feed links, single-event files,
// and the re-send notification. Feeds are parsed back with node-ical (a dev-only parser) to prove they're valid.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import ical from "node-ical";
import { currentDevice, expectRedirect, fd, makeBrief, makeItem, makeTask, one, pushes, resetDb, sql, useDevice } from "../support/helpers";
import { login } from "@/app/login/actions";
import * as ea from "@/app/ea/actions";
import * as access from "@/app/ea/access/actions";
import { resetCoEaCalendar, resetMdCalendar, resetMyCalendar } from "@/app/ea/calendar-actions";
import { GET as feedRoute } from "@/app/api/calendar/[file]/route";
import { GET as itemRoute } from "@/app/api/calendar/item/route";
import { buildIcs, duration, escapeText, foldLine } from "@/lib/ics";
import { ensureFeed, getFeed } from "@/lib/calendar";
import { addDays, clock12, parseClock, todayLocal } from "@/lib/dates";
import { whatChanged } from "@/lib/brief-changes";

const ORIGIN = "https://md-desk.example";

async function signIn(passcode: string) {
  useDevice(undefined);
  await expectRedirect(login(fd({ passcode })));
  return currentDevice()!;
}

async function fetchFeed(token: string) {
  const res = await feedRoute(new Request(`${ORIGIN}/api/calendar/${token}.ics`), { params: Promise.resolve({ file: `${token}.ics` }) });
  return { res, text: res.status === 200 ? await res.text() : "" };
}

type Ev = { type: string; uid: string; summary: string; start: Date; end: Date; datetype: string; description?: string; location?: string; sequence?: string; alarms?: { trigger: string | { val: string } }[] };
function parse(text: string): Ev[] {
  return Object.values(ical.sync.parseICS(text)).filter((v) => (v as { type: string }).type === "VEVENT") as unknown as Ev[];
}
const triggers = (e: Ev) => (e.alarms ?? []).map((a) => (typeof a.trigger === "string" ? a.trigger : a.trigger.val));

beforeEach(resetDb);

describe("the .ics writer", () => {
  it("escapes commas, semicolons, backslashes and new lines", () => {
    expect(escapeText("a,b;c\\d\ne\r\nf")).toBe("a\\,b\\;c\\\\d\\ne\\nf");
  });

  it("folds long lines at 75 bytes without breaking emoji or accented letters", () => {
    const line = "SUMMARY:" + "Ọjọ́ àjọ̀dún 🎉 ".repeat(12);
    const folded = foldLine(line);
    for (const part of folded.split("\r\n")) expect(Buffer.byteLength(part, "utf8")).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(line);
  });

  it("writes alarm offsets", () => {
    expect(duration(30)).toBe("-PT30M");
    expect(duration(-540)).toBe("PT9H"); // 9:00 on an all-day event's day
    expect(duration(360)).toBe("-PT6H"); // 18:00 the day before
    expect(duration(0)).toBe("PT0M");
    expect(duration(90)).toBe("-PT1H30M");
  });

  it("round-trips awkward titles through a real parser", () => {
    const summary = `Meet "Chief", Ade; re: 50% \\ plan\nline 2 — Ọ̀rẹ́ 🍲 ${"x".repeat(120)}`;
    const text = buildIcs({ name: "MD Desk", events: [{ uid: "u1@md-desk", summary, start: new Date("2026-12-20T09:30:00Z"), end: new Date("2026-12-20T10:00:00Z") }] });
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text.split("\r\n").every((l) => Buffer.byteLength(l, "utf8") <= 75)).toBe(true);
    const [ev] = parse(text);
    expect(ev.summary).toBe(summary);
  });
});

describe("reading typed times", () => {
  const cases: [string, string | null][] = [
    ["10:30", "10:30"],
    ["10.30", "10:30"],
    ["2pm", "14:00"],
    ["2:30 pm", "14:30"],
    ["2:30 P.M.", "14:30"],
    ["12am", "00:00"],
    ["12:15pm", "12:15"],
    ["14:00", "14:00"],
    ["2:30", "14:30"], // office hours
    ["02:30", "02:30"],
    ["7:00", "07:00"],
    ["23:59", "23:59"],
    ["24:00", null],
    ["10", null],
    ["13pm", null],
    ["10:75", null],
    ["after Jumat", null],
    ["10:30 sharp", null],
    ["", null],
  ];
  it.each(cases)("%s → %s (same in TypeScript and SQL)", async (input, expected) => {
    expect(parseClock(input)).toBe(expected);
    const r = await one<{ t: string | null }>(`select to_char(md_parse_time($1), 'HH24:MI') as t`, [input]);
    expect(r!.t).toBe(expected);
  });

  it("shows times the friendly way", () => {
    expect(clock12("14:30:00")).toBe("2:30 pm");
    expect(clock12("00:05")).toBe("12:05 am");
    expect(clock12("12:00")).toBe("12:00 pm");
  });

  it("the migration moves readable typed times into start_time and keeps the rest, and is safe to re-run", async () => {
    const b = await makeBrief("2026-12-18", { sent: true });
    const a = await makeItem(b, { kind: "meeting", title: "A", time_label: "2pm" });
    const c = await makeItem(b, { kind: "meeting", title: "C", time_label: "after Jumat" });
    const schema = readFileSync("supabase/schema.sql", "utf8");
    const stmt = schema.match(/update brief_items\s+set start_time = md_parse_time\(time_label\)[\s\S]*?;/)![0];
    await sql(stmt);
    await sql(stmt);
    expect(await one(`select to_char(start_time, 'HH24:MI') as t, time_label from brief_items where id = $1`, [a])).toEqual({ t: "14:00", time_label: null });
    expect(await one(`select start_time, time_label from brief_items where id = $1`, [c])).toEqual({ start_time: null, time_label: "after Jumat" });
  });
});

describe("saving meetings and follow-ups with calendar details", () => {
  it("stores start time, length and place; a typed time becomes the start time", async () => {
    await signIn("master-ea-pass");
    const today = todayLocal();
    await ea.addItem(fd({ kind: "meeting", title: "Board", start_time: "10:30", duration_min: "90", location: "HQ, 3rd floor", for_date: today }));
    await ea.addItem(fd({ kind: "meeting", title: "Typed", time_label: "2:30pm", for_date: today }));
    await ea.addItem(fd({ kind: "meeting", title: "Words", time_label: "after Jumat", duration_min: "17", for_date: today }));
    const rows = await sql(`select title, to_char(start_time,'HH24:MI') as t, duration_min, location, time_label from brief_items order by title`);
    expect(rows).toEqual([
      { title: "Board", t: "10:30", duration_min: 90, location: "HQ, 3rd floor", time_label: null },
      { title: "Typed", t: "14:30", duration_min: 30, location: null, time_label: null },
      { title: "Words", t: null, duration_min: 30, location: null, time_label: "after Jumat" },
    ]);
  });

  it("follow-ups: due time, and the On MD's calendar switch (forms without the switch leave it alone)", async () => {
    await signIn("master-ea-pass");
    await ea.addTask(fd({ title: "Internal", due_date: "2027-01-05", due_time: "15:00", cal_field: "1" }));
    await ea.addTask(fd({ title: "Quick add", due_date: "2027-01-05" }));
    await ea.addTask(fd({ title: "No date", due_time: "15:00", cal_field: "1", on_md_calendar: "on" }));
    const rows = await sql(`select title, on_md_calendar, to_char(due_time,'HH24:MI') as t from tasks order by title`);
    expect(rows).toEqual([
      { title: "Internal", on_md_calendar: false, t: "15:00" },
      { title: "No date", on_md_calendar: true, t: null },
      { title: "Quick add", on_md_calendar: true, t: null },
    ]);
  });
});

describe("the private calendar link", () => {
  async function seed() {
    const today = todayLocal();
    const sent = await makeBrief(today, { sent: true });
    const unsent = await makeBrief(addDays(today, -1));
    const old = await makeBrief(addDays(today, -20), { sent: true });
    const m1 = await makeItem(sent, { kind: "meeting", title: "Board, Q1; review", extra: { start_time: "10:30", duration_min: 60, location: "HQ" } });
    await makeItem(sent, { kind: "meeting", title: "Lunch", time_label: "after Jumat" });
    await makeItem(sent, { kind: "decision", title: "Not a meeting" });
    await makeItem(unsent, { kind: "meeting", title: "DRAFT meeting", extra: { start_time: "09:00" } });
    await makeItem(old, { kind: "meeting", title: "Too old", extra: { start_time: "09:00" } });
    const t1 = await makeTask({ title: "Pay suppliers", owner: "Amina", due_date: addDays(today, 3) });
    await makeTask({ title: "Call bank", owner: "Chris", due_date: addDays(today, 1), due_time: "15:00" });
    await makeTask({ title: "INTERNAL task", due_date: addDays(today, 1), on_md_calendar: false });
    await makeTask({ title: "Finished", due_date: addDays(today, 1), status: "done" });
    await makeTask({ title: "Far future", due_date: addDays(today, 90) });
    await makeTask({ title: "No date" });
    return { today, m1, t1 };
  }

  it("the MD's link: sent meetings and their follow-ups only, valid, with alarms", async () => {
    const { today, m1, t1 } = await seed();
    const feed = await ensureFeed("boss");
    const { res, text } = await fetchFeed(feed.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(text).toContain("X-WR-CALNAME:MD Desk");
    expect(text).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT15M");
    expect(text).toContain("X-PUBLISHED-TTL:PT15M");
    expect(text).not.toMatch(/DRAFT|Too old|INTERNAL|Finished|Far future|No date|Not a meeting/);

    const evs = parse(text);
    const by = (s: string) => evs.find((e) => e.summary.startsWith(s))!;
    expect(evs.map((e) => e.summary).sort()).toEqual(
      ["Board, Q1; review", "Follow-up: Call bank (Chris)", "Follow-up: Pay suppliers (Amina)", "Lunch (after Jumat)"].sort()
    );
    const board = by("Board");
    expect(board.uid).toBe(`meeting-${m1}@md-desk`);
    expect(board.start.toISOString()).toBe(`${today}T09:30:00.000Z`); // 10:30 Lagos
    expect(board.end.toISOString()).toBe(`${today}T10:30:00.000Z`);
    expect(board.location).toBe("HQ");
    expect(board.description).toContain(`${ORIGIN}/boss`);
    expect(triggers(board)).toEqual(["-PT30M", "-PT10M"]);

    const lunch = by("Lunch");
    expect(lunch.datetype).toBe("date");
    expect(triggers(lunch)).toEqual([]);

    const pay = by("Follow-up: Pay");
    expect(pay.uid).toBe(`followup-${t1}@md-desk`);
    expect(pay.datetype).toBe("date");
    expect(triggers(pay)).toEqual(["PT9H", "-PT6H"]);
    expect(text).toContain(`DTSTART;VALUE=DATE:${addDays(today, 3).replace(/-/g, "")}`);

    const bank = by("Follow-up: Call bank");
    expect(bank.start.toISOString()).toBe(`${addDays(today, 1)}T14:00:00.000Z`);
    expect(bank.end.getTime() - bank.start.getTime()).toBe(15 * 60_000);
    expect(triggers(bank)).toEqual(["-PT30M", "-PT10M"]);
  });

  it("an EA's link has everything: unsent meetings and internal follow-ups too", async () => {
    await seed();
    const feed = await ensureFeed("ea");
    const { text } = await fetchFeed(feed.token);
    expect(text).toContain("DRAFT meeting");
    expect(text).toContain("INTERNAL task");
    expect(text).not.toMatch(/Too old|Finished|Far future/);
    expect(text).toContain("X-WR-CALNAME:MD Desk (EA)");
  });

  it("notes which follow-ups came from a decision (EA link)", async () => {
    await signIn("master-ea-pass");
    await ea.addDecision(fd({ decision: "Open Central branch", owner: "Amina", make_task: "on", due_date: addDays(todayLocal(), 2) }));
    const feed = await ensureFeed("ea");
    const [ev] = parse((await fetchFeed(feed.token)).text);
    expect(ev.description).toContain("From the decision: Open Central branch");
  });

  it("UIDs stay the same when things change; SEQUENCE goes up; done follow-ups disappear", async () => {
    await signIn("master-ea-pass");
    const today = todayLocal();
    await ea.addItem(fd({ kind: "meeting", title: "Board", start_time: "10:30", for_date: today }));
    await ea.addTask(fd({ title: "Pay", due_date: addDays(today, 1) }));
    await ea.sendBrief(fd({ for_date: today }));
    const feed = await ensureFeed("boss");
    const before = parse((await fetchFeed(feed.token)).text);

    const item = (await one<{ id: string; version: number }>(`select id, version from brief_items`))!;
    await ea.updateItem(fd({ id: item.id, version: item.version, kind: "meeting", title: "Board (moved)", start_time: "11:00", for_date: today }));
    const after = parse((await fetchFeed(feed.token)).text);
    const b0 = before.find((e) => e.summary === "Board")!;
    const b1 = after.find((e) => e.summary === "Board (moved)")!;
    expect(b1.uid).toBe(b0.uid);
    expect(Number(b1.sequence)).toBeGreaterThan(Number(b0.sequence));
    expect(b1.start.toISOString()).toBe(`${today}T10:00:00.000Z`);
    expect(after.find((e) => e.summary.startsWith("Follow-up"))!.uid).toBe(before.find((e) => e.summary.startsWith("Follow-up"))!.uid);

    const task = (await one<{ id: string }>(`select id from tasks`))!;
    await ea.setTaskStatus(fd({ id: task.id, status: "done" }));
    expect((await fetchFeed(feed.token)).text).not.toContain("Follow-up: Pay");
    await ea.deleteTask(fd({ id: task.id }));
  });

  it("Lagos time at midnight and year end", async () => {
    const b = await makeBrief(todayLocal(), { sent: true });
    await makeItem(b, { kind: "meeting", title: "Late", extra: { start_time: "23:30", duration_min: 60 } });
    await makeItem(b, { kind: "meeting", title: "Early", extra: { start_time: "00:15" } });
    const feed = await ensureFeed("boss");
    const evs = parse((await fetchFeed(feed.token)).text);
    const d = todayLocal();
    expect(evs.find((e) => e.summary === "Late")!.start.toISOString()).toBe(`${d}T22:30:00.000Z`);
    expect(evs.find((e) => e.summary === "Early")!.start.toISOString()).toBe(`${addDays(d, -1)}T23:15:00.000Z`);
    // An all-day follow-up on 29 February ends on 1 March.
    const text = buildIcs({ name: "x", events: [{ uid: "f@md-desk", summary: "Leap", date: "2028-02-29" }] });
    expect(text).toContain("DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301");
    const y = buildIcs({ name: "x", events: [{ uid: "g@md-desk", summary: "NYE", date: "2026-12-31" }] });
    expect(y).toContain("DTEND;VALUE=DATE:20270101");
  });

  it("wrong, malformed and reset links get 404 with nothing else", async () => {
    await seed();
    for (const bad of ["nope", "x".repeat(43), "../../etc/passwd", "' or 1=1 --"]) {
      const { res } = await fetchFeed(bad);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("Not found");
    }
    const noExt = await feedRoute(new Request(`${ORIGIN}/api/calendar/abc`), { params: Promise.resolve({ file: "abc" }) });
    expect(noExt.status).toBe(404);

    const old = await ensureFeed("boss");
    await signIn("master-ea-pass");
    await resetMdCalendar();
    expect((await fetchFeed(old.token)).res.status).toBe(404);
    const fresh = (await getFeed("boss"))!;
    expect(fresh.token).not.toBe(old.token);
    expect((await fetchFeed(fresh.token)).res.status).toBe(200);
    expect(await one(`select count(*)::int as n from calendar_feeds where revoked_at is null and owner = 'boss'`)).toEqual({ n: 1 });
  });

  it("records when a calendar last fetched the link", async () => {
    const feed = await ensureFeed("boss");
    expect(feed.last_fetched_at).toBeNull();
    await fetchFeed(feed.token);
    expect((await getFeed("boss"))!.last_fetched_at).not.toBeNull();
  });

  it("says 'try later' (503) when the database is down, so calendars keep what they have", async () => {
    const feed = await ensureFeed("boss");
    await sql(`select 1`);
    const { fault } = await import("../support/helpers");
    await fault("paused");
    const { res } = await fetchFeed(feed.token);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("900");
    await fault("ok");
  }, 60_000);

  it("the other EA's link stops when they are removed; only the lead can reset other people's links", async () => {
    const lead = await signIn("master-ea-pass");
    await access.addCoEa(fd({ name: "Chris" }));
    const m = (await one<{ id: string }>(`select id from team_members`))!;
    await access.setCoEaPasscode(null, fd({ member_id: m.id, passcode: "chris-pass-4821" }));
    const co = await signIn("chris-pass-4821");
    const coFeed = await ensureFeed("co_ea", m.id);
    expect((await fetchFeed(coFeed.token)).res.status).toBe(200);

    await expectRedirect(resetMdCalendar(), "/login");
    await expectRedirect(resetCoEaCalendar(fd({ member_id: m.id })), "/login");
    expect((await resetMyCalendar()).ok).toBe(true);
    expect((await fetchFeed(coFeed.token)).res.status).toBe(404);
    const coFeed2 = (await getFeed("co_ea", m.id))!;

    useDevice(lead);
    await access.removeCoEa(fd({ member_id: m.id }));
    expect((await fetchFeed(coFeed2.token)).res.status).toBe(404);
    useDevice(co);
    await expectRedirect(resetMyCalendar(), "/login");
  });
});

describe("Add to calendar for one item", () => {
  it("needs sign-in; the MD only gets what they can see", async () => {
    const today = todayLocal();
    const sent = await makeBrief(today, { sent: true });
    const draft = await makeBrief(addDays(today, -1));
    const m = await makeItem(sent, { kind: "meeting", title: "Board", extra: { start_time: "10:30" } });
    const d = await makeItem(draft, { kind: "meeting", title: "Draft", extra: { start_time: "10:30" } });
    const internal = await makeTask({ title: "Internal", due_date: today, on_md_calendar: false });
    const get = (kind: string, id: string) => itemRoute(new Request(`${ORIGIN}/api/calendar/item?kind=${kind}&id=${id}`));

    useDevice(undefined);
    expect((await get("meeting", m)).status).toBe(401);

    await signIn("starting-md-pass");
    const ok = await get("meeting", m);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-disposition")).toContain("attachment");
    expect(parse(await ok.text())[0].summary).toBe("Board");
    expect((await get("meeting", d)).status).toBe(404);
    expect((await get("followup", internal)).status).toBe(404);
    expect((await get("meeting", "not-a-uuid")).status).toBe(404);
    expect((await get("other", m)).status).toBe(404);

    await signIn("master-ea-pass");
    expect((await get("meeting", d)).status).toBe(200);
    expect((await get("followup", internal)).status).toBe(200);
  });
});

describe("re-sending the brief", () => {
  it("tells the MD what changed", async () => {
    await signIn("master-ea-pass");
    await access.setBossPasscode(null, fd({ passcode: "md-pass-7391" }));
    const today = todayLocal();
    await ea.addItem(fd({ kind: "meeting", title: "Board", start_time: "10:30", for_date: today }));
    await ea.addItem(fd({ kind: "decision", title: "Hire chef", for_date: today }));
    await ea.sendBrief(fd({ for_date: today }));
    const first = await one<{ sent_at: Date; last_sent_at: Date }>(`select sent_at, last_sent_at from briefs`);
    // Pretend the first send was an hour ago (items too).
    await sql(`update briefs set sent_at = sent_at - interval '1 hour', last_sent_at = last_sent_at - interval '1 hour'`);
    await sql(`update brief_items set created_at = created_at - interval '1 hour', updated_at = updated_at - interval '1 hour'`);
    const board = (await one<{ id: string; version: number }>(`select id, version from brief_items where title = 'Board'`))!;
    await ea.updateItem(fd({ id: board.id, version: board.version, kind: "meeting", title: "Board", start_time: "11:00", for_date: today }));
    await ea.addItem(fd({ kind: "fyi", title: "Sales up", for_date: today }));
    // The MD's own answer is not a "change".
    await sql(`update brief_items set response = 'approve', updated_at = now(), updated_by = 'boss' where title = 'Hire chef'`);
    pushes().length = 0;
    await ea.sendBrief(fd({ for_date: today }));
    const after = await one<{ sent_at: Date; last_sent_at: Date }>(`select sent_at, last_sent_at from briefs`);
    expect(after!.sent_at.getTime()).toBe(first!.sent_at.getTime() - 3600_000); // first send time kept
    expect(after!.last_sent_at.getTime()).toBeGreaterThan(after!.sent_at.getTime());
    // (no MD phone subscribed in this test, so check the wording directly)
    const items = await sql<{ title: string; created_at: string; updated_at: string | null; updated_by: string | null }>(
      `select title, created_at, updated_at, updated_by from brief_items`
    );
    expect(whatChanged(items, new Date(first!.last_sent_at.getTime() - 3600_000).toISOString())).toBe("New: Sales up. Changed: Board.");
  });

  it("lists at most two names", () => {
    const t = "2026-12-20T08:00:00Z";
    const items = ["A", "B", "C", "D"].map((title) => ({ title, created_at: "2026-12-20T09:00:00Z", updated_at: null }));
    expect(whatChanged(items, t)).toBe("New: A, B and 2 more.");
    expect(whatChanged([{ title: "X", created_at: "2026-12-20T07:00:00Z", updated_at: null }], t)).toBe("Some details were updated.");
  });
});

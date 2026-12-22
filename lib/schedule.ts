import "server-only";
import { db, must } from "./db";
import { addDays, clock12, localDateTimeUtc, localParts, localTime, shortDate, todayLocal } from "./dates";
import { greeting, localHour } from "./greeting";
import { notify } from "./push";
import { clip } from "./ping-text";
import { logError } from "./errors";
import { signalChange } from "./live";
import { MD_ADDRESS } from "./brand";
import { getBrand } from "./brand-server";
import {
  DEFAULT_AUTO_SEND_TIME,
  DEFAULT_MD_REMINDER_TIME,
  MD_REMINDER_WINDOW_MIN,
  normaliseHhmm,
  SETTING_AUTO_SEND_TIME,
  SETTING_MD_REMINDER_TIME,
} from "./schedule-config";

// Plans sent automatically at a set time (default 7:00), and the MD's morning reminder (default 9:30).
// Both are run by the every-minute check (/api/reminders/tick, called by Supabase Cron).

export type Times = { autoSend: string; mdReminder: string };

/** The automatic times: what the lead EA saved in More › Automatic times, or the defaults in lib/schedule-config.ts. */
export async function getTimes(): Promise<Times> {
  const r = await db().from("app_settings").select("key, value").in("key", [SETTING_AUTO_SEND_TIME, SETTING_MD_REMINDER_TIME]);
  const map = new Map(((r.data ?? []) as { key: string; value: string | null }[]).map((x) => [x.key, x.value]));
  return {
    autoSend: normaliseHhmm(map.get(SETTING_AUTO_SEND_TIME)) ?? DEFAULT_AUTO_SEND_TIME,
    mdReminder: normaliseHhmm(map.get(SETTING_MD_REMINDER_TIME)) ?? DEFAULT_MD_REMINDER_TIME,
  };
}

/** "today" / "tomorrow" / "Wed 23 Dec", for a plan's date seen from a local day. */
export function dayWord(date: string, today: string): string {
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  return shortDate(date);
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Tell the MD (and the co-EA) that a plan was sent. Used by "Send now", re-sends and the automatic send. */
export async function announceBriefSent(
  date: string,
  opts: { total: number; waiting: number; resent: boolean; changes?: string; now?: Date }
) {
  const now = opts.now ?? new Date();
  const today = todayLocal(now);
  const word = dayWord(date, today);
  const isToday = word === "today";
  const need = opts.waiting ? ` · ${opts.waiting} need${opts.waiting === 1 ? "s" : ""} your decision` : "";
  const items = `${opts.total} item${opts.total === 1 ? "" : "s"}`;
  const title = opts.resent
    ? `${cap(isToday ? "today" : word)}'s plan was updated`
    : isToday
      ? `${greeting(localHour(now), (await getBrand()).mdAddress)}. Today's plan is ready`
      : `${cap(word)}'s plan is ready · ${shortDate(date)}`;
  await notify("boss", {
    title,
    body: (opts.resent ? opts.changes || "Some details were updated." : items) + need,
    url: date === addDays(today, 1) ? "/boss?day=tomorrow" : "/boss",
    tag: `brief-${date}`,
  });
  await notify("co_ea", {
    title: `${cap(isToday ? "today" : word)}'s brief was ${opts.resent ? "re-sent" : "sent"} to the MD`,
    body: items,
    url: date === addDays(today, 1) ? "/ea?day=tomorrow" : "/ea",
    tag: "brief-sent",
  });
}

type Claimed = { out_id: string; out_date: string; out_outcome: "sent" | "empty" | "missed"; out_total: number; out_waiting: number };

/**
 * Send every plan whose scheduled time has come. Each is sent exactly once (the database hands it to one
 * check only, even if two run at the same moment). An empty plan is not sent: the lead EA is told instead.
 */
export async function runScheduledSends(now = new Date()): Promise<{ sent: number; empty: number; missed: number }> {
  const today = todayLocal(now);
  const rows = must(
    await db().rpc("claim_scheduled_briefs", { p_now: now.toISOString(), p_today: today }),
    "find plans to send"
  ) as Claimed[];
  const out = { sent: 0, empty: 0, missed: 0 };
  for (const r of rows) {
    const word = dayWord(r.out_date, today);
    if (r.out_outcome === "sent") {
      out.sent++;
      await announceBriefSent(r.out_date, { total: r.out_total, waiting: r.out_waiting, resent: false, now });
      await notify("ea", {
        title: `${cap(word)}'s plan was sent to the MD`,
        body: `Sent automatically at ${localTime(now)}: ${r.out_total} item${r.out_total === 1 ? "" : "s"}.`,
        url: word === "tomorrow" ? "/ea?day=tomorrow" : "/ea",
        tag: "auto-send",
      });
    } else if (r.out_outcome === "empty") {
      out.empty++;
      await notify("ea", {
        title: `${cap(word)}'s plan was not sent: it's empty`,
        body: `Nothing was on it at ${localTime(now)}, so the automatic send was cancelled. Add items and send it yourself.`,
        url: word === "tomorrow" ? "/ea?day=tomorrow" : "/ea",
        tag: "auto-send",
      });
    } else {
      out.missed++;
      await notify("ea", {
        title: `The plan for ${shortDate(r.out_date)} was not sent`,
        body: "Its day had passed before the automatic send could run (the every-minute check wasn't running). See More › System status.",
        url: "/ea/status",
        tag: "auto-send",
      });
    }
  }
  if (rows.length) signalChange("brief");
  return out;
}

type DayItem = { kind: string; title: string; start_time: string | null; response: string | null };

const minutesOf = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

/**
 * The MD's morning reminder: "Good morning, Sir" + "Today: 3 meetings, first at 10:30 am (Supplier meeting).
 * 2 decisions waiting for you." Local time is used for the greeting and for "next" meetings.
 */
export function morningText(items: DayItem[], now: Date, mdAddress: string = MD_ADDRESS): { title: string; body: string } {
  const meetings = items.filter((i) => i.kind === "meeting");
  const timed = meetings.filter((i) => i.start_time).sort((a, b) => minutesOf(a.start_time!) - minutesOf(b.start_time!));
  const nowMin = minutesOf(localParts(now).time);
  const upcoming = timed.filter((i) => minutesOf(i.start_time!) >= nowMin);
  const n = meetings.length;
  let meetingsText: string;
  if (n === 0) meetingsText = "No meetings today.";
  else {
    const first = upcoming[0];
    const word = first && first === timed[0] ? "first" : "next";
    const at = first ? `${n === 1 ? "" : `${word} `}at ${clock12(first.start_time)} (${clip(first.title, 60)})` : "";
    meetingsText = `Today: ${n} meeting${n === 1 ? "" : "s"}${at ? `, ${at}` : ""}.`;
  }
  const waiting = items.filter((i) => i.kind === "decision" && !i.response).length;
  const decisionsText = waiting ? ` ${waiting} decision${waiting === 1 ? "" : "s"} waiting for you.` : "";
  return { title: greeting(localHour(now), mdAddress), body: meetingsText + decisionsText };
}

export type MorningResult = "not_time" | "already_done" | "md" | "ea_not_sent";

/**
 * Once a day, at the reminder time (default 9:30): remind the MD about today's sent plan, or, if it hasn't
 * been sent, tell the lead EA instead. Runs only once per day (and time), even if two checks overlap.
 */
export async function runMorningReminder(now = new Date(), timesIn?: Times): Promise<MorningResult> {
  const times = timesIn ?? (await getTimes());
  const today = todayLocal(now);
  const at = localDateTimeUtc(today, times.mdReminder).getTime();
  if (now.getTime() < at || now.getTime() - at > MD_REMINDER_WINDOW_MIN * 60_000) return "not_time";
  const claim = await db()
    .from("app_settings")
    .insert({ key: `md_morning:${today}:${times.mdReminder}`, value: now.toISOString() });
  if (claim.error) {
    if (claim.error.code === "23505") return "already_done";
    throw new Error(`Database error while trying to claim the morning reminder: ${claim.error.message}`);
  }
  const brief = must(
    await db().from("briefs").select("id, sent_at, scheduled_send_at").eq("brief_date", today).maybeSingle(),
    "load today's plan"
  ) as { id: string; sent_at: string | null; scheduled_send_at: string | null } | null;
  if (brief?.sent_at) {
    const items = must(
      await db().from("brief_items").select("kind, title, start_time, response").eq("brief_id", brief.id),
      "load today's plan"
    ) as DayItem[];
    await notify("boss", { ...morningText(items, now, (await getBrand()).mdAddress), url: "/boss", tag: "md-morning" });
    return "md";
  }
  await notify("ea", {
    title: "Today's plan hasn't been sent yet.",
    body: brief?.scheduled_send_at
      ? `It's scheduled for ${localTime(brief.scheduled_send_at)}. The MD didn't get the ${clock12(times.mdReminder)} reminder.`
      : `The MD didn't get the ${clock12(times.mdReminder)} reminder. Send it from the Today screen.`,
    url: "/ea",
    tag: "md-morning-ea",
  });
  return "ea_not_sent";
}

/** Both of the above, for the every-minute check. A problem in one never stops the other or the reminders. */
export async function runDailyJobs(now = new Date()) {
  const result: { plans?: Awaited<ReturnType<typeof runScheduledSends>>; morning?: MorningResult } = {};
  try {
    result.plans = await runScheduledSends(now);
  } catch (err) {
    console.error("runScheduledSends failed", err);
    await logError("schedule", "/api/reminders/tick", err);
  }
  try {
    result.morning = await runMorningReminder(now);
  } catch (err) {
    console.error("runMorningReminder failed", err);
    await logError("schedule", "/api/reminders/tick", err);
  }
  return result;
}

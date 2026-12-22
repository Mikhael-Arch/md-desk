import "server-only";
import { randomBytes } from "crypto";
import { db, must } from "./db";
import { addDays, localDateTimeUtc, TIME_ZONE, todayLocal } from "./dates";
import type { BriefItem, Task } from "./data";
import {
  ALLDAY_FOLLOWUP_ALERTS,
  DEFAULT_DURATION,
  FEED_FUTURE_DAYS,
  FEED_PAST_DAYS,
  FEED_REFRESH,
  MEETING_ALERTS_MIN,
  TIMED_FOLLOWUP_ALERTS_MIN,
  TIMED_FOLLOWUP_LENGTH_MIN,
} from "./calendar-config";
import { buildIcs, type IcsEvent } from "./ics";
import { APP_NAME } from "./brand";
import { getBrand } from "./brand-server";

// Private calendar links. Each person has at most one live link; "Reset" makes a new one and the old one stops working.
// The link itself is the secret (like a private Google Calendar address), so it is long and random.

export type FeedOwner = "boss" | "ea" | "co_ea";
export type Feed = { id: string; owner: FeedOwner; member_id: string | null; token: string; created_at: string; last_fetched_at: string | null };

const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
const newToken = () => randomBytes(32).toString("base64url"); // 43 characters

function live(owner: FeedOwner, memberId: string | null) {
  let q = db().from("calendar_feeds").select("id, owner, member_id, token, created_at, last_fetched_at").eq("owner", owner).is("revoked_at", null);
  q = memberId ? q.eq("member_id", memberId) : q.is("member_id", null);
  return q;
}

export async function getFeed(owner: FeedOwner, memberId: string | null = null): Promise<Feed | null> {
  const rows = must(await live(owner, memberId).limit(1), "load the calendar link") as Feed[];
  return rows[0] ?? null;
}

/** The person's live link, made the first time it's needed. */
export async function ensureFeed(owner: FeedOwner, memberId: string | null = null): Promise<Feed> {
  const existing = await getFeed(owner, memberId);
  if (existing) return existing;
  const res = await db()
    .from("calendar_feeds")
    .insert({ owner, member_id: memberId, token: newToken() })
    .select("id, owner, member_id, token, created_at, last_fetched_at")
    .maybeSingle();
  if (res.error?.code === "23505") {
    // Two pages made one at the same moment: use the one that won.
    const again = await getFeed(owner, memberId);
    if (again) return again;
  }
  return must(res, "make the calendar link") as Feed;
}

/** Stop the old link working and make a new one. */
export async function resetFeed(owner: FeedOwner, memberId: string | null = null): Promise<Feed> {
  let q = db().from("calendar_feeds").update({ revoked_at: new Date().toISOString() }).eq("owner", owner).is("revoked_at", null);
  q = memberId ? q.eq("member_id", memberId) : q.is("member_id", null);
  must(await q, "reset the calendar link");
  return ensureFeed(owner, memberId);
}

/** Find a live link by its secret part. Wrong, old or malformed links give null. */
export async function feedByToken(token: string): Promise<Feed | null> {
  if (!TOKEN_RE.test(token)) return null;
  const rows = must(
    await db().from("calendar_feeds").select("id, owner, member_id, token, created_at, last_fetched_at").eq("token", token).is("revoked_at", null).limit(1),
    "check the calendar link"
  ) as Feed[];
  const feed = rows[0];
  if (!feed) return null;
  if (feed.owner === "co_ea") {
    const m = (await db().from("team_members").select("active").eq("id", feed.member_id ?? "").maybeSingle()).data;
    if (!m?.active) return null;
  }
  return feed;
}

export function feedUrls(origin: string, token: string) {
  const https = `${origin}/api/calendar/${token}.ics`;
  return { https, webcal: https.replace(/^https?:/, "webcal:") };
}

// ─── Events ────────────────────────────────────────────────────────

type Viewer = "boss" | "ea";
type MeetingRow = Pick<BriefItem, "id" | "title" | "detail" | "time_label" | "start_time" | "duration_min" | "location" | "created_at" | "updated_at" | "version">;
type TaskRow = Pick<Task, "id" | "title" | "detail" | "owner" | "due_date" | "due_time" | "status" | "created_at" | "updated_at" | "version"> & {
  on_md_calendar?: boolean;
};

const modified = (r: { updated_at?: string | null; created_at: string }) => new Date(r.updated_at ?? r.created_at);

export function meetingEvent(m: MeetingRow, date: string, origin: string, viewer: Viewer): IcsEvent {
  const link = `${origin}${viewer === "boss" ? "/boss" : "/ea"}`;
  const base = {
    uid: `meeting-${m.id}@md-desk`,
    description: [m.detail, `Open ${APP_NAME}: ${link}`].filter(Boolean).join("\n\n"),
    location: m.location ?? null,
    url: link,
    sequence: m.version ?? 0,
    lastModified: modified(m),
  };
  if (m.start_time) {
    const start = localDateTimeUtc(date, m.start_time);
    const end = new Date(start.getTime() + (m.duration_min || DEFAULT_DURATION) * 60_000);
    const summary = m.time_label ? `${m.title} (${m.time_label})` : m.title;
    return { ...base, summary, start, end, alarms: MEETING_ALERTS_MIN.map((min) => ({ minutesBefore: min, description: m.title })) };
  }
  // No exact time ("after Jumat"): an all-day entry so it's still on the day, without alerts.
  return { ...base, summary: m.time_label ? `${m.title} (${m.time_label})` : m.title, date };
}

export function followUpEvent(t: TaskRow, origin: string, viewer: Viewer, fromDecision?: string | null): IcsEvent {
  const link = `${origin}${viewer === "boss" ? "/boss" : "/ea/followups"}`;
  const summary = `Follow-up: ${t.title}${t.owner ? ` (${t.owner})` : ""}`;
  const base = {
    uid: `followup-${t.id}@md-desk`,
    summary,
    description: [t.detail, fromDecision ? `From the decision: ${fromDecision}` : null, `Open ${APP_NAME}: ${link}`].filter(Boolean).join("\n\n"),
    url: link,
    sequence: t.version ?? 0,
    lastModified: modified(t),
  };
  if (t.due_time) {
    const start = localDateTimeUtc(t.due_date!, t.due_time);
    return {
      ...base,
      start,
      end: new Date(start.getTime() + TIMED_FOLLOWUP_LENGTH_MIN * 60_000),
      alarms: TIMED_FOLLOWUP_ALERTS_MIN.map((min) => ({ minutesBefore: min, description: summary })),
    };
  }
  return {
    ...base,
    date: t.due_date!,
    alarms: ALLDAY_FOLLOWUP_ALERTS.map((a) => ({ minutesBefore: -(a.dayOffset * 24 * 60 + a.hour * 60), description: summary })),
  };
}

const MEETING_COLS = "id, brief_id, title, detail, time_label, start_time, duration_min, location, created_at, updated_at, version";
const TASK_COLS = "id, title, detail, owner, due_date, due_time, status, on_md_calendar, created_at, updated_at, version";

/**
 * Everything on one person's calendar link.
 * MD: meetings from SENT briefs, and open follow-ups marked "On MD's calendar".
 * EAs: all meetings (sent or not), all open follow-ups (internal ones too), noting which came from a decision.
 */
export async function feedEvents(owner: FeedOwner, origin: string, today = todayLocal()): Promise<IcsEvent[]> {
  const viewer: Viewer = owner === "boss" ? "boss" : "ea";
  const from = addDays(today, -FEED_PAST_DAYS);
  const to = addDays(today, FEED_FUTURE_DAYS);

  let bq = db().from("briefs").select("id, brief_date").gte("brief_date", from).lte("brief_date", to);
  if (viewer === "boss") bq = bq.not("sent_at", "is", null);
  let tq = db().from("tasks").select(TASK_COLS).neq("status", "done").gte("due_date", from).lte("due_date", to).order("due_date").limit(2000);
  if (viewer === "boss") tq = tq.eq("on_md_calendar", true);

  const [briefs, tasks] = await Promise.all([bq, tq]);
  const briefRows = must(briefs, "load briefs for the calendar") as { id: string; brief_date: string }[];
  const taskRows = must(tasks, "load follow-ups for the calendar") as TaskRow[];

  const events: IcsEvent[] = [];
  if (briefRows.length) {
    const dateOf = new Map(briefRows.map((b) => [b.id, b.brief_date]));
    const meetings = must(
      await db().from("brief_items").select(MEETING_COLS).eq("kind", "meeting").in("brief_id", [...dateOf.keys()]).order("created_at").limit(5000),
      "load meetings for the calendar"
    ) as (MeetingRow & { brief_id: string })[];
    for (const m of meetings) events.push(meetingEvent(m, dateOf.get(m.brief_id)!, origin, viewer));
  }

  let decisionFor = new Map<string, string>();
  if (viewer === "ea" && taskRows.length) {
    const ds = must(
      await db().from("decisions").select("decision, follow_up_task_id").in("follow_up_task_id", taskRows.map((t) => t.id)),
      "load decisions for the calendar"
    ) as { decision: string; follow_up_task_id: string }[];
    decisionFor = new Map(ds.map((d) => [d.follow_up_task_id, d.decision]));
  }
  for (const t of taskRows) events.push(followUpEvent(t, origin, viewer, decisionFor.get(t.id)));
  return events;
}

export async function feedIcs(feed: Feed, origin: string, today = todayLocal()): Promise<string> {
  const events = await feedEvents(feed.owner, origin, today);
  const title = (await getBrand()).calendarTitle;
  const name = feed.owner === "boss" ? title : `${title} (EA)`;
  return buildIcs({ name, refresh: FEED_REFRESH, timezone: TIME_ZONE, events });
}

/** Note when a phone last fetched the link (shown in Manage access, to help when "it isn't updating"). */
export async function markFetched(feed: Feed) {
  await db().from("calendar_feeds").update({ last_fetched_at: new Date().toISOString() }).eq("id", feed.id);
}

import "server-only";
import { db, must } from "./db";
import { addDays, localMidnightUtc, todayLocal } from "./dates";
import { sortItems, type Brief, type BriefItem, type Decision, type Task } from "./data";

/** How many days one page of "Past days" covers. */
export const PAST_DAYS_PAGE = 30;
const SEARCH_MAX = 100;

/** Who is looking. The MD only ever sees sent plans and nothing EA-only. */
export type Viewer = "boss" | "ea";

/** Follow-ups the EA switched off the MD's calendar are internal: the MD never sees them. */
export function mdCanSee(t: Pick<Task, "on_md_calendar">): boolean {
  return t.on_md_calendar !== false;
}

export type DayCard = {
  date: string;
  brief: Brief;
  items: BriefItem[];
  closed: Task[];
  summarySent: boolean;
};

function closedOn(t: Task): string {
  return todayLocal(new Date(t.done_at as string));
}

/**
 * One page of past days for the list: days with a SENT brief, before `before` (exclusive) and
 * within PAST_DAYS_PAGE days of it, newest first. Today is never included.
 */
export async function listPastDays(opts: { before?: string; today?: string } = {}): Promise<{
  days: DayCard[];
  from: string;
  before: string;
  hasOlder: boolean;
}> {
  const today = opts.today ?? todayLocal();
  const before = opts.before && opts.before < today ? opts.before : today;
  const from = addDays(before, -PAST_DAYS_PAGE);

  const briefs = must(
    await db()
      .from("briefs")
      .select("*")
      .not("sent_at", "is", null)
      .gte("brief_date", from)
      .lt("brief_date", before)
      .order("brief_date", { ascending: false }),
    "load past days"
  ) as Brief[];

  const [itemsRes, closedRes, summariesRes, olderRes] = await Promise.all([
    briefs.length
      ? db().from("brief_items").select("*").in("brief_id", briefs.map((b) => b.id)).order("created_at")
      : Promise.resolve({ data: [], error: null }),
    db()
      .from("tasks")
      .select("*")
      .eq("status", "done")
      .gte("done_at", localMidnightUtc(from))
      .lt("done_at", localMidnightUtc(before))
      .order("done_at"),
    db().from("day_summaries").select("summary_date").not("sent_at", "is", null).gte("summary_date", from).lt("summary_date", before),
    db().from("briefs").select("id", { count: "exact", head: true }).not("sent_at", "is", null).lt("brief_date", from),
  ]);
  const items = must(itemsRes, "load past items") as BriefItem[];
  const closed = (must(closedRes, "load closed follow-ups") as Task[]).filter(mdCanSee);
  const summaries = new Set((must(summariesRes, "load summaries") as { summary_date: string }[]).map((s) => s.summary_date));
  if (olderRes.error) throw new Error(`Database error while trying to check for older days: ${olderRes.error.message}`);

  // Group once (not once per day), so a busy month stays fast.
  const itemsBy = new Map<string, BriefItem[]>();
  for (const i of items) itemsBy.set(i.brief_id, [...(itemsBy.get(i.brief_id) ?? []), i]);
  const closedBy = new Map<string, Task[]>();
  for (const t of closed) {
    const d = closedOn(t);
    closedBy.set(d, [...(closedBy.get(d) ?? []), t]);
  }
  const days = briefs.map((brief) => ({
    date: brief.brief_date,
    brief,
    items: sortItems(itemsBy.get(brief.id) ?? []),
    closed: closedBy.get(brief.brief_date) ?? [],
    summarySent: summaries.has(brief.brief_date),
  }));
  return { days, from, before, hasOlder: (olderRes.count ?? 0) > 0 };
}

export type SearchHit = { date: string; items: BriefItem[] };

/** Search titles, details and the MD's notes on SENT plans before today. Case-insensitive, plain text (no wildcards). */
export async function searchPastDays(query: string, opts: { today?: string } = {}): Promise<SearchHit[]> {
  const today = opts.today ?? todayLocal();
  const q = query.replace(/\s+/g, " ").trim().slice(0, 100);
  if (q.length < 2) return [];
  const rows = must(
    await db().rpc("search_past_items", { search: q, before_date: today, max_rows: SEARCH_MAX }),
    "search past days"
  ) as { item_id: string; brief_date: string }[];
  if (rows.length === 0) return [];
  const items = must(
    await db().from("brief_items").select("*").in("id", rows.map((r) => r.item_id)),
    "load search results"
  ) as BriefItem[];
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: SearchHit[] = [];
  for (const r of rows) {
    const item = byId.get(r.item_id);
    if (!item) continue;
    let hit = out.find((h) => h.date === r.brief_date);
    if (!hit) out.push((hit = { date: r.brief_date, items: [] }));
    hit.items.push(item);
  }
  return out;
}

export type FullDay = {
  date: string;
  brief: Brief | null;
  items: BriefItem[];
  closed: Task[];
  decisions: Decision[];
  summary: { body: string; sent_at: string | null } | null;
};

/**
 * Everything about one day. For the MD: only if that day's plan was sent and the day is over
 * (today lives on the main screen), and never anything EA-only. Returns null when there's nothing they may see.
 */
export async function getDay(date: string, viewer: Viewer, opts: { today?: string } = {}): Promise<FullDay | null> {
  const today = opts.today ?? todayLocal();
  if (viewer === "boss" && date >= today) return null;

  const brief = must(await db().from("briefs").select("*").eq("brief_date", date).maybeSingle(), "load the brief") as Brief | null;
  if (viewer === "boss" && !brief?.sent_at) return null;

  const [itemsRes, closedRes, decisionsRes, summaryRes] = await Promise.all([
    brief ? db().from("brief_items").select("*").eq("brief_id", brief.id).order("created_at") : Promise.resolve({ data: [], error: null }),
    db()
      .from("tasks")
      .select("*")
      .eq("status", "done")
      .gte("done_at", localMidnightUtc(date))
      .lt("done_at", localMidnightUtc(addDays(date, 1)))
      .order("done_at"),
    db().from("decisions").select("*").eq("decided_on", date).order("created_at"),
    db().from("day_summaries").select("body, sent_at").eq("summary_date", date).maybeSingle(),
  ]);
  let closed = must(closedRes, "load closed follow-ups") as Task[];
  let summary = must(summaryRes, "load the summary") as FullDay["summary"];
  if (viewer === "boss") {
    closed = closed.filter(mdCanSee);
    if (!summary?.sent_at) summary = null;
  }
  return {
    date,
    brief,
    items: sortItems(must(itemsRes, "load the items") as BriefItem[]),
    closed,
    decisions: must(decisionsRes, "load decisions") as Decision[],
    summary,
  };
}

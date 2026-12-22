import "server-only";
import { db, must, mustOne } from "./db";
import { addDays, clock12, timeToMinutes, todayLocal } from "./dates";

export type Kind = "meeting" | "decision" | "fyi";
export type Response = "approve" | "discuss" | "delegate";

export type BriefItem = {
  id: string;
  brief_id: string;
  kind: Kind;
  time_label: string | null;
  /** Start time for the calendar ("HH:MM:SS", local time), duration in minutes, and place. */
  start_time?: string | null;
  duration_min?: number | null;
  location?: string | null;
  title: string;
  detail: string | null;
  response: Response | null;
  response_note: string | null;
  delegate_to: string | null;
  responded_at: string | null;
  follow_up_task_id: string | null;
  carried_from: string | null;
  created_at: string;
  updated_at?: string | null;
} & Stamps &
  Moved & { original_start_time?: string | null; original_time_label?: string | null };

/** Set when the MD or an EA changed the time with "Change time" (see lib/moves.ts). */
export type Moved = { moved_at?: string | null; moved_by?: string | null; moved_by_member?: string | null };

/** Who added / last changed a row, and its edit counter (see lib/team.ts). */
export type Stamps = {
  created_by?: string | null;
  created_by_member?: string | null;
  updated_by?: string | null;
  updated_by_member?: string | null;
  version?: number;
};

export type Brief = {
  id: string;
  brief_date: string;
  note: string | null;
  sent_at: string | null;
  last_sent_at?: string | null;
  /** When it will be sent automatically (null = not scheduled), and what the automatic send did. */
  scheduled_send_at?: string | null;
  auto_send_status?: "sent" | "empty" | "missed" | null;
  created_at: string;
};

export type Task = {
  id: string;
  title: string;
  detail: string | null;
  owner: string | null;
  due_date: string | null;
  /** Optional time on the due date ("HH:MM:SS"): makes a 15-minute calendar event instead of an all-day one. */
  due_time?: string | null;
  priority: "high" | "normal" | "low";
  status: "open" | "in_progress" | "blocked" | "done";
  source: string | null;
  done_at: string | null;
  on_md_calendar?: boolean;
  created_at: string;
  updated_at: string;
} & Stamps &
  Moved & { original_due_date?: string | null; original_due_time?: string | null };

export type Decision = {
  id: string;
  decided_on: string;
  decision: string;
  context: string | null;
  owner: string | null;
  follow_up_task_id: string | null;
  created_at: string;
} & Stamps;

export const KIND_LABEL: Record<Kind, string> = { meeting: "Meeting", decision: "Needs decision", fyi: "For your info" };
export const RESPONSE_LABEL: Record<Response, string> = { approve: "Approved", discuss: "Discuss", delegate: "Delegated" };
export const STATUS_LABEL: Record<Task["status"], string> = {
  open: "Open",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
};

/** The MD's answer in words, for past days: "Approved", "Discussed", "Delegated to Chris" (the screens add the icon). */
export function answerText(i: Pick<BriefItem, "response" | "delegate_to">): string {
  if (i.response === "approve") return "Approved";
  if (i.response === "discuss") return "Discussed";
  if (i.response === "delegate") return `Delegated${i.delegate_to ? ` to ${i.delegate_to}` : ""}`;
  return "";
}

/** The time shown for an item: "10:30 am", "10:30 am (after Jumat)", or just the typed note. */
export function itemTime(i: Pick<BriefItem, "time_label"> & { start_time?: string | null }): string {
  if (i.start_time) return i.time_label ? `${clock12(i.start_time)} (${i.time_label})` : clock12(i.start_time);
  return i.time_label ?? "";
}

function itemMinutes(i: Pick<BriefItem, "time_label"> & { start_time?: string | null }): number | null {
  if (i.start_time) {
    const [h, m] = i.start_time.split(":").map(Number);
    return h * 60 + m;
  }
  return timeToMinutes(i.time_label);
}

const KIND_ORDER: Record<Kind, number> = { decision: 0, meeting: 1, fyi: 2 };

/** Decisions first, then meetings by time, then FYIs. Items without a time keep the order they were added. */
export function sortItems(items: BriefItem[]): BriefItem[] {
  return [...items].sort((a, b) => {
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    const ta = itemMinutes(a) ?? 24 * 60;
    const tb = itemMinutes(b) ?? 24 * 60;
    if (ta !== tb) return ta - tb;
    return a.created_at.localeCompare(b.created_at);
  });
}

/** Sort follow-ups: overdue and soonest first, high priority first on the same day, undated last. */
export function sortTasks(tasks: Task[]): Task[] {
  const pr = { high: 0, normal: 1, low: 2 };
  return [...tasks].sort((a, b) => {
    const da = a.due_date ?? "9999-12-31";
    const dbb = b.due_date ?? "9999-12-31";
    if (da !== dbb) return da.localeCompare(dbb);
    if (a.priority !== b.priority) return pr[a.priority] - pr[b.priority];
    return a.created_at.localeCompare(b.created_at);
  });
}

/** True when the database is missing a function from the latest SQL (it hasn't been run yet): use the old way. */
export function missingFunction(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === "PGRST202" || error.code === "42883" || /Could not find the function/i.test(error.message ?? ""));
}

export type DayPlan = { brief: Brief | null; items: BriefItem[]; moves: TimeChangeRow[] };
export type TimeChangeRow = {
  id: string;
  item_id: string;
  from_date: string | null;
  from_time: string | null;
  from_label: string | null;
  to_date: string;
  to_time: string | null;
  note: string | null;
  changed_by: "ea" | "co_ea" | "boss";
  changed_by_member: string | null;
  created_at: string;
};

/**
 * One day's plan: the brief, its items (sorted) and the time changes of its moved meetings, in ONE database trip
 * (md_day). sentOnly: only if it has been sent (the MD's screens).
 */
export async function getBrief(date: string, opts: { sentOnly?: boolean } = {}): Promise<DayPlan> {
  const { data, error } = await db().rpc("md_day", { p_date: date, p_sent_only: !!opts.sentOnly });
  if (!error) {
    const d = data as { brief: Brief | null; items: BriefItem[]; moves: TimeChangeRow[] };
    return { brief: d.brief, items: sortItems(d.items ?? []), moves: d.moves ?? [] };
  }
  if (!missingFunction(error)) throw new Error(`Database error while trying to load the brief: ${error.message}`);
  // A database that is missing the newer md_day function: the old two-step way.
  let bq = db().from("briefs").select("*").eq("brief_date", date);
  if (opts.sentOnly) bq = bq.not("sent_at", "is", null);
  const brief = must(await bq.maybeSingle(), "load the brief") as Brief | null;
  if (!brief) return { brief: null, items: [], moves: [] };
  const items = must(
    await db().from("brief_items").select("*").eq("brief_id", brief.id).order("created_at"),
    "load the brief items"
  ) as BriefItem[];
  const moved = items.filter((i) => i.moved_at).map((i) => i.id);
  const moves = moved.length
    ? (must(
        await db().from("time_changes").select("*").in("item_id", moved).order("created_at", { ascending: false }),
        "load time changes"
      ) as TimeChangeRow[])
    : [];
  return { brief, items: sortItems(items), moves };
}

/** Get (or create) the brief for a date and return its id. */
export async function ensureBrief(date = todayLocal()): Promise<string> {
  const existing = must(await db().from("briefs").select("id").eq("brief_date", date).maybeSingle(), "find the brief");
  if (existing) return existing.id;
  const res = await db().from("briefs").insert({ brief_date: date }).select("id").single();
  if (res.error) {
    // Two taps at the same moment: the other one created it.
    const again = mustOne(await db().from("briefs").select("id").eq("brief_date", date).single(), "find the brief");
    return again.id;
  }
  return res.data.id;
}

/** Names that have been given follow-ups before, most used first (for quick picking). */
export async function knownOwners(limit = 12, opts: { forMd?: boolean } = {}): Promise<string[]> {
  let q = db().from("tasks").select("owner").not("owner", "is", null);
  if (opts.forMd) q = q.eq("on_md_calendar", true); // names from internal follow-ups stay with the EAs
  const { data } = await q.order("created_at", { ascending: false }).limit(300);
  const counts = new Map<string, { name: string; n: number }>();
  for (const r of data ?? []) {
    const name = String(r.owner).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const c = counts.get(key);
    if (c) c.n++;
    else counts.set(key, { name, n: 1 });
  }
  return [...counts.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, limit)
    .map((c) => c.name);
}

/**
 * Items from the most recent earlier brief that still need bringing forward into `today` (any day: today or tomorrow):
 * - if that brief was sent: decisions with no answer yet, or marked "Discuss";
 * - if it was never sent (e.g. made late at night and not sent before midnight): all of its items.
 * Skips anything already carried in. One database trip (md_carry_candidates).
 */
export async function carryOverCandidates(today = todayLocal()): Promise<{ from: string | null; items: BriefItem[]; unsent: boolean }> {
  const { data, error } = await db().rpc("md_carry_candidates", { p_date: today });
  if (!error) {
    const d = data as { from: string | null; unsent: boolean; items: BriefItem[] };
    return { from: d.from, items: d.items ?? [], unsent: !!d.from && d.unsent };
  }
  if (!missingFunction(error)) throw new Error(`Database error while trying to find the previous brief: ${error.message}`);
  return carryOverCandidatesOld(today);
}

async function carryOverCandidatesOld(today: string) {
  const prev = must(
    await db()
      .from("briefs")
      .select("id, brief_date, sent_at")
      .lt("brief_date", today)
      .order("brief_date", { ascending: false })
      .limit(1)
      .maybeSingle(),
    "find the previous brief"
  ) as { id: string; brief_date: string; sent_at: string | null } | null;
  if (!prev) return { from: null, items: [] as BriefItem[], unsent: false };
  const unsent = !prev.sent_at;

  let q = db().from("brief_items").select("*").eq("brief_id", prev.id).order("created_at");
  if (!unsent) q = q.eq("kind", "decision");
  const items = must(await q, "load the previous brief") as BriefItem[];
  const open = unsent ? items : items.filter((i) => i.response === null || i.response === "discuss");
  if (open.length === 0) return { from: prev.brief_date, items: [], unsent };

  const todayBrief = must(await db().from("briefs").select("id").eq("brief_date", today).maybeSingle(), "find today");
  let already = new Set<string>();
  if (todayBrief) {
    const carried = must(
      await db().from("brief_items").select("carried_from").eq("brief_id", todayBrief.id).not("carried_from", "is", null),
      "check carried items"
    ) as { carried_from: string }[];
    already = new Set(carried.map((c) => c.carried_from));
  }
  return { from: prev.brief_date, items: open.filter((i) => !already.has(i.id)), unsent };
}

export function isOverdue(t: Pick<Task, "due_date" | "status">, today = todayLocal()) {
  return !!t.due_date && t.due_date < today && t.status !== "done";
}

export function tomorrow() {
  return addDays(todayLocal(), 1);
}

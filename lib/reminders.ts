import "server-only";
import { db, must } from "./db";
import { todayLocal } from "./dates";
import { logError } from "./errors";
import { notify, notifyMember, type PushResult } from "./push";
import { localMoment, localParts, whenLabel } from "./reschedule";
import { clip } from "./ping-text";
import { activeCoEas, flushActivity, setSetting } from "./team";
import { runDailyJobs } from "./schedule";

// Push reminders at an item's NEW time, after the MD or an EA moved it:
// 10 minutes before and at the start, to the MD (if they can see the item), the lead EA, and the co-EA
// if they added, pinged or changed the item. Stored in scheduled_notifications and sent by
// /api/reminders/tick, which Supabase Cron calls every minute (see the 2026-12-21 migration).

export type ItemKind = "meeting" | "followup";

/** Minutes before the start: 10 minutes before, and at the start. */
export const REMINDER_OFFSETS_MIN = [10, 0] as const;
/** A reminder more than this late is not sent (it's marked "missed"). */
export const LATE_CUTOFF_MIN = 15;
/** A failed send is tried once more on the next tick. */
export const MAX_ATTEMPTS = 2;
/** System status warns when the every-minute check hasn't run for this long. */
export const TICK_STALE_MIN = 10;
export const TICK_SETTING = "reminder_tick_last";

type Recipient = { recipient: "boss" | "ea" | "co_ea"; recipient_member: string | null };

type Target = {
  kind: ItemKind;
  id: string;
  title: string;
  date: string | null;
  time: string | null;
  /** Reminders only exist for items that were moved, still have a time, and aren't done. */
  active: boolean;
  mdSees: boolean;
  /** The time before the first move ("2:00 pm", "after Jumat"), or null if it's back where it started. */
  original: string | null;
  members: (string | null | undefined)[];
};

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);

async function loadTarget(kind: ItemKind, id: string, today: string): Promise<Target | null> {
  if (kind === "meeting") {
    const it = must(
      await db()
        .from("brief_items")
        .select("id, kind, title, brief_id, start_time, original_start_time, original_time_label, moved_at, created_by_member, updated_by_member, moved_by_member")
        .eq("id", id)
        .maybeSingle(),
      "load the meeting"
    ) as Record<string, string | null> | null;
    if (!it || it.kind !== "meeting") return null;
    const br = must(await db().from("briefs").select("brief_date, sent_at").eq("id", it.brief_id!).maybeSingle(), "load the brief") as {
      brief_date: string;
      sent_at: string | null;
    } | null;
    if (!br) return null;
    const time = hhmm(it.start_time);
    const origTime = hhmm(it.original_start_time);
    const original = origTime ? (origTime === time ? null : whenLabel(br.brief_date, origTime, br.brief_date)) : it.original_time_label;
    return {
      kind,
      id,
      title: it.title!,
      date: br.brief_date,
      time,
      active: !!it.moved_at && !!time && br.brief_date >= today,
      mdSees: !!br.sent_at,
      original,
      members: [it.created_by_member, it.updated_by_member, it.moved_by_member],
    };
  }
  const t = must(
    await db()
      .from("tasks")
      .select("id, title, status, due_date, due_time, on_md_calendar, original_due_date, original_due_time, moved_at, created_by_member, updated_by_member, moved_by_member")
      .eq("id", id)
      .maybeSingle(),
    "load the follow-up"
  ) as (Record<string, string | null> & { on_md_calendar: boolean }) | null;
  if (!t) return null;
  const time = hhmm(t.due_time);
  const oDate = t.original_due_date;
  const oTime = hhmm(t.original_due_time);
  const same = oDate === t.due_date && oTime === time;
  return {
    kind,
    id,
    title: t.title!,
    date: t.due_date,
    time,
    active: !!t.moved_at && !!time && !!t.due_date && t.status !== "done",
    mdSees: t.on_md_calendar !== false,
    original: !oDate || same ? null : whenLabel(oDate, oTime, t.due_date ?? today),
    members: [t.created_by_member, t.updated_by_member, t.moved_by_member],
  };
}

/** The co-EAs to remind: those who added, changed, moved or pinged the item (and are still active). */
async function coEaRecipients(target: Target): Promise<string[]> {
  const [pings, moves, active] = await Promise.all([
    db().from("pings").select("sent_by_member").eq("item_id", target.id).not("sent_by_member", "is", null),
    db().from("time_changes").select("changed_by_member").eq("item_id", target.id).not("changed_by_member", "is", null),
    activeCoEas(),
  ]);
  const ids = new Set<string>();
  for (const m of target.members) if (m) ids.add(m);
  for (const p of (must(pings, "check who pinged") as { sent_by_member: string }[])) ids.add(p.sent_by_member);
  for (const c of (must(moves, "check who moved it") as { changed_by_member: string }[])) ids.add(c.changed_by_member);
  return active.filter((m) => ids.has(m.id)).map((m) => m.id);
}

function itemUrl(kind: ItemKind, id: string, recipient: Recipient["recipient"]): string {
  if (recipient === "boss") return `/boss/item/${kind}/${id}`;
  return kind === "meeting" ? `/ea#item-${id}` : `/ea/followups#task-${id}`;
}

/** "Supplier meeting at 2:45 pm (moved from 2:00 pm), in 10 minutes." */
export function reminderText(t: Pick<Target, "kind" | "title" | "date" | "time" | "original">, minutesBefore: number, sendAt: Date) {
  const what = t.kind === "meeting" ? t.title : `Follow-up: ${t.title}`;
  const at = whenLabel(t.date!, t.time, localParts(sendAt).date);
  const moved = t.original ? ` (moved from ${t.original})` : "";
  const body =
    minutesBefore > 0
      ? `${clip(what, 120)} at ${at}${moved}, in ${minutesBefore} minutes.`
      : `${clip(what, 120)} at ${at}${moved} is ${t.kind === "meeting" ? "starting" : "due"} now.`;
  const title = minutesBefore > 0 ? `In ${minutesBefore} minutes: ${clip(t.title, 50)}` : `Now: ${clip(t.title, 60)}`;
  return { title, body };
}

/**
 * Work out an item's reminders again from how it is now: the old pending ones are cancelled and new ones added
 * (none if it isn't moved, has no time, is done, or the times have passed). Never throws: a reminder problem
 * must not break the save that triggered it.
 */
export async function rescheduleReminders(kind: ItemKind, id: string, now = new Date()): Promise<number> {
  try {
    const target = await loadTarget(kind, id, todayLocal(now));
    const rows: Record<string, string | null>[] = [];
    if (target?.active && target.date && target.time) {
      const start = localMoment(target.date, target.time);
      const recipients: Recipient[] = [
        ...(target.mdSees ? [{ recipient: "boss" as const, recipient_member: null }] : []),
        { recipient: "ea", recipient_member: null },
        ...(await coEaRecipients(target)).map((m) => ({ recipient: "co_ea" as const, recipient_member: m })),
      ];
      for (const before of REMINDER_OFFSETS_MIN) {
        const sendAt = new Date(start.getTime() - before * 60_000);
        if (sendAt.getTime() <= now.getTime()) continue; // already past: nothing to remind
        const text = reminderText(target, before, sendAt);
        for (const r of recipients) {
          rows.push({
            recipient: r.recipient,
            recipient_member: r.recipient_member,
            send_at: sendAt.toISOString(),
            title: text.title,
            body: text.body,
            url: itemUrl(kind, id, r.recipient),
            tag: `reminder-${id}-${before}`,
          });
        }
      }
    }
    must(await db().rpc("replace_reminders", { p_kind: kind, p_item: id, p_rows: rows }), "schedule the reminders");
    return rows.length;
  } catch (err) {
    console.error("rescheduleReminders failed", err);
    await logError("reminders", null, err);
    return 0;
  }
}

/** Cancel an item's pending reminders (it was deleted or marked done). Never throws. */
export async function cancelReminders(kind: ItemKind, id: string): Promise<void> {
  try {
    must(await db().rpc("replace_reminders", { p_kind: kind, p_item: id, p_rows: [] }), "cancel the reminders");
  } catch (err) {
    console.error("cancelReminders failed", err);
    await logError("reminders", null, err);
  }
}

type DueRow = {
  id: string;
  recipient: "boss" | "ea" | "co_ea";
  recipient_member: string | null;
  title: string;
  body: string;
  url: string;
  tag: string | null;
  attempts: number;
};

export type TickResult = {
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
  /** Plans sent at their scheduled time, and the morning reminder (see lib/schedule.ts). */
  daily?: Awaited<ReturnType<typeof runDailyJobs>>;
};

/**
 * Send every reminder that is due, each exactly once (the database hands each one to one caller only),
 * retry a failed one once on the next tick, and skip anything more than 15 minutes late (marked "missed").
 */
export async function runReminderTick(now = new Date()): Promise<TickResult> {
  await setSetting(TICK_SETTING, now.toISOString());
  // Scheduled plans (7:00) and the MD's morning reminder (9:30) first: they matter most and are quick.
  const daily = await runDailyJobs(now);
  const rows = must(
    await db().rpc("claim_due_reminders", { p_now: now.toISOString(), p_late_minutes: LATE_CUTOFF_MIN, p_limit: 50 }),
    "find due reminders"
  ) as DueRow[];
  const out: TickResult = { claimed: rows.length, sent: 0, retrying: 0, failed: 0, daily };
  for (const r of rows) {
    const payload = { title: r.title, body: r.body, url: r.url, tag: r.tag ?? undefined, renotify: true };
    let res: PushResult;
    if (r.recipient === "co_ea") res = r.recipient_member ? await notifyMember(r.recipient_member, payload) : { sent: 0, failed: 0 };
    else res = await notify(r.recipient, payload);
    const bad = !!res.error || (res.failed > 0 && res.sent === 0);
    if (bad) {
      const again = r.attempts < MAX_ATTEMPTS;
      await db()
        .from("scheduled_notifications")
        .update({ status: again ? "pending" : "failed", last_error: res.error ? "Couldn't reach the database" : `${res.failed} phone(s) refused it` })
        .eq("id", r.id)
        .eq("status", "sending");
      if (again) out.retrying++;
      else out.failed++;
    } else {
      await db()
        .from("scheduled_notifications")
        .update({ status: "sent", sent_at: new Date().toISOString(), delivered: res.sent, last_error: res.sent === 0 ? "No phone has notifications on" : null })
        .eq("id", r.id)
        .eq("status", "sending");
      out.sent++;
    }
  }
  // Also send any grouped "the other EA changed…" notification that is due.
  await flushActivity(now).catch((e) => console.error("flushActivity", e));
  return out;
}

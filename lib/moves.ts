import "server-only";
import { db } from "./db";
import { isIsoDate, localClock, parseClock, TIME_ZONE, todayLocal } from "./dates";
import { notify } from "./push";
import { diffLabel, minutesBetween, parseTarget, whenLabel } from "./reschedule";
import { clip } from "./ping-text";
import { rescheduleReminders, type ItemKind } from "./reminders";
import { getPeople, type Actor } from "./team";
import { fail, ok, type ActionResult } from "./action-result";

// Changing a meeting's or follow-up's time: the MD from their screen, or either EA. Applies straight away.
// The database step (md_move_item) checks who may move what, keeps the original time and the history,
// and raises the version (so calendars move the event instead of adding a second one).

export type MoveInput = {
  kind: ItemKind;
  id: string;
  toDate: string;
  toTime: string | null;
  note: string | null;
  clientKey: string | null;
  /** Set when the change was made on a phone with no connection and sent later (ISO time it was made). */
  madeOfflineAt?: string | null;
};

type MoveRow = {
  ok: boolean;
  error?: string;
  unchanged?: boolean;
  duplicate?: boolean;
  title?: string;
  from_date?: string | null;
  from_time?: string | null;
  from_label?: string | null;
  to_date?: string;
  to_time?: string | null;
  note?: string | null;
  md_sees?: boolean;
};

const ERRORS: Record<string, string> = {
  not_found: "This isn't on the plan any more. Please go back and refresh.",
  past_day: "This was on a day that has passed, so its time can't be changed.",
  in_past: "That time has already passed. Please pick a later time.",
  need_time: "Please pick a time.",
  done: "This follow-up is already done.",
  bad_input: "That didn't work. Please try again.",
};

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);
const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

/** "2:00 pm › 2:45 pm (+45 min)" and the parts, for notifications. */
export function describeMove(r: Pick<MoveRow, "from_date" | "from_time" | "from_label" | "to_date" | "to_time">, today: string) {
  const fromTime = hhmm(r.from_time);
  const toTime = hhmm(r.to_time);
  // A meeting with only a time in words ("after Jumat") shows those words; an undated follow-up has no "from".
  const fromText =
    r.from_date && fromTime ? whenLabel(r.from_date, fromTime, today) : r.from_label ? r.from_label : r.from_date ? whenLabel(r.from_date, null, today) : null;
  const to = whenLabel(r.to_date!, toTime, today);
  const diff = r.from_date && fromTime && toTime ? diffLabel(minutesBetween(r.from_date, fromTime, r.to_date!, toTime)) : "";
  return { from: fromText, to, diff, arrow: `${fromText ? `${fromText} › ` : ""}${to}${diff ? ` (${diff})` : ""}` };
}

/** Move an item and tell everyone who needs to know. The caller has already checked the sign-in. */
export async function applyMove(a: Actor, m: MoveInput, now = new Date()): Promise<ActionResult> {
  const { data, error } = await db().rpc("md_move_item", {
    p_kind: m.kind,
    p_item: m.id,
    p_to_date: m.toDate,
    p_to_time: m.toTime,
    p_note: m.note,
    p_actor: a.role,
    p_member: a.memberId,
    p_client_key: m.clientKey,
    p_now: now.toISOString(),
    p_today: todayLocal(now),
    p_time_zone: TIME_ZONE,
  });
  if (error) throw new Error(`Database error while trying to change the time: ${error.message}`);
  const r = data as MoveRow;
  const today = todayLocal(now);
  if (!r.ok) {
    if (r.error === "other_day")
      return fail(
        a.role === "boss"
          ? "A meeting can only be moved within its own day. For another day, please ask your EA."
          : "A meeting can only be moved within its own day. For another day, add it to that day's brief instead."
      );
    return fail(ERRORS[r.error ?? ""] ?? ERRORS.bad_input);
  }
  const d = describeMove(r, today);
  if (r.unchanged) return ok(r.duplicate ? `Moved to ${d.to}.` : `It's already at ${d.to}.`);

  const title = clip(r.title ?? "", 60);
  const note = r.note ? ` Note: ${sentence(r.note)}` : "";
  const tell = " Please tell anyone else involved.";
  const eaUrl = m.kind === "meeting" ? `/ea#item-${m.id}` : `/ea/followups#task-${m.id}`;
  const tag = `moved-${m.id}`;

  // "(changed offline at 10:05 am)": the MD changed it with no connection, and it was applied when they reconnected.
  const offline = m.madeOfflineAt ? ` (changed offline at ${localClock(m.madeOfflineAt)})` : "";
  if (a.role === "boss") {
    const payload = { title: `MD moved “${title}”`, body: clip(`${d.arrow}${offline}.${note}${tell}`, 240), url: eaUrl, tag, renotify: true };
    await Promise.all([notify("ea", payload), notify("co_ea", payload)]);
  } else {
    const people = await getPeople();
    const name = a.role === "co_ea" ? a.name : people.leadName.replace(/^the /, "The ");
    const toOtherEa = { title: `${name} moved “${title}”`, body: clip(`${d.arrow}${offline}.${note}${tell}`, 240), url: eaUrl, tag, renotify: true };
    const sends: Promise<unknown>[] = [notify(a.role === "co_ea" ? "ea" : "co_ea", toOtherEa)];
    if (r.md_sees) {
      sends.push(
        notify("boss", {
          title: `Time changed: ${title}`,
          body: clip(`Now ${d.to}${d.from ? ` (was ${d.from})` : ""}${offline}.${note}`, 240),
          url: `/boss/item/${m.kind}/${m.id}`,
          tag,
          renotify: true,
        })
      );
    }
    await Promise.all(sends);
    if (a.role === "co_ea") {
      // In the lead EA's activity log; they were already notified directly above, so it's marked as notified.
      await db()
        .from("team_activity")
        .insert({
          member_id: a.memberId,
          actor_name: a.name,
          action: "moved",
          item_kind: m.kind === "meeting" ? "brief_item" : "task",
          item_id: m.id,
          summary: clip(`moved ${r.title}: ${d.arrow}`, 300),
          notified_at: now.toISOString(),
        })
        .then(({ error: e }) => e && console.error("team_activity", e.message));
    }
  }
  await rescheduleReminders(m.kind, m.id, now);
  const told = a.role === "boss" ? "Your EAs have been told." : r.md_sees ? "The MD has been told." : "";
  return ok(`Moved to ${d.to}.${told ? ` ${told}` : ""}`);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const field = (fd: FormData, k: string, max: number) => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim().slice(0, max) : "";
};

/** A sensible "made offline at" time (within the last 7 days), or null. Only shown in notifications. */
function offlineAt(v: string): string | null {
  const t = Date.parse(v);
  return Number.isFinite(t) && t <= Date.now() + 60_000 && t > Date.now() - 7 * 86_400_000 ? new Date(t).toISOString() : null;
}

/**
 * Read a "change time" form: a quick button sends `to` ("2026-12-21T14:45" or "2026-12-22"); "Pick exact time"
 * sends to_date and to_time. Returns { error } if no time could be read.
 */
export function moveInputFrom(fd: FormData): MoveInput | { error: string } {
  const kind = field(fd, "kind", 20);
  const id = field(fd, "id", 64);
  if ((kind !== "meeting" && kind !== "followup") || !UUID.test(id)) return { error: "That item couldn't be found. Please reload." };
  let target = parseTarget(field(fd, "to", 20));
  if (!target) {
    const date = field(fd, "to_date", 10);
    const rawTime = field(fd, "to_time", 20).replace(/^(\d{2}:\d{2}):\d{2}$/, "$1");
    const time = rawTime ? parseClock(rawTime) : null;
    if (rawTime && !time) return { error: "Please pick a time like 2:45 pm." };
    if (!isIsoDate(date)) return { error: kind === "meeting" ? "Please pick a time." : "Please pick a date." };
    if (kind === "meeting" && !time) return { error: "Please pick a time." };
    target = { date, time };
  }
  return {
    kind,
    id,
    toDate: target.date,
    toTime: target.time,
    note: field(fd, "note", 200) || null,
    clientKey: field(fd, "client_key", 80) || null,
    madeOfflineAt: offlineAt(field(fd, "offline_at", 40)),
  };
}

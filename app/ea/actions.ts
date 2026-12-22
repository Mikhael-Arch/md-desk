"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { db, must, mustOne } from "@/lib/db";
import { addDays, clock12, isIsoDate, localDateTimeUtc, localTime, parseClock, shortDate, todayLocal } from "@/lib/dates";
import { DURATIONS } from "@/lib/calendar-config";
import { carryOverCandidates, ensureBrief } from "@/lib/data";
import { buildSummary } from "@/lib/summary";
import { whatChanged } from "@/lib/brief-changes";
import { trashAndDelete } from "@/lib/trash";
import { notify } from "@/lib/push";
import { signalChange } from "@/lib/live";
import { announceBriefSent, dayWord, getTimes } from "@/lib/schedule";
import { normaliseHhmm, SETTING_AUTO_SEND_TIME, SETTING_MD_REMINDER_TIME } from "@/lib/schedule-config";
import { cancelReminders, rescheduleReminders } from "@/lib/reminders";
import { fail, ok, okWithId, type ActionResult } from "@/lib/action-result";
import {
  actorOf,
  addedBy,
  createdStamp,
  getPeople,
  isLead,
  NOT_ALLOWED,
  recordActivity,
  setSetting,
  stampLabel,
  updatedStamp,
  type Actor,
  type Stamped,
} from "@/lib/team";

// Every action here starts with requireRole(...): "ea" is the lead EA only; ("ea", "co_ea") is either EA.
// What each EA may do is checked here on the server, not just by hiding buttons.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (fd: FormData, k: string, max = 4000) => {
  const raw = fd.get(k);
  const v = (typeof raw === "string" ? raw : "").trim().slice(0, max);
  return v === "" ? null : v;
};
const idOf = (fd: FormData, k = "id") => {
  const v = str(fd, k, 64);
  return v && UUID.test(v) ? v : null;
};
const versionOf = (fd: FormData) => {
  const n = Number(str(fd, "version", 12));
  return Number.isInteger(n) && n > 0 ? n : null;
};
const clientKey = (fd: FormData) => str(fd, "client_key", 80);
const oneOf = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T =>
  v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
const dateOrNull = (v: string | null) => (isIsoDate(v) ? v : null);

const KINDS = ["meeting", "decision", "fyi"] as const;
const PRIORITIES = ["high", "normal", "low"] as const;
const STATUSES = ["open", "in_progress", "blocked", "done"] as const;
const STATUS_WORD: Record<string, string> = { open: "reopened", in_progress: "marked In progress", blocked: "marked Blocked", done: "marked Done" };

function refresh(changed: Parameters<typeof signalChange>[0] = "all") {
  revalidatePath("/ea", "layout");
  revalidatePath("/boss", "layout");
  signalChange(changed); // open screens on other phones update by themselves (lib/live.ts)
}

async function eitherEa(): Promise<Actor> {
  return actorOf(await requireRole("ea", "co_ea"));
}
async function leadEa(): Promise<Actor> {
  return actorOf(await requireRole("ea"));
}

/**
 * Which plan a save is for: today's or tomorrow's (the date the page showed, sent as for_date).
 * A page opened yesterday and saved after midnight is refused, so nothing lands on the wrong day.
 * (A page showing "Tomorrow" that is saved after midnight is fine: that day is now today.)
 */
function dayOf(fd: FormData): { date: string } | { error: string } {
  const d = str(fd, "for_date", 10);
  const today = todayLocal();
  if (!d) return { date: today };
  if (d === today || d === addDays(today, 1)) return { date: d };
  return {
    error: `The date changed to ${shortDate(today)} while this page was open, so nothing was saved. Please reload the page and try again.`,
  };
}

const isUniqueClash = (e: { code?: string } | null) => e?.code === "23505";

/** The id of a row saved earlier with this one-time key (a retry of a save that already worked). */
async function idByKey(table: "brief_items" | "tasks" | "decisions", key: string | null): Promise<string | null> {
  if (!key) return null;
  return ((await db().from(table).select("id").eq("client_key", key).maybeSingle()).data as { id: string } | null)?.id ?? null;
}

/** Explain an edit clash: someone else saved this after you opened it. */
async function clashMessage(table: string, id: string, viewer: Actor): Promise<string> {
  const { data } = await db().from(table).select("updated_by, updated_by_member, created_by, created_by_member, updated_at").eq("id", id).maybeSingle();
  if (!data) return "Not saved: this was removed by someone else in the meantime.";
  const people = await getPeople();
  const who = stampLabel(
    { created_by: data.updated_by ?? data.created_by, created_by_member: data.updated_by_member ?? data.created_by_member },
    viewer,
    people
  ).replace(/^Added by /, "");
  const when = data.updated_at ? ` at ${localTime(data.updated_at)}` : "";
  return `Not saved: ${who === "me" ? "you" : who} changed this${when}, after you opened it. Your text is still in the boxes: copy anything you need, reload the page, and make your change again.`;
}

// ─── Brief ────────────────────────────────────────────────────

export async function saveNote(fd: FormData): Promise<ActionResult> {
  await leadEa();
  const day = dayOf(fd);
  if ("error" in day) return fail(day.error);
  const id = await ensureBrief(day.date);
  must(await db().from("briefs").update({ note: str(fd, "note", 1000) }).eq("id", id), "save the note");
  refresh();
  return ok("Note saved");
}

/** A time from the time picker ("14:30") or typed ("2:30pm"), as "HH:MM"; null if empty or unreadable. */
const clockOf = (fd: FormData, k: string) => parseClock(str(fd, k, 20)?.replace(/^(\d{2}:\d{2}):\d{2}$/, "$1"));

function itemFields(fd: FormData) {
  let start_time = clockOf(fd, "start_time");
  let time_label = str(fd, "time_label", 40);
  // A typed time that can be read becomes the start time (so it can go on the calendar).
  const typed = parseClock(time_label);
  if (typed) {
    start_time = start_time ?? typed;
    time_label = null;
  }
  const dur = Number(str(fd, "duration_min", 4));
  return {
    kind: oneOf(str(fd, "kind"), KINDS, "fyi"),
    time_label,
    start_time,
    duration_min: (DURATIONS as readonly number[]).includes(dur) ? dur : 30,
    location: str(fd, "location", 200),
    title: str(fd, "title", 300),
    detail: str(fd, "detail"),
  };
}

function describeItem(f: { title: string | null; time_label?: string | null; start_time?: string | null }) {
  const t = f.start_time ? clock12(f.start_time) : f.time_label;
  return `${f.title}${t ? `, ${t}` : ""}`;
}

export async function addItem(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const day = dayOf(fd);
  if ("error" in day) return fail(day.error);
  const f = itemFields(fd);
  if (!f.title) return fail("Please write what it is.");
  const brief_id = await ensureBrief(day.date);
  const res = await db()
    .from("brief_items")
    .insert({ brief_id, ...f, ...createdStamp(a), client_key: clientKey(fd) })
    .select("id")
    .maybeSingle();
  if (isUniqueClash(res.error)) return okWithId(await idByKey("brief_items", clientKey(fd)), "Already saved"); // a retry of a save that already worked
  const row = must(res, "add the item");
  const brief = mustOne(await db().from("briefs").select("sent_at").eq("id", brief_id).single(), "load the brief");
  await recordActivity(
    a,
    "added",
    `added${day.date !== todayLocal() ? ` to ${brief.sent_at ? "the sent " : ""}tomorrow's brief` : brief.sent_at ? " to the sent brief" : ""}: ${describeItem(f)}`,
    "brief_item",
    row?.id
  );
  refresh();
  return okWithId(
    row?.id,
    brief.sent_at && !isLead(a)
      ? "Added. The MD can see it now. The lead EA has been told and can re-send to notify the MD."
      : undefined
  );
}

type ItemRow = Stamped & { id: string; brief_id: string; title: string; version: number; moved_at?: string | null };

/** Can this person change or remove this brief item? Returns the reason if not. */
async function itemGate(a: Actor, id: string | null): Promise<{ item: ItemRow } | { error: string }> {
  if (!id) return { error: "That item couldn't be found. Please reload." };
  const item = (await db().from("brief_items").select("id, brief_id, title, version, created_by, created_by_member, moved_at").eq("id", id).maybeSingle()).data as ItemRow | null;
  if (!item) return { error: "That item was removed in the meantime. Please reload." };
  if (isLead(a)) return { item };
  if (!addedBy(a, item)) return { error: NOT_ALLOWED.othersItem };
  const brief = (await db().from("briefs").select("sent_at").eq("id", item.brief_id).maybeSingle()).data;
  if (brief?.sent_at) return { error: NOT_ALLOWED.sent };
  return { item };
}

export async function updateItem(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const gate = await itemGate(a, idOf(fd));
  if ("error" in gate) return fail(gate.error);
  const f = itemFields(fd);
  if (!f.title) return fail("Please write what it is.");
  const v = versionOf(fd) ?? gate.item.version;
  const res = must(
    await db()
      .from("brief_items")
      .update({ ...f, updated_at: new Date().toISOString(), version: v + 1, ...updatedStamp(a) })
      .eq("id", gate.item.id)
      .eq("version", v)
      .select("id"),
    "update the item"
  ) as { id: string }[];
  if (res.length === 0) return fail(await clashMessage("brief_items", gate.item.id, a));
  await recordActivity(a, "changed", `changed: ${describeItem(f)}`, "brief_item", gate.item.id);
  if (gate.item.moved_at) await rescheduleReminders("meeting", gate.item.id); // reminders follow an edited time
  refresh();
  return ok("Saved");
}

export async function removeItem(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const gate = await itemGate(a, idOf(fd));
  if ("error" in gate) return gate.error.includes("removed") ? ok() : fail(gate.error);
  const token = await trashAndDelete("brief_items", gate.item.id, a);
  await cancelReminders("meeting", gate.item.id);
  await recordActivity(a, "removed", `removed: ${gate.item.title}`, "brief_item", gate.item.id);
  refresh();
  return ok("Removed", token);
}

/** Clear the MD's answer on an item (e.g. they answered by mistake, or it was re-discussed). Lead EA only. */
export async function clearResponse(fd: FormData): Promise<ActionResult> {
  await leadEa();
  const id = idOf(fd);
  if (!id) return fail("That item couldn't be found. Please reload.");
  // Same locked step the MD uses, so a follow-up their "Delegate" created is tidied up too (if nobody started on it).
  must(
    await db().rpc("md_respond", {
      p_item: id,
      p_response: null,
      p_note: null,
      p_delegate_to: null,
      p_today: todayLocal(),
      p_any_day: true,
      p_actor: "ea",
    }),
    "clear the answer"
  );
  refresh();
  return ok("Answer cleared");
}

export async function carryOver(fd: FormData): Promise<ActionResult> {
  const a = await leadEa();
  const day = dayOf(fd);
  if ("error" in day) return fail(day.error);
  const { from, items } = await carryOverCandidates(day.date);
  if (!from || items.length === 0) return ok("Nothing to carry over");
  const brief_id = await ensureBrief(day.date);
  const ins = await db()
      .from("brief_items")
      .upsert(
        items.map((i) => ({
          brief_id,
          kind: i.kind,
          time_label: i.time_label,
          start_time: i.start_time ?? null,
          duration_min: i.duration_min ?? 30,
          location: i.location ?? null,
          title: i.title,
          detail:
            [i.detail, i.response === "discuss" && i.response_note ? `MD's note: ${i.response_note}` : null].filter(Boolean).join("\n") ||
            null,
          carried_from: i.id,
          // Keep who first added it (so the other EA can still edit their own), and a fixed key so
          // two taps at once can't copy anything twice.
          ...(i.created_by ? { created_by: i.created_by, created_by_member: i.created_by_member ?? null } : createdStamp(a)),
          client_key: `carry:${brief_id}:${i.id}`,
        })),
        { onConflict: "client_key", ignoreDuplicates: true }
      );
  must(ins, "carry over the items");
  refresh();
  return ok(`${items.length} carried over`);
}

export async function sendBrief(fd: FormData): Promise<ActionResult> {
  await leadEa();
  const day = dayOf(fd);
  if ("error" in day) return fail(day.error);
  const id = await ensureBrief(day.date);
  const items = must(
    await db().from("brief_items").select("kind, title, response, created_at, updated_at, updated_by").eq("brief_id", id),
    "load the brief"
  ) as { kind: string; title: string; response: string | null; created_at: string; updated_at: string | null; updated_by: string | null }[];
  if (items.length === 0) return fail("Add at least one item before sending.");
  const before = mustOne(await db().from("briefs").select("sent_at, last_sent_at").eq("id", id).single(), "load the brief");
  const now = new Date().toISOString();
  // sent_at keeps the FIRST send time (used for "sent on time"); last_sent_at is this send.
  // Sending by hand also clears any automatic send that was scheduled.
  // The button was "Send" (not "Re-send") but it was sent meanwhile (the automatic send, or the other phone):
  // don't send it again.
  if (before.sent_at && fd.get("first_send")) return ok("It was just sent to the MD.");
  if (before.sent_at) {
    must(await db().from("briefs").update({ last_sent_at: now, scheduled_send_at: null }).eq("id", id), "mark the brief sent");
  } else {
    // Claim the first send, so two taps at once (or the automatic send at the same moment) can't notify the MD twice.
    const claimed = must(
      await db().from("briefs").update({ sent_at: now, last_sent_at: now, scheduled_send_at: null }).eq("id", id).is("sent_at", null).select("id"),
      "mark the brief sent"
    ) as { id: string }[];
    if (claimed.length === 0) return ok("Sent to the MD");
  }
  const waiting = items.filter((i) => i.kind === "decision" && !i.response).length;
  const resent = !!before.sent_at;
  await announceBriefSent(day.date, {
    total: items.length,
    waiting,
    resent,
    changes: resent ? whatChanged(items, before.last_sent_at ?? before.sent_at!) : undefined,
  });
  refresh("brief");
  return ok(resent ? "Re-sent to the MD" : "Sent to the MD");
}

/**
 * Schedule a plan to be sent automatically: at the default time (7:00) on its day, or at a time the lead EA picks
 * (any time from now until the end of the plan's day). It is sent as it is at that moment, so they can keep editing.
 */
export async function scheduleBrief(fd: FormData): Promise<ActionResult> {
  await leadEa();
  const day = dayOf(fd);
  if ("error" in day) return fail(day.error);
  const id = await ensureBrief(day.date);
  const brief = mustOne(await db().from("briefs").select("sent_at").eq("id", id).single(), "load the brief");
  if (brief.sent_at) return fail("This plan has already been sent to the MD.");
  const today = todayLocal();
  const picked = normaliseHhmm(str(fd, "send_time", 10));
  const pickedDay = str(fd, "send_day", 10);
  const sendDate = picked && (pickedDay === today || pickedDay === day.date) ? pickedDay : day.date;
  const hhmm = picked ?? (await getTimes()).autoSend;
  const when = localDateTimeUtc(sendDate, hhmm);
  if (when.getTime() <= Date.now() + 30_000) {
    return fail(`${clock12(hhmm)}${sendDate === today ? " today" : ""} has already passed. Pick a later time, or tap Send now.`);
  }
  must(
    await db()
      .from("briefs")
      .update({ scheduled_send_at: when.toISOString(), scheduled_at: new Date().toISOString(), auto_send_status: null })
      .eq("id", id)
      .is("sent_at", null),
    "schedule the plan"
  );
  refresh("brief");
  return ok(`Will be sent automatically at ${clock12(hhmm)}${sendDate === today ? " today" : sendDate === addDays(today, 1) ? " tomorrow" : ""}`);
}

/** Cancel an automatic send. The plan stays as it is; send it yourself later. */
export async function cancelSchedule(fd: FormData): Promise<ActionResult> {
  await leadEa();
  const day = dayOf(fd);
  if ("error" in day) return fail(day.error);
  must(
    await db().from("briefs").update({ scheduled_send_at: null }).eq("brief_date", day.date).is("sent_at", null),
    "cancel the automatic send"
  );
  refresh("brief");
  return ok(`Automatic send cancelled. Send ${dayWord(day.date, todayLocal()) === "today" ? "it" : "tomorrow's plan"} yourself when it's ready.`);
}

/** More › Automatic times: when scheduled plans go out (7:00) and the MD's morning reminder (9:30). Lead EA only. */
export async function saveAutoTimes(fd: FormData): Promise<ActionResult> {
  await leadEa();
  const send = normaliseHhmm(str(fd, "auto_send_time", 10));
  const remind = normaliseHhmm(str(fd, "md_reminder_time", 10));
  if (!send || !remind) return fail("Please pick both times.");
  await setSetting(SETTING_AUTO_SEND_TIME, send);
  await setSetting(SETTING_MD_REMINDER_TIME, remind);
  revalidatePath("/ea", "layout");
  return ok(`Saved: plans at ${clock12(send)}, the MD's reminder at ${clock12(remind)}`);
}

// ─── Follow-ups ───────────────────────────────────────────────

type TaskRow = Stamped & { id: string; title: string; status: string; done_at: string | null; version: number; moved_at?: string | null };

async function loadTask(id: string | null): Promise<TaskRow | null> {
  if (!id) return null;
  return (await db().from("tasks").select("id, title, status, done_at, version, created_by, created_by_member, moved_at").eq("id", id).maybeSingle())
    .data as TaskRow | null;
}

function taskFields(fd: FormData) {
  const due_date = dateOrNull(str(fd, "due_date"));
  return {
    title: str(fd, "title", 300),
    detail: str(fd, "detail"),
    owner: str(fd, "owner", 100),
    due_date,
    due_time: due_date ? clockOf(fd, "due_time") : null,
    priority: oneOf(str(fd, "priority"), PRIORITIES, "normal"),
    source: str(fd, "source", 100),
    // Forms that show the "On MD's calendar" switch send cal_field; others leave it as it is (new ones: on).
    ...(fd.get("cal_field") ? { on_md_calendar: !!fd.get("on_md_calendar") } : {}),
  };
}

export async function addTask(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const f = taskFields(fd);
  if (!f.title) return fail("Please write what needs to happen.");
  const res = await db()
    .from("tasks")
    .insert({ ...f, ...createdStamp(a), client_key: clientKey(fd) })
    .select("id")
    .maybeSingle();
  if (isUniqueClash(res.error)) return okWithId(await idByKey("tasks", clientKey(fd)), "Already saved");
  const row = must(res, "add the follow-up");
  await recordActivity(a, "added", `added follow-up: ${f.title}${f.owner ? ` (${f.owner})` : ""}`, "task", row?.id);
  refresh();
  return okWithId(row?.id);
}

export async function updateTask(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const current = await loadTask(idOf(fd));
  if (!current) return fail("That follow-up was removed in the meantime. Please reload.");
  if (!isLead(a) && !addedBy(a, current)) return fail("You can only edit follow-ups you added. You can still change the status.");
  const f = taskFields(fd);
  if (!f.title) return fail("Please write what needs to happen.");
  const status = oneOf(str(fd, "status"), STATUSES, current.status as (typeof STATUSES)[number]);
  const v = versionOf(fd) ?? current.version;
  const now = new Date().toISOString();
  const res = must(
    await db()
      .from("tasks")
      .update({
        ...f,
        status,
        done_at: status === "done" ? current.done_at ?? now : null,
        updated_at: now,
        version: v + 1,
        ...updatedStamp(a),
      })
      .eq("id", current.id)
      .eq("version", v)
      .select("id"),
    "update the follow-up"
  ) as { id: string }[];
  if (res.length === 0) return fail(await clashMessage("tasks", current.id, a));
  await recordActivity(a, "changed", `changed follow-up: ${f.title}`, "task", current.id);
  if (current.moved_at) await rescheduleReminders("followup", current.id); // done → cancelled; new time → moved
  refresh();
  return ok("Saved");
}

/** Mark Done / In progress / reopen. Either EA may do this on any follow-up. */
export async function setTaskStatus(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const current = await loadTask(idOf(fd));
  if (!current) return fail("That follow-up was removed in the meantime. Please reload.");
  const status = oneOf(str(fd, "status"), STATUSES, "open");
  if (current.status === status) return ok(); // double tap, or someone else already did it
  const now = new Date().toISOString();
  const res = must(
    await db()
      .from("tasks")
      .update({ status, done_at: status === "done" ? now : null, updated_at: now, version: current.version + 1, ...updatedStamp(a) })
      .eq("id", current.id)
      .eq("version", current.version)
      .select("id"),
    "update the follow-up"
  ) as { id: string }[];
  if (res.length === 0) return fail(await clashMessage("tasks", current.id, a));
  await recordActivity(a, "status", `${STATUS_WORD[status]}: ${current.title}`, "task", current.id);
  if (status === "done") await cancelReminders("followup", current.id);
  else if (current.status === "done" && current.moved_at) await rescheduleReminders("followup", current.id); // reopened
  refresh();
  return ok(status === "done" ? "Marked done" : undefined);
}

export async function deleteTask(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const current = await loadTask(idOf(fd));
  if (!current) return ok();
  if (!isLead(a) && !addedBy(a, current)) return fail("You can only delete follow-ups you added.");
  const token = await trashAndDelete("tasks", current.id, a);
  await cancelReminders("followup", current.id);
  await recordActivity(a, "removed", `deleted follow-up: ${current.title}`, "task", current.id);
  refresh();
  return ok("Deleted", token);
}

// ─── Decisions ────────────────────────────────────────────────

export async function addDecision(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const decision = str(fd, "decision", 500);
  if (!decision) return fail("Please write what was decided.");
  const key = clientKey(fd);
  if (key) {
    const already = await db().from("decisions").select("id").eq("client_key", key).maybeSingle();
    if (already.data) return okWithId(already.data.id, "Already saved");
  }
  const owner = str(fd, "owner", 100);
  let follow_up_task_id: string | null = null;
  if (fd.get("make_task")) {
    const task = await db()
      .from("tasks")
      .insert({
        title: decision,
        owner,
        due_date: dateOrNull(str(fd, "due_date")),
        source: "Decision",
        ...createdStamp(a),
        client_key: key ? `${key}:task` : null,
      })
      .select("id")
      .maybeSingle();
    if (isUniqueClash(task.error)) {
      // A retry after the follow-up was saved but the decision wasn't: reuse that follow-up.
      const existing = await db().from("tasks").select("id").eq("client_key", `${key}:task`).maybeSingle();
      follow_up_task_id = existing.data?.id ?? null;
    } else {
      follow_up_task_id = must(task, "create the follow-up")?.id ?? null;
    }
  }
  const res = await db()
    .from("decisions")
    .insert({
      decided_on: dateOrNull(str(fd, "decided_on")) ?? todayLocal(),
      decision,
      context: str(fd, "context"),
      owner,
      follow_up_task_id,
      ...createdStamp(a),
      client_key: key,
    })
    .select("id")
    .maybeSingle();
  if (isUniqueClash(res.error)) return okWithId(await idByKey("decisions", key), "Already saved");
  const row = must(res, "log the decision");
  await recordActivity(a, "added", `logged decision: ${decision}`, "decision", row?.id);
  refresh();
  return okWithId(row?.id);
}

type DecisionRow = Stamped & { id: string; decision: string; version: number };

async function loadDecision(id: string | null) {
  if (!id) return null;
  return (await db().from("decisions").select("id, decision, version, created_by, created_by_member").eq("id", id).maybeSingle())
    .data as DecisionRow | null;
}

export async function updateDecision(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const current = await loadDecision(idOf(fd));
  if (!current) return fail("That decision was removed in the meantime. Please reload.");
  if (!isLead(a) && !addedBy(a, current)) return fail("You can only edit decisions you logged.");
  const decision = str(fd, "decision", 500);
  if (!decision) return fail("Please write what was decided.");
  const v = versionOf(fd) ?? current.version;
  const res = must(
    await db()
      .from("decisions")
      .update({
        decision,
        context: str(fd, "context"),
        owner: str(fd, "owner", 100),
        decided_on: dateOrNull(str(fd, "decided_on")) ?? todayLocal(),
        version: v + 1,
        updated_at: new Date().toISOString(),
        ...updatedStamp(a),
      })
      .eq("id", current.id)
      .eq("version", v)
      .select("id"),
    "update the decision"
  ) as { id: string }[];
  if (res.length === 0) return fail(await clashMessage("decisions", current.id, a));
  await recordActivity(a, "changed", `changed decision: ${decision}`, "decision", current.id);
  refresh();
  return ok("Saved");
}

export async function deleteDecision(fd: FormData): Promise<ActionResult> {
  const a = await eitherEa();
  const current = await loadDecision(idOf(fd));
  if (!current) return ok();
  if (!isLead(a) && !addedBy(a, current)) return fail("You can only delete decisions you logged.");
  // The linked follow-up (if any) is kept: it may already be in progress.
  const token = await trashAndDelete("decisions", current.id, a);
  await recordActivity(a, "removed", `deleted decision: ${current.decision}`, "decision", current.id);
  refresh();
  return ok("Deleted", token);
}

// ─── End-of-day summary (lead EA only) ───────────────────────

export async function prepareSummary(): Promise<ActionResult> {
  await leadEa();
  const date = todayLocal();
  const body = await buildSummary(date);
  must(
    await db()
      .from("day_summaries")
      .upsert({ summary_date: date, body, updated_at: new Date().toISOString() }, { onConflict: "summary_date" }),
    "save the summary"
  );
  refresh();
  return ok();
}

async function writeSummary(fd: FormData): Promise<boolean> {
  const body = str(fd, "body", 8000);
  if (!body) return false;
  must(
    await db()
      .from("day_summaries")
      .upsert({ summary_date: todayLocal(), body, updated_at: new Date().toISOString() }, { onConflict: "summary_date" }),
    "save the summary"
  );
  return true;
}

/** Save the summary text; with intent=send, also send it to the MD. */
export async function saveSummary(fd: FormData): Promise<ActionResult> {
  await leadEa();
  if (!(await writeSummary(fd))) return fail("The summary is empty.");
  if (fd.get("intent") === "send") {
    const date = todayLocal();
    must(
      await db().from("day_summaries").update({ sent_at: new Date().toISOString() }).eq("summary_date", date),
      "mark the summary sent"
    );
    await notify("boss", {
      title: "End of day summary",
      body: "Here's what was done today and what's coming tomorrow.",
      url: `/boss/summary?date=${date}`,
      tag: "summary",
    });
    refresh();
    return ok("Sent to the MD, who has been notified.");
  }
  refresh();
  return ok("Saved");
}

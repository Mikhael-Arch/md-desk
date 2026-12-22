import "server-only";
import { db } from "./db";
import { personOf, type Session } from "./auth";
import { addDays, clock12, localClock, localDateTimeUtc, todayLocal } from "./dates";
import { RESPONSE_LABEL, STATUS_LABEL } from "./data";
import { getTimes } from "./schedule";
import { whenLabel } from "./reschedule";
import { moveInputFrom } from "./moves";
import { clip } from "./ping-text";
import { actorOf, getPeople, personName, type Actor } from "./team";
import { clashWords, EDIT_FIELDS, mergedFields, norm, planMerge, simpleClash } from "./conflicts";
import { isSyncOp, LATE_PING_MINUTES, type Mutation, type SyncAnswer, type SyncOp } from "./sync-types";
import type { ActionResult } from "./action-result";
import * as ea from "@/app/ea/actions";
import * as inbox from "@/app/ea/inbox/actions";
import * as pings from "@/app/ea/ping-actions";
import * as boss from "@/app/boss/actions";

// The server side of the phone's outbox (POST /api/sync): one queued change at a time, in the order they were made.
// - Each change has a unique id made on the phone, and is applied exactly ONCE (processed_mutations): if it
//   arrives twice, the stored answer is sent back and nothing happens twice.
// - It runs the same server action as a tap made online, so every sign-in and permission check is the same.
// - Changes made while someone else changed the same thing are merged, or the person is asked (lib/conflicts.ts).

type Run = (fd: FormData) => Promise<ActionResult>;
const answerOf = (r: { ok: boolean; message?: string }): ActionResult =>
  r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message ?? "That didn't work. Please try again." };

const RUN: Record<SyncOp, Run> = {
  addItem: ea.addItem,
  updateItem: ea.updateItem,
  removeItem: ea.removeItem,
  clearResponse: ea.clearResponse,
  saveNote: ea.saveNote,
  carryOver: ea.carryOver,
  sendBrief: ea.sendBrief,
  scheduleBrief: ea.scheduleBrief,
  cancelSchedule: ea.cancelSchedule,
  addTask: ea.addTask,
  updateTask: ea.updateTask,
  setTaskStatus: ea.setTaskStatus,
  deleteTask: ea.deleteTask,
  addDecision: ea.addDecision,
  updateDecision: ea.updateDecision,
  deleteDecision: ea.deleteDecision,
  addVoiceNote: inbox.addVoiceNote,
  setVoiceNoteStatus: inbox.setVoiceNoteStatus,
  deleteVoiceNote: inbox.deleteVoiceNote,
  pingMd: pings.pingMd,
  eaMoveItem: pings.eaMoveItem,
  prepareSummary: () => ea.prepareSummary(),
  saveSummary: ea.saveSummary,
  saveAutoTimes: ea.saveAutoTimes,
  respond: async (fd) => answerOf(await boss.respond(null, fd)),
  changeAnswer: async (fd) => answerOf(await boss.changeAnswer(null, fd)),
  gotIt: boss.gotIt,
  markSeen: boss.markSeen,
  mdMoveItem: boss.mdMoveItem,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FIELDS_BYTES = 64 * 1024;

/** Check the shape of a queued change sent by a phone. Returns the reason it's unusable, or null. */
export function badMutation(m: unknown): string | null {
  if (!m || typeof m !== "object") return "not a change";
  const x = m as Partial<Mutation>;
  if (typeof x.id !== "string" || !UUID.test(x.id)) return "bad id";
  if (!isSyncOp(x.op)) return "unknown change";
  if (!x.fields || typeof x.fields !== "object" || Array.isArray(x.fields)) return "bad fields";
  for (const [k, v] of Object.entries(x.fields)) if (typeof k !== "string" || typeof v !== "string") return "bad fields";
  if (JSON.stringify(x.fields).length > MAX_FIELDS_BYTES) return "too big";
  if (typeof x.person !== "string" || x.person.length > 80) return "bad person";
  if (typeof x.made_at !== "string" || !Number.isFinite(Date.parse(x.made_at))) return "bad time";
  return null;
}

function formOf(fields: Record<string, string>, clientKey: string): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  fd.set("client_key", clientKey); // the change's own id: a second layer against doubles (existing unique keys)
  return fd;
}

const toAnswer = (r: ActionResult | void): SyncAnswer =>
  !r || r.ok ? { outcome: "ok", message: r?.message, undo: r?.undo, id: r?.id } : { outcome: "failed", error: r.error };

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** "The MD", "Chris", "You (on another phone)". */
async function whoChanged(by: string | null | undefined, member: string | null | undefined, viewer: Actor): Promise<string> {
  const n = personName(by, member, viewer, await getPeople());
  return n === "me" ? "You (on another phone)" : cap(n);
}

/** Every conflict, and how it was resolved, goes in the lead EA's activity log (Manage access). */
/** "while you were offline" for a change made offline; otherwise it was a near miss while online. */
function how(m: Mutation): string {
  return m.offline ? "offline" : "online";
}
function meanwhile(m: Mutation): string {
  return m.offline ? "while you were offline" : "just before you saved";
}

async function logConflict(a: Actor, kind: string, id: string | null, summary: string) {
  await db()
    .from("team_activity")
    .insert({
      member_id: a.memberId,
      actor_name: a.role === "boss" ? "MD" : a.name,
      action: "conflict",
      item_kind: kind,
      item_id: id,
      summary: clip(summary, 300),
      notified_at: new Date().toISOString(), // a log line only: never pushed as "the other EA changed…"
    })
    .then(({ error }) => error && console.error("team_activity", error.message));
}

// ─── Edits: merge different fields, ask about the same field ─────────────────

const EDIT_TABLE: Partial<Record<SyncOp, { table: keyof typeof EDIT_FIELDS; add: SyncOp; noun: string }>> = {
  updateItem: { table: "brief_items", add: "addItem", noun: "brief item" },
  updateTask: { table: "tasks", add: "addTask", noun: "follow-up" },
  updateDecision: { table: "decisions", add: "addDecision", noun: "decision" },
};

async function runEdit(m: Mutation, a: Actor): Promise<SyncAnswer> {
  const spec = EDIT_TABLE[m.op]!;
  const id = m.fields.id ?? "";
  const row = UUID.test(id) ? ((await db().from(spec.table).select("*").eq("id", id).maybeSingle()).data as Record<string, unknown> | null) : null;
  if (!row) {
    const { id: _id, version: _v, ...rest } = m.fields;
    const title = m.fields.title ?? m.fields.decision ?? "";
    await logConflict(a, spec.table, UUID.test(id) ? id : null, `${a.name === "MD" ? "MD" : a.name} edited a ${spec.noun} ${how(m)}, but it had been deleted meanwhile: ${title}. They were offered to re-create it.`);
    return {
      outcome: "gone",
      message: `“${clip(title, 60)}” was deleted by someone else ${meanwhile(m)}, so your change couldn't be saved.`,
      recreate: { op: spec.add, fields: rest, label: `Re-create “${clip(title, 40)}”` },
    };
  }
  const version = Number(row.version ?? 1);
  const baseVersion = Number(m.base?.version ?? m.fields.version);
  const baseValues = m.base?.values;
  // Nothing changed on the server since the form was opened (or no starting values to compare): save as usual.
  if (!baseValues || version === baseVersion) return toAnswer(await RUN[m.op](formOf(m.fields, m.id)));

  const specs = EDIT_FIELDS[spec.table];
  const plan = planMerge(specs, baseValues, m.fields, row);
  const fields = { ...mergedFields(specs, plan, m.fields), version: String(version) };
  const res = await RUN[m.op](formOf(fields, m.id));
  if (!res.ok) return { outcome: "failed", error: res.error };
  const title = clip(String(row.title ?? row.decision ?? ""), 60);
  const timeClash = plan.clashes.length === 1 && plan.clashes[0].key === "start_time" && row.moved_by;
  const who = timeClash
    ? await whoChanged(row.moved_by as string, row.moved_by_member as string, a)
    : await whoChanged((row.updated_by ?? row.created_by) as string, (row.updated_by_member ?? row.created_by_member) as string, a);

  if (plan.clashes.length === 0 && plan.serverChanged.length === 0) return { outcome: "ok", message: res.message, id: res.id }; // only the version moved on (e.g. this phone's own earlier change)
  if (plan.clashes.length === 0) {
    await logConflict(a, spec.table, id, `Merged automatically: ${title}. ${a.name} changed ${plan.mineChanged.join(", ")} ${how(m)}; ${who} had changed ${plan.serverChanged.join(", ")}. Both kept.`);
    return { outcome: "ok", merged: true, message: `Saved. ${who} changed this too ${meanwhile(m)}: both changes were kept.` };
  }
  const one = plan.clashes.length === 1 ? plan.clashes[0] : null;
  const message = timeClash
    ? `${who} moved this to ${one!.serverText} ${meanwhile(m)}.`
    : one
      ? `${who} changed the ${one.label} to ${one.serverText} ${meanwhile(m)}.`
      : `${who} changed ${clashWords(plan.clashes)} ${meanwhile(m)}.`;
  const mineFields: Record<string, string> = { ...fields, version: String(version + 1) };
  for (const c of plan.clashes) {
    const specOf = specs.find((s) => s.key === c.key)!;
    if (specOf.type === "bool") {
      if (c.mine) mineFields[c.key] = "on";
      else delete mineFields[c.key];
    } else mineFields[c.key] = c.mine;
  }
  await logConflict(
    a,
    spec.table,
    id,
    `Conflict on “${title}”: ${plan.clashes.map((c) => `${c.label} ${c.serverText} (kept) vs ${c.mineText} (${a.name}, ${how(m)})`).join("; ")}. ${who}'s value was kept; ${a.name} was asked which to use.${plan.mineChanged.length > plan.clashes.length ? " Their other changes were saved." : ""}`
  );
  return {
    outcome: "conflict",
    conflict: {
      message: `${message}${plan.mineChanged.length > plan.clashes.length ? " Your other changes were saved." : ""}`,
      keepLabel: one ? `Keep ${one.serverText}` : "Keep theirs",
      useLabel: one ? `Use your ${one.mineText}` : "Use yours",
      retry: { op: m.op, fields: { ...mineFields, resolves: m.id }, base: { version: version + 1, values: plan.merged } },
    },
  };
}

// ─── A follow-up's status ───────────────────────────────────────

async function runStatus(m: Mutation, a: Actor): Promise<SyncAnswer> {
  const id = m.fields.id ?? "";
  const row = UUID.test(id) ? (await db().from("tasks").select("*").eq("id", id).maybeSingle()).data : null;
  if (!row) return goneFromTrash("tasks", id, a, "follow-up", m);
  const base = m.base?.values?.status;
  const mine = m.fields.status ?? "";
  if (base && row.status !== base) {
    const r = simpleClash(base, mine, row.status);
    if (r === "same") return { outcome: "ok", message: `Already ${STATUS_LABEL[row.status as keyof typeof STATUS_LABEL] ?? row.status}` };
    const who = await whoChanged(row.updated_by, row.updated_by_member, a);
    const theirs = STATUS_LABEL[row.status as keyof typeof STATUS_LABEL] ?? row.status;
    const yours = STATUS_LABEL[mine as keyof typeof STATUS_LABEL] ?? mine;
    await logConflict(a, "tasks", id, `Conflict on “${clip(row.title, 60)}”: ${who} marked it ${theirs}; ${a.name} marked it ${yours} ${how(m)}. ${theirs} was kept; ${a.name} was asked which to use.`);
    return {
      outcome: "conflict",
      conflict: {
        message: `${who} marked this ${theirs} ${meanwhile(m)}.`,
        keepLabel: `Keep ${theirs}`,
        useLabel: `Use ${yours}`,
        retry: { op: "setTaskStatus", fields: { id, status: mine, resolves: m.id }, base: { values: { status: row.status } } },
      },
    };
  }
  return toAnswer(await RUN[m.op](formOf(m.fields, m.id)));
}

// ─── Change time ───────────────────────────────────────────────

async function runMove(m: Mutation, a: Actor): Promise<SyncAnswer> {
  const fd = formOf(m.fields, m.id);
  if (m.offline) fd.set("offline_at", m.made_at);
  const input = moveInputFrom(fd);
  if ("error" in input) return toAnswer(await RUN[m.op](fd));
  let cur: { date: string; time: string; title: string; by: string | null; member: string | null } | null = null;
  if (input.kind === "meeting") {
    const it = (await db().from("brief_items").select("id, title, start_time, brief_id, moved_by, moved_by_member, updated_by, updated_by_member").eq("id", input.id).maybeSingle()).data;
    const br = it ? (await db().from("briefs").select("brief_date").eq("id", it.brief_id).maybeSingle()).data : null;
    if (it && br) cur = { date: br.brief_date, time: norm("time", it.start_time), title: it.title, by: it.moved_by ?? it.updated_by, member: it.moved_by ? it.moved_by_member : it.updated_by_member };
  } else {
    const t = (await db().from("tasks").select("id, title, due_date, due_time, moved_by, moved_by_member, updated_by, updated_by_member").eq("id", input.id).maybeSingle()).data;
    if (t) cur = { date: t.due_date ?? "", time: norm("time", t.due_time), title: t.title, by: t.moved_by ?? t.updated_by, member: t.moved_by ? t.moved_by_member : t.updated_by_member };
  }
  if (!cur) {
    if (a.role === "boss") return { outcome: "gone", message: "This was removed by your EA ${meanwhile(m)}, so the time wasn't changed." };
    return goneFromTrash(input.kind === "meeting" ? "brief_items" : "tasks", input.id, a, input.kind === "meeting" ? "meeting" : "follow-up", m);
  }
  const base = m.base?.values;
  const target = { date: input.toDate, time: norm("time", input.toTime) };
  const today = todayLocal();
  if (base && (norm("date", base.date) !== cur.date || norm("time", base.time) !== cur.time)) {
    if (cur.date === target.date && cur.time === target.time) return { outcome: "ok", message: `It's already at ${whenLabel(cur.date, cur.time || null, today)}.` };
    const who = await whoChanged(cur.by, cur.member, a);
    const theirs = whenLabel(cur.date, cur.time || null, today);
    const yours = whenLabel(target.date, target.time || null, today);
    await logConflict(a, input.kind === "meeting" ? "brief_items" : "tasks", input.id, `Conflict on “${clip(cur.title, 60)}”: ${who} moved it to ${theirs}; ${a.role === "boss" ? "the MD" : a.name} moved it to ${yours} ${how(m)}. ${theirs} was kept; they were asked which to use.`);
    return {
      outcome: "conflict",
      conflict: {
        message: `${who} moved this to ${theirs} ${meanwhile(m)}.`,
        keepLabel: `Keep ${theirs}`,
        useLabel: `Use your ${yours}`,
        retry: { op: m.op, fields: { ...m.fields, resolves: m.id }, base: { values: { date: cur.date, time: cur.time } } },
      },
    };
  }
  return toAnswer(await RUN[m.op](fd));
}

// ─── "Clear MD's answer": the MD's answer always wins ─────────────

async function runClear(m: Mutation, a: Actor): Promise<SyncAnswer> {
  const id = m.fields.id ?? "";
  const row = UUID.test(id) ? (await db().from("brief_items").select("id, title, response, responded_at").eq("id", id).maybeSingle()).data : null;
  if (!row) return { outcome: "ok", message: "That item was removed meanwhile." };
  const base = m.base?.values;
  if (base && row.response && (row.response !== (base.response || null) || (base.responded_at && base.responded_at !== row.responded_at))) {
    const said = RESPONSE_LABEL[row.response as keyof typeof RESPONSE_LABEL] ?? row.response;
    await logConflict(a, "brief_items", id, `Conflict on “${clip(row.title, 60)}”: ${a.name} cleared the MD's answer ${how(m)}, but the MD had answered “${said}” at ${localClock(row.responded_at)}. The MD's answer was kept (the MD's answer always wins).`);
    return {
      outcome: "conflict",
      conflict: { message: `The MD answered “${said}” at ${localClock(row.responded_at)} ${meanwhile(m)}, so the MD's answer was kept.` },
    };
  }
  return toAnswer(await RUN[m.op](formOf(m.fields, m.id)));
}

// ─── Remind MD: late or too late ───────────────────────────────────

async function runPing(m: Mutation, now: Date): Promise<SyncAnswer> {
  const kind = m.fields.kind;
  const id = m.fields.id ?? "";
  if (kind === "meeting" && UUID.test(id)) {
    const it = (await db().from("brief_items").select("start_time, duration_min, brief_id").eq("id", id).maybeSingle()).data;
    const br = it ? (await db().from("briefs").select("brief_date").eq("id", it.brief_id).maybeSingle()).data : null;
    if (it && br) {
      const ended =
        br.brief_date < todayLocal(now) ||
        (!!it.start_time && localDateTimeUtc(br.brief_date, it.start_time).getTime() + (it.duration_min ?? 30) * 60_000 <= now.getTime());
      if (ended) {
        const endAt = it.start_time ? new Date(localDateTimeUtc(br.brief_date, it.start_time).getTime() + (it.duration_min ?? 30) * 60_000) : null;
        return { outcome: "failed", error: `Not sent: the meeting has already ended${endAt && br.brief_date === todayLocal(now) ? ` (at ${localClock(endAt)})` : ""}.` };
      }
    }
  }
  const minutes = Math.floor((now.getTime() - Date.parse(m.made_at)) / 60_000);
  if (minutes > LATE_PING_MINUTES && !m.confirm_late) {
    return { outcome: "confirm", minutesLate: minutes, message: `This reminder is ${minutes} minutes late. Still send it?` };
  }
  return toAnswer(await RUN.pingMd(formOf(m.fields, m.id)));
}

// ─── Send brief: tell the sender if it went out after the 9:30 reminder time ───

async function runSend(m: Mutation, now: Date): Promise<SyncAnswer> {
  const ans = toAnswer(await RUN.sendBrief(formOf(m.fields, m.id)));
  if (ans.outcome !== "ok") return ans;
  const made = Date.parse(m.made_at);
  const queued = m.offline || now.getTime() - made > 60_000;
  const today = todayLocal(now);
  const day = m.fields.for_date || today;
  if (queued && day === today && !/just sent/.test(ans.message ?? "")) {
    const { mdReminder } = await getTimes();
    if (now.getTime() > localDateTimeUtc(today, mdReminder).getTime()) {
      return {
        ...ans,
        message: `${ans.message ?? "Sent to the MD"}. It went out late, at ${localClock(now)}: after ${clock12(mdReminder)} (you tapped Send at ${localClock(new Date(made))}, while offline).`,
      };
    }
  }
  return ans;
}

// ─── Deleted meanwhile: say so, and offer to put it back (from the 7-day trash) ───

async function goneFromTrash(table: "tasks" | "brief_items", id: string, a: Actor, noun: string, m: Mutation): Promise<SyncAnswer> {
  const t = UUID.test(id)
    ? ((await db().from("deleted_items").select("row_data").eq("table_name", table).eq("row_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle()).data as { row_data: Record<string, unknown> } | null)
    : null;
  const row = t?.row_data;
  const title = String(row?.title ?? "");
  await logConflict(a, table, UUID.test(id) ? id : null, `${a.role === "boss" ? "The MD" : a.name} changed a ${noun} ${how(m)}, but it had been deleted meanwhile${title ? `: ${title}` : ""}.`);
  const message = `${title ? `“${clip(title, 60)}”` : `This ${noun}`} was deleted by someone else ${meanwhile(m)}, so your change couldn't be saved.`;
  if (!row || a.role === "boss") return { outcome: "gone", message };
  const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  if (table === "tasks") {
    return {
      outcome: "gone",
      message,
      recreate: {
        op: "addTask",
        label: `Re-create “${clip(title, 40)}”`,
        fields: {
          title,
          detail: s(row.detail),
          owner: s(row.owner),
          due_date: s(row.due_date),
          due_time: norm("time", row.due_time),
          priority: s(row.priority) || "normal",
          source: s(row.source),
          cal_field: "1",
          ...(row.on_md_calendar === false ? {} : { on_md_calendar: "on" }),
        },
      },
    };
  }
  const br = (await db().from("briefs").select("brief_date").eq("id", s(row.brief_id)).maybeSingle()).data;
  const today = todayLocal();
  if (!br || (br.brief_date !== today && br.brief_date !== addDays(today, 1))) return { outcome: "gone", message };
  return {
    outcome: "gone",
    message,
    recreate: {
      op: "addItem",
      label: `Re-create “${clip(title, 40)}”`,
      fields: {
        for_date: br.brief_date,
        kind: s(row.kind) || "fyi",
        title,
        detail: s(row.detail),
        start_time: norm("time", row.start_time),
        time_label: s(row.time_label),
        duration_min: s(row.duration_min) || "30",
        location: s(row.location),
      },
    },
  };
}

/** Apply one change (the caller has checked the sign-in). Throws on a temporary problem (database down). */
export async function runMutation(m: Mutation, session: Session, now = new Date()): Promise<SyncAnswer> {
  const ans = await runOne(m, session, now);
  // "Use your 3:00 pm" after a conflict: log how it was resolved.
  if (m.fields.resolves && UUID.test(m.fields.resolves) && (ans.outcome === "ok" || ans.outcome === "conflict")) {
    const a = actorOf(session);
    await logConflict(a, m.op, UUID.test(m.fields.id ?? "") ? m.fields.id : null, `Resolved: ${a.role === "boss" ? "the MD" : a.name} chose to use their own value instead${ans.outcome === "conflict" ? ", but it had changed again" : ""}.`);
  }
  return ans;
}

async function runOne(m: Mutation, session: Session, now: Date): Promise<SyncAnswer> {
  const a = actorOf(session);
  if (EDIT_TABLE[m.op]) return runEdit(m, a);
  if (m.op === "setTaskStatus") return runStatus(m, a);
  if (m.op === "eaMoveItem" || m.op === "mdMoveItem") return runMove(m, a);
  if (m.op === "clearResponse") return runClear(m, a);
  if (m.op === "pingMd") return runPing(m, now);
  if (m.op === "sendBrief") return runSend(m, now);
  const ans = toAnswer(await RUN[m.op](formOf(m.fields, m.id)));
  if (m.op === "respond" && ans.outcome === "failed" && /removed by your EA/.test(ans.error)) return { outcome: "gone", message: ans.error };
  return ans;
}

export type SyncReply = { status: number; body: SyncAnswer | { error: string; retry?: boolean; wrongPerson?: boolean } };

const isRedirect = (e: unknown) => String((e as Error)?.message ?? e).startsWith("NEXT_REDIRECT") || (e as { digest?: string })?.digest?.startsWith?.("NEXT_REDIRECT");

/**
 * Apply a queued change exactly once. The first time its id is seen it is claimed, applied, and the answer stored;
 * a repeat gets the stored answer. A temporary failure releases the claim, so the phone can simply try again.
 */
export async function applyOnce(m: Mutation, session: Session, now = new Date()): Promise<SyncReply> {
  const person = personOf(session);
  if (m.person !== person) return { status: 409, body: { error: "This change was made by someone else on this phone.", wrongPerson: true } };
  const claim = await db().rpc("md_claim_mutation", { p_id: m.id, p_person: person, p_op: m.op, p_stale_seconds: 90 });
  if (claim.error) throw new Error(`Could not check the change: ${claim.error.message}`);
  const c = claim.data as { state: "new" | "done" | "busy" | "other_person"; result?: SyncAnswer };
  if (c.state === "done") return { status: 200, body: { ...(c.result as SyncAnswer) } };
  if (c.state === "busy") return { status: 409, body: { error: "This change is being saved right now.", retry: true } };
  if (c.state === "other_person") return { status: 409, body: { error: "This change was made by someone else.", wrongPerson: true } };

  let answer: SyncAnswer;
  try {
    answer = await runMutation(m, session, now);
  } catch (e) {
    if (!isRedirect(e)) {
      await db().from("processed_mutations").delete().eq("id", m.id).eq("status", "pending");
      throw e;
    }
    answer = { outcome: "failed", error: "You aren't allowed to do this." };
  }
  if (answer.outcome === "confirm") {
    // Nothing was applied: the same change can come back with the person's answer.
    await db().from("processed_mutations").delete().eq("id", m.id).eq("status", "pending");
    return { status: 200, body: answer };
  }
  // The stored answer never keeps an Undo token: it's only useful to the tap that's waiting for it right now.
  const { undo: _undo, ...stored } = answer as SyncAnswer & { undo?: unknown };
  const fin = await db().from("processed_mutations").update({ status: "done", result: stored, finished_at: new Date().toISOString() }).eq("id", m.id);
  if (fin.error) console.error("processed_mutations", fin.error.message);
  return { status: 200, body: answer };
}

"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { localMidnightUtc, todayLocal } from "@/lib/dates";
import { notify, notifyMember } from "@/lib/push";
import { actorOf } from "@/lib/team";
import { applyMove, moveInputFrom } from "@/lib/moves";
import { clip } from "@/lib/ping-text";
import { signalChange } from "@/lib/live";
import { fail, ok, type ActionResult } from "@/lib/action-result";

export type AnswerResult = { ok: boolean; message?: string; stamp: number };

const RESPONSES = ["approve", "discuss", "delegate"] as const;
type Resp = (typeof RESPONSES)[number];

const MESSAGES: Record<string, string> = {
  past_day: "This plan is from a day that has passed, so it can't be changed here. Please ask your EA.",
  not_sent: "This item isn't on your plan yet.",
  not_found: "This item was removed by your EA. Please pull down to refresh.",
  not_decision: "This item doesn't need an answer.",
  need_name: "Please choose or type who should handle it.",
  bad_response: "Please tap Approve, Discuss or Delegate.",
};

function refresh() {
  revalidatePath("/boss", "layout");
  revalidatePath("/ea", "layout");
  signalChange("brief"); // the EAs' open screens update by themselves
}

type RpcResult = {
  ok: boolean;
  error?: string;
  unchanged?: boolean;
  title?: string;
  task_id?: string | null;
  created_by?: string | null;
  created_by_member?: string | null;
};

async function answer(id: string, response: Resp | null, note: string | null, delegateTo: string | null): Promise<RpcResult> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "not_found" };
  const { data, error } = await db().rpc("md_respond", {
    p_item: id,
    p_response: response,
    p_note: note,
    p_delegate_to: delegateTo,
    p_today: todayLocal(),
    p_any_day: false,
  });
  if (error) throw new Error(`Database error while trying to save your answer: ${error.message}`);
  return data as RpcResult;
}

/** Approve / Discuss / Delegate. Only for decisions on today's sent plan. */
export async function respond(_prev: AnswerResult | null, fd: FormData): Promise<AnswerResult> {
  await requireRole("boss");
  const id = String(fd.get("id") || "");
  const response = String(fd.get("response") || "") as Resp;
  if (!RESPONSES.includes(response)) return { ok: false, message: MESSAGES.bad_response, stamp: Date.now() };
  const note = String(fd.get("note") || "").trim().slice(0, 1000) || null;
  const delegateTo = String(fd.get("delegate_to") || "").trim().slice(0, 100) || null;
  if (response === "delegate" && !delegateTo) return { ok: false, message: MESSAGES.need_name, stamp: Date.now() };

  const r = await answer(id, response, note, delegateTo);
  if (!r.ok) return { ok: false, message: MESSAGES[r.error ?? ""] ?? "That didn't work. Please try again.", stamp: Date.now() };

  if (!r.unchanged) {
    const title =
      response === "approve" ? "MD approved" : response === "discuss" ? "MD wants to discuss" : `MD delegated to ${delegateTo}`;
    const payload = {
      title,
      body: note ? `${r.title}: “${note}”` : String(r.title),
      url: response === "delegate" ? "/ea/followups" : "/ea",
      tag: `answer-${id}`,
    };
    await notify("ea", payload);
    // The other EA hears about answers to decisions they added.
    if (r.created_by === "co_ea" && r.created_by_member) await notifyMember(r.created_by_member, payload);
  }
  refresh();
  return { ok: true, stamp: Date.now() };
}

/** Let the MD change their answer today. A follow-up created by delegating is removed if nobody has started on it. */
export async function changeAnswer(_prev: AnswerResult | null, fd: FormData): Promise<AnswerResult> {
  await requireRole("boss");
  const r = await answer(String(fd.get("id") || ""), null, null, null);
  if (!r.ok) return { ok: false, message: MESSAGES[r.error ?? ""] ?? "That didn't work. Please try again.", stamp: Date.now() };
  refresh();
  return { ok: true, stamp: Date.now() };
}

// ─── Reminders from the EAs ("Remind MD") and changing a time ──────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const itemOf = (fd: FormData | null) => {
  const kind = String(fd?.get?.("kind") ?? "");
  const id = String(fd?.get?.("id") ?? "");
  return (kind === "meeting" || kind === "followup") && UUID.test(id) ? { kind, id } : null;
};

/** The MD opened an item: today's reminders about it count as seen (the EAs see "Seen"). */
export async function markSeen(fd: FormData): Promise<ActionResult> {
  await requireRole("boss");
  const it = itemOf(fd);
  if (!it) return ok();
  const res = await db()
    .from("pings")
    .update({ opened_at: new Date().toISOString() })
    .eq("item_id", it.id)
    .is("opened_at", null)
    .gte("created_at", localMidnightUtc(todayLocal()))
    .select("id");
  if ((res.data ?? []).length) {
    revalidatePath("/ea", "layout");
    signalChange("pings");
  }
  return ok();
}

/** "Got it": the EAs see "MD: Got it", and whoever reminded them gets a short notification. */
export async function gotIt(fd: FormData): Promise<ActionResult> {
  await requireRole("boss");
  const it = itemOf(fd);
  if (!it) return fail("This item couldn't be found. Please go back and refresh.");
  const now = new Date().toISOString();
  const since = localMidnightUtc(todayLocal());
  await db().from("pings").update({ opened_at: now }).eq("item_id", it.id).is("opened_at", null).gte("created_at", since);
  const acked = ((
    await db()
      .from("pings")
      .update({ acknowledged_at: now })
      .eq("item_id", it.id)
      .is("acknowledged_at", null)
      .gte("created_at", since)
      .select("sent_by, sent_by_member, item_title")
  ).data ?? []) as { sent_by: string; sent_by_member: string | null; item_title: string }[];
  if (acked.length) {
    const payload = {
      title: "MD: Got it",
      body: clip(acked[0].item_title, 120),
      url: it.kind === "meeting" ? `/ea#item-${it.id}` : `/ea/followups#task-${it.id}`,
      tag: `ack-${it.id}`,
    };
    const members = new Set(acked.filter((p) => p.sent_by === "co_ea" && p.sent_by_member).map((p) => p.sent_by_member!));
    await Promise.all([
      ...(acked.some((p) => p.sent_by === "ea") ? [notify("ea", payload)] : []),
      ...[...members].map((m) => notifyMember(m, payload)),
    ]);
  }
  refresh();
  return ok(acked.length ? "Thank you. Your EA can see you've got it." : "OK");
}

/** "Change time": applies straight away. Only today's and future items they can see; never past days. */
export async function mdMoveItem(fd: FormData): Promise<ActionResult> {
  const session = await requireRole("boss");
  const input = moveInputFrom(fd);
  if ("error" in input) return fail(input.error);
  const r = await applyMove(actorOf(session), input);
  refresh();
  return r;
}

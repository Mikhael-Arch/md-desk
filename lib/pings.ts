import "server-only";
import { db, must } from "./db";
import { localMidnightUtc, localTime, todayLocal } from "./dates";
import { notify, phonesFor } from "./push";
import { NO_PHONE, PING_GAP_SECONDS, pingMessage, pingPush, type PingItem, type PingKind } from "./ping-text";
import { getPeople, personName, type Actor } from "./team";
import { fail, ok, type ActionResult } from "./action-result";
import type { ItemKind } from "./reminders";
import { LIMITS, withinLimit } from "./rate-limit";
import { getBrand } from "./brand-server";

// "Remind MD": an EA sends the MD a push about one meeting or follow-up, right now.

export type PingRow = {
  id: string;
  item_kind: ItemKind;
  item_id: string;
  item_title: string;
  message: string;
  sent_by: "ea" | "co_ea";
  sent_by_member: string | null;
  delivered: number | null;
  opened_at: string | null;
  acknowledged_at: string | null;
  created_at: string;
};

export type TimeChange = {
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

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);

/** What the MD would be reminded about, if they can see it. */
export async function loadPingItem(kind: ItemKind, id: string, today = todayLocal()): Promise<{ item: PingItem } | { error: string }> {
  if (kind === "meeting") {
    const it = (await db().from("brief_items").select("id, kind, title, start_time, brief_id").eq("id", id).maybeSingle()).data;
    if (!it || it.kind !== "meeting") return { error: "This meeting was removed. Please reload." };
    const br = (await db().from("briefs").select("brief_date, sent_at").eq("id", it.brief_id).maybeSingle()).data;
    if (!br) return { error: "This meeting was removed. Please reload." };
    if (br.brief_date < today) return { error: "This meeting was on a past day." };
    if (!br.sent_at) return { error: "The MD can't see this yet: send the brief first, then send the reminder." };
    return { item: { kind, title: it.title, date: br.brief_date, time: hhmm(it.start_time) } };
  }
  const t = (await db().from("tasks").select("id, title, status, on_md_calendar, due_date, due_time").eq("id", id).maybeSingle()).data;
  if (!t) return { error: "This follow-up was removed. Please reload." };
  if (t.status === "done") return { error: "This follow-up is already done." };
  if (t.on_md_calendar === false)
    return { error: "This follow-up is internal, so the MD can't see it. Switch on “On MD's calendar” first." };
  return { item: { kind, title: t.title, date: t.due_date, time: hhmm(t.due_time) } };
}

type PingRpc = { ok: boolean; error?: string; duplicate?: boolean; id?: string; last_at?: string; next_at?: string; last_by?: string; last_by_member?: string | null };

/** Send a ping now. Refuses a second ping on the same item within 3 minutes; a repeated tap sends nothing. */
export async function sendPing(
  a: Actor,
  input: { kind: ItemKind; id: string; messageKind: PingKind; note: string | null; clientKey: string | null },
  now = new Date()
): Promise<ActionResult> {
  const found = await loadPingItem(input.kind, input.id, todayLocal(now));
  if ("error" in found) return fail(found.error);
  const msg = pingMessage(input.messageKind, found.item, now, input.note, (await getBrand()).mdAddress);
  if (!msg.ok) return fail(msg.error);
  if ((await phonesFor("boss")) === 0) return fail(NO_PHONE);
  if (!(await withinLimit(LIMITS.ping, `${a.role}:${a.memberId ?? ""}`))) {
    return fail("Too many reminders in the last hour. Please call the MD instead, or try again later.");
  }

  const { data, error } = await db().rpc("md_ping", {
    p_kind: input.kind,
    p_item: input.id,
    p_title: found.item.title,
    p_message_kind: input.messageKind,
    p_message: msg.text,
    p_by: a.role,
    p_member: a.memberId,
    p_client_key: input.clientKey,
    p_now: now.toISOString(),
    p_gap_seconds: PING_GAP_SECONDS,
  });
  if (error) throw new Error(`Database error while trying to remind the MD: ${error.message}`);
  const r = data as PingRpc;
  if (!r.ok) {
    if (r.error === "too_soon") {
      const people = await getPeople();
      const who = personName(r.last_by, r.last_by_member, a, people);
      return fail(
        `${who === "me" ? "You" : who.charAt(0).toUpperCase() + who.slice(1)} reminded the MD at ${localTime(r.last_at)}. ` +
          `To avoid too many alerts, you can send another reminder at ${localTime(r.next_at)}.`
      );
    }
    return fail("That didn't work. Please try again.");
  }
  if (r.duplicate) return ok("Already sent");

  const push = pingPush(found.item, msg.text, now);
  const res = await notify("boss", {
    ...push,
    url: `/boss/item/${input.kind}/${input.id}?ping=${r.id}`,
    tag: `ping-${input.id}`,
    renotify: true,
  });
  await db().from("pings").update({ delivered: res.sent }).eq("id", r.id!);
  if (res.sent === 0) return fail(NO_PHONE);
  return ok("Sent to the MD");
}

/** Today's latest ping for each item (pings are few, so all of today's are read at once). */
export async function todaysPings(today = todayLocal()): Promise<Map<string, PingRow>> {
  const rows = must(
    await db()
      .from("pings")
      .select("id, item_kind, item_id, item_title, message, sent_by, sent_by_member, delivered, opened_at, acknowledged_at, created_at")
      .gte("created_at", localMidnightUtc(today))
      .order("created_at", { ascending: false })
      .limit(500),
    "load today's reminders"
  ) as PingRow[];
  const map = new Map<string, PingRow>();
  for (const p of rows) if (!map.has(p.item_id)) map.set(p.item_id, p);
  return map;
}

/** Time changes for these items, newest first (only call with items that were moved). */
export async function timeChangesFor(ids: string[]): Promise<Map<string, TimeChange[]>> {
  const map = new Map<string, TimeChange[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    if (!chunk.length) continue;
    const rows = must(
      await db()
        .from("time_changes")
        .select("id, item_id, from_date, from_time, from_label, to_date, to_time, note, changed_by, changed_by_member, created_at")
        .in("item_id", chunk)
        .order("created_at", { ascending: false })
        .limit(1000),
      "load time changes"
    ) as TimeChange[];
    for (const c of rows) map.set(c.item_id, [...(map.get(c.item_id) ?? []), c]);
  }
  return map;
}

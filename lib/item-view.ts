import "server-only";
import { todayLocal } from "./dates";
import { phonesFor } from "./push";
import { timeChangesFor, todaysPings, type PingRow, type TimeChange } from "./pings";
import { whenLabel } from "./reschedule";
import { personName, type Actor, type People } from "./team";
import type { PingView } from "@/components/PingStatus";
import { getBrand } from "./brand-server";

// What the EA screens show under a meeting or follow-up: today's ping (sent / seen / got it) and "Moved by MD from 2:00 pm".

export async function itemExtras(movedIds: string[], today = todayLocal()) {
  const [base, moves] = await Promise.all([pingExtras(today), timeChangesFor(movedIds)]);
  return { ...base, moves };
}

/** Today's pings and whether the MD's phone gets notifications: these don't depend on the items, so they load alongside them. */
export async function pingExtras(today = todayLocal()) {
  const [pings, mdPhones, brand] = await Promise.all([
    todaysPings(today),
    phonesFor("boss").catch(() => 1), // if this check fails, don't show a false "no phone" warning
    getBrand(),
  ]);
  return { pings, mdPhoneOff: mdPhones === 0, mdAddress: brand.mdAddress };
}

/** Time changes (newest first) grouped by item, from rows loaded with the plan (getBrief's moves). */
export function groupMoves(rows: TimeChange[]): Map<string, TimeChange[]> {
  const map = new Map<string, TimeChange[]>();
  for (const c of rows) map.set(c.item_id, [...(map.get(c.item_id) ?? []), c]);
  return map;
}

const who = (by: string, member: string | null, viewer: Actor, people: People) => {
  if (by === "boss") return "MD";
  const n = personName(by, member, viewer, people);
  return n === "me" ? "you" : n;
};

export function pingView(p: PingRow, viewer: Actor, people: People): PingView {
  return {
    sentAt: p.created_at,
    by: who(p.sent_by, p.sent_by_member, viewer, people),
    message: p.message,
    delivered: p.delivered,
    openedAt: p.opened_at,
    ackAt: p.acknowledged_at,
  };
}

export type MovedLine = { by: string; from: string | null; note: string | null; history: { when: string; text: string }[] };

/** "Moved by MD from 2:00 pm", plus each change for the history list (newest first). */
export function movedLine(changes: TimeChange[] | undefined, viewer: Actor, people: People): MovedLine | null {
  if (!changes?.length) return null;
  const label = (c: TimeChange, side: "from" | "to") => {
    const date = side === "from" ? c.from_date : c.to_date;
    const time = (side === "from" ? c.from_time : c.to_time)?.slice(0, 5) ?? null;
    if (side === "from" && !time && c.from_label) return c.from_label;
    return date ? whenLabel(date, time, c.to_date) : null;
  };
  const last = changes[0];
  return {
    by: who(last.changed_by, last.changed_by_member, viewer, people),
    from: label(last, "from"),
    note: last.note,
    history: changes.map((c) => ({
      when: c.created_at,
      text: `${who(c.changed_by, c.changed_by_member, viewer, people)}: ${label(c, "from") ?? "no time"} › ${label(c, "to")}${c.note ? ` (“${c.note}”)` : ""}`,
    })),
  };
}

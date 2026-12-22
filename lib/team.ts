import "server-only";
import { db, must } from "./db";
import type { Role, Session } from "./auth";
import { localTime } from "./dates";
import { notify } from "./push";

/** Only one co-EA for now. Raise this (and the Manage access screen) to allow more later. */
export const MAX_CO_EAS = 1;
/** Changes by the co-EA within this window are grouped into one notification to the lead EA. */
export const ACTIVITY_WINDOW_MS = 5 * 60 * 1000;

export type TeamMember = { id: string; role: "co_ea"; name: string; active: boolean; passcode_hash?: string | null; created_at: string };

/** The person doing something. */
export type Actor = { role: Role; memberId: string | null; name: string };

export function actorOf(s: Pick<Session, "role" | "member_id" | "member_name">): Actor {
  return {
    role: s.role,
    memberId: s.role === "co_ea" ? s.member_id : null,
    name: s.role === "co_ea" ? s.member_name || "EA" : s.role === "boss" ? "MD" : "Lead EA",
  };
}

export const isLead = (a: Actor) => a.role === "ea";

// ─── Who added / changed what ──────────────────────────────────────────

export type Stamped = {
  created_by?: string | null;
  created_by_member?: string | null;
  updated_by?: string | null;
  updated_by_member?: string | null;
};

export function createdStamp(a: Actor) {
  return { created_by: a.role, created_by_member: a.memberId, updated_by: null, updated_by_member: null };
}
export function updatedStamp(a: Actor) {
  return { updated_by: a.role, updated_by_member: a.memberId };
}

/** Did this person add it? Old rows without a record count as the lead EA's. */
export function addedBy(a: Actor, row: Stamped): boolean {
  const by = row.created_by ?? "ea";
  if (a.role === "co_ea") return by === "co_ea" && row.created_by_member === a.memberId;
  return by === a.role;
}

export type People = { leadName: string; members: Map<string, string> };

export async function getPeople(): Promise<People> {
  const [lead, members] = await Promise.all([
    db().from("app_settings").select("value").eq("key", "lead_name").maybeSingle(),
    db().from("team_members").select("id, name"),
  ]);
  return {
    leadName: (lead.data?.value as string | undefined)?.trim() || "the lead EA",
    members: new Map(((members.data ?? []) as { id: string; name: string }[]).map((m) => [m.id, m.name])),
  };
}

export function personName(by: string | null | undefined, member: string | null | undefined, viewer: Actor, people: People): string {
  const who = by ?? "ea";
  if (who === viewer.role && (who !== "co_ea" || member === viewer.memberId)) return "me";
  if (who === "ea") return people.leadName;
  if (who === "co_ea") return (member && people.members.get(member)) || "the other EA";
  if (who === "boss") return "the MD";
  return "the Whisper helper";
}

/** "Added by me", "Added by Chris", "Added by the MD", plus "· changed by …" when someone else edited it. EA screens only. */
export function stampLabel(row: Stamped, viewer: Actor, people: People): string {
  const added = personName(row.created_by, row.created_by_member, viewer, people);
  let s = `Added by ${added}`;
  if (row.updated_by && (row.updated_by !== (row.created_by ?? "ea") || row.updated_by_member !== row.created_by_member)) {
    const changed = personName(row.updated_by, row.updated_by_member, viewer, people);
    if (changed !== added) s += ` · changed by ${changed}`;
  }
  return s;
}

// ─── Permission messages (shown when someone tries something they can't do) ───

export const NOT_ALLOWED = {
  leadOnly: "Only the lead EA can do that.",
  othersItem: "You can only change or remove items you added.",
  sent: "This brief has already been sent, so your items can't be changed now. Ask the lead EA if something needs fixing.",
};

// ─── The co-EA's activity: log + grouped notifications to the lead EA ───

/** Record something the co-EA did, and notify the lead EA (grouped). Does nothing for the lead EA or MD. */
export async function recordActivity(a: Actor, action: string, summary: string, kind?: string, itemId?: string | null) {
  if (a.role !== "co_ea") return;
  try {
    await db().from("team_activity").insert({
      member_id: a.memberId,
      actor_name: a.name,
      action,
      item_kind: kind ?? null,
      item_id: itemId ?? null,
      summary: summary.slice(0, 300),
    });
    await flushActivity();
  } catch (err) {
    console.error("recordActivity failed", err); // never let a notification problem break the save itself
  }
}

/**
 * Send the lead EA one notification for the co-EA's changes that haven't been notified yet.
 * If a notification went out in the last 5 minutes, wait: the changes are grouped into the next one.
 * Called after each change, on page loads, by the co-EA's open app after 5 minutes, and by the daily cron.
 */
export async function flushActivity(now = new Date()): Promise<number> {
  const pending = must(
    await db().from("team_activity").select("id").is("notified_at", null).order("created_at").limit(50),
    "check the co-EA's changes"
  ) as { id: string }[];
  if (pending.length === 0) return 0;
  const last = must(
    await db().from("team_activity").select("notified_at").not("notified_at", "is", null).order("notified_at", { ascending: false }).limit(1),
    "check the last notification"
  ) as { notified_at: string }[];
  if (last.length && now.getTime() - new Date(last[0].notified_at).getTime() < ACTIVITY_WINDOW_MS) return 0;

  // Claim them (so two flushes at once can't send the same change twice).
  const claimed = must(
    await db()
      .from("team_activity")
      .update({ notified_at: now.toISOString() })
      .in("id", pending.map((p) => p.id))
      .is("notified_at", null)
      .select("actor_name, summary, created_at"),
    "mark changes notified"
  ) as { actor_name: string; summary: string; created_at: string }[];
  if (claimed.length === 0) return 0;
  claimed.sort((x, y) => x.created_at.localeCompare(y.created_at));

  const name = claimed[0].actor_name;
  const title = claimed.length === 1 ? `${name} ${claimed[0].summary}` : `${name} made ${claimed.length} changes`;
  const body =
    claimed.length === 1
      ? `At ${localTime(claimed[0].created_at)}. Tap to check.`
      : claimed.map((c) => c.summary).join("; ").slice(0, 220);
  await notify("ea", { title: title.slice(0, 120), body, url: "/ea", tag: "team-activity" });
  return claimed.length;
}

// ─── Settings and the team ───────────────────────────────────────────

export async function getSetting(key: string): Promise<string | null> {
  const r = await db().from("app_settings").select("value").eq("key", key).maybeSingle();
  if (r.error) throw new Error(`Database error while trying to load a setting: ${r.error.message}`);
  return (r.data?.value as string | null) ?? null;
}

export async function setSetting(key: string, value: string | null) {
  must(
    await db().from("app_settings").upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" }),
    "save a setting"
  );
}

export async function activeCoEas(): Promise<TeamMember[]> {
  return must(
    await db().from("team_members").select("id, role, name, active, created_at").eq("active", true).order("created_at"),
    "load the team"
  ) as TeamMember[];
}

/** Owner names match a member if they equal their full name or their first name (case and spaces ignored). */
export function ownerMatches(owner: string | null, name: string): boolean {
  const o = (owner || "").trim().toLowerCase().replace(/\s+/g, " ");
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  if (!o || !n) return false;
  return o === n || o === n.split(" ")[0];
}

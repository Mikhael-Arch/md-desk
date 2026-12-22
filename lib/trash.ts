import "server-only";
import { randomBytes } from "crypto";
import { db, must } from "./db";
import type { Actor } from "./team";

// Deleting puts a copy here first, so "Undo" (shown for 10 seconds) can put it back.
// Copies are kept for 7 days (the daily cron clears older ones); undo itself is allowed for 10 minutes.

export type TrashTable = "brief_items" | "tasks" | "decisions" | "voice_notes";
export const UNDO_WINDOW_MS = 10 * 60 * 1000;
export const TRASH_KEEP_DAYS = 7;

/** Copy the row to the trash, then delete it. Returns the undo token, or null if it was already gone. */
export async function trashAndDelete(table: TrashTable, id: string, a: Actor): Promise<string | null> {
  const row = must(await db().from(table).select("*").eq("id", id).maybeSingle(), "find the item to remove") as Record<string, unknown> | null;
  if (!row) return null;
  // Remember links that the database will clear on delete, so Undo can restore them.
  let links: Record<string, string[]> | null = null;
  if (table === "tasks") {
    const [items, decisions] = await Promise.all([
      db().from("brief_items").select("id").eq("follow_up_task_id", id),
      db().from("decisions").select("id").eq("follow_up_task_id", id),
    ]);
    links = {
      brief_items: (must(items, "check links") as { id: string }[]).map((r) => r.id),
      decisions: (must(decisions, "check links") as { id: string }[]).map((r) => r.id),
    };
  }
  if (table === "brief_items") {
    const [tasks, carried] = await Promise.all([
      db().from("tasks").select("id").eq("brief_item_id", id),
      db().from("brief_items").select("id").eq("carried_from", id),
    ]);
    links = {
      tasks: (must(tasks, "check links") as { id: string }[]).map((r) => r.id),
      carried: (must(carried, "check links") as { id: string }[]).map((r) => r.id),
    };
  }
  const token = randomBytes(24).toString("base64url");
  must(
    await db().from("deleted_items").insert({
      token,
      table_name: table,
      row_id: id,
      row_data: row,
      links,
      deleted_by: a.role,
      deleted_by_member: a.memberId,
    }),
    "keep a copy for Undo"
  );
  must(await db().from(table).delete().eq("id", id), "remove it");
  return token;
}

/** Put a deleted row back. Only the person who deleted it, or the lead EA, within the undo window. */
export async function restore(token: string, a: Actor): Promise<{ ok: true; table: TrashTable; id?: string } | { ok: false; error: string }> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return { ok: false, error: "Nothing to undo." };
  const t = must(await db().from("deleted_items").select("*").eq("token", token).maybeSingle(), "find what was deleted") as {
    id: string;
    table_name: TrashTable;
    row_id: string;
    row_data: Record<string, unknown>;
    links: Record<string, string[]> | null;
    deleted_by: string;
    deleted_by_member: string | null;
    created_at: string;
    restored_at: string | null;
  } | null;
  if (!t) return { ok: false, error: "Nothing to undo." };
  const sameDeleter = t.deleted_by === a.role && (a.role !== "co_ea" || t.deleted_by_member === a.memberId);
  if (!sameDeleter && a.role !== "ea") return { ok: false, error: "Only the person who deleted it can undo." };
  if (t.restored_at) return { ok: true, table: t.table_name };
  if (Date.now() - new Date(t.created_at).getTime() > UNDO_WINDOW_MS) return { ok: false, error: "It's too late to undo this (10 minutes)." };

  const row = { ...t.row_data };
  if (t.table_name === "brief_items") {
    const brief = (await db().from("briefs").select("sent_at").eq("id", String(row.brief_id)).maybeSingle()).data;
    if (!brief) return { ok: false, error: "Can't undo: the day's brief it belonged to was removed." };
    // Same rule as editing: the other EA can't change a brief once it's sent, so they can't put items back into one either.
    if (brief.sent_at && a.role === "co_ea") return { ok: false, error: "Today's brief has been sent since, so only the lead EA can put this back." };
  }
  // Links to things that were deleted meanwhile are dropped (instead of failing).
  const FKS: Record<TrashTable, [string, string][]> = {
    brief_items: [["follow_up_task_id", "tasks"], ["carried_from", "brief_items"]],
    tasks: [["brief_item_id", "brief_items"]],
    decisions: [["follow_up_task_id", "tasks"]],
    voice_notes: [],
  };
  for (const [col, ref] of FKS[t.table_name]) {
    if (!row[col]) continue;
    const exists = (await db().from(ref).select("id").eq("id", String(row[col])).maybeSingle()).data;
    if (!exists) row[col] = null;
  }

  // Claim it first, so two taps can't restore twice.
  const claimed = must(
    await db().from("deleted_items").update({ restored_at: new Date().toISOString() }).eq("id", t.id).is("restored_at", null).select("id"),
    "undo"
  ) as { id: string }[];
  if (claimed.length === 0) return { ok: true, table: t.table_name };

  const ins = await db().from(t.table_name).insert(row);
  if (ins.error) {
    await db().from("deleted_items").update({ restored_at: null }).eq("id", t.id);
    if (ins.error.code === "23503") return { ok: false, error: "Can't undo: something it belonged to was removed meanwhile." };
    if (ins.error.code === "23505") return { ok: true, table: t.table_name }; // already back
    throw new Error(`Database error while trying to undo: ${ins.error.message}`);
  }
  if (t.table_name === "tasks" && t.links) {
    for (const table of ["brief_items", "decisions"] as const) {
      const ids = t.links[table] ?? [];
      if (ids.length) await db().from(table).update({ follow_up_task_id: t.row_id }).in("id", ids).is("follow_up_task_id", null);
    }
  }
  if (t.table_name === "brief_items" && t.links) {
    if (t.links.tasks?.length) await db().from("tasks").update({ brief_item_id: t.row_id }).in("id", t.links.tasks).is("brief_item_id", null);
    if (t.links.carried?.length) await db().from("brief_items").update({ carried_from: t.row_id }).in("id", t.links.carried).is("carried_from", null);
  }
  return { ok: true, table: t.table_name, id: t.row_id };
}

"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { actorOf, recordActivity } from "@/lib/team";
import { restore } from "@/lib/trash";
import { rescheduleReminders } from "@/lib/reminders";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { signalChange } from "@/lib/live";

/** Put back something that was just deleted (the Undo button on the "Removed" message). */
export async function undoDelete(token: string): Promise<ActionResult> {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const r = await restore(typeof token === "string" ? token : "", a);
  if (!r.ok) return fail(r.error);
  await recordActivity(a, "restored", "undid a delete", r.table);
  // A moved meeting or follow-up that comes back gets its reminders back (if its time is still ahead).
  if (r.id && r.table === "brief_items") await rescheduleReminders("meeting", r.id);
  if (r.id && r.table === "tasks") await rescheduleReminders("followup", r.id);
  revalidatePath("/ea", "layout");
  revalidatePath("/boss", "layout");
  signalChange("all");
  return ok("Restored");
}

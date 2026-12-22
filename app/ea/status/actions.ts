"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { ok, type ActionResult } from "@/lib/action-result";
import { runReminderTick } from "@/lib/reminders";

/** Lead EA only: clear the error list once the problems are dealt with. */
export async function clearErrors(): Promise<ActionResult> {
  await requireRole("ea");
  must(await db().from("error_log").delete().gte("created_at", "1970-01-01"), "clear the error list");
  revalidatePath("/ea/status");
  return ok("Cleared");
}

/** Lead EA only: send any reminders that are due now (the same as the every-minute check), for testing. */
export async function runReminderCheck(): Promise<ActionResult> {
  await requireRole("ea");
  const r = await runReminderTick();
  revalidatePath("/ea/status");
  return ok(
    r.claimed === 0
      ? "Checked: nothing due right now"
      : `Checked: ${r.sent} sent${r.retrying ? `, ${r.retrying} will be retried` : ""}${r.failed ? `, ${r.failed} failed` : ""}`
  );
}

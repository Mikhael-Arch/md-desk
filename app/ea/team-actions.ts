"use server";
import { requireRole } from "@/lib/auth";
import { flushActivity } from "@/lib/team";

/** Called by the co-EA's open app 5 minutes after a change, to send the grouped notification to the lead EA. */
export async function flushPending(): Promise<number> {
  await requireRole("ea", "co_ea");
  return flushActivity();
}

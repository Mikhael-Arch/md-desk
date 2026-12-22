"use server";
import { revalidatePath } from "next/cache";
import { logAuthEvent, requireRole } from "@/lib/auth";
import { resetFeed } from "@/lib/calendar";
import { activeCoEas } from "@/lib/team";
import { ok, type ActionResult } from "@/lib/action-result";

// Reset = the old calendar link stops working at once; the person must add the new one to their calendar.

/** Lead EA only: new link for the MD (e.g. if the old one was shared by mistake). */
export async function resetMdCalendar(): Promise<ActionResult> {
  const me = await requireRole("ea");
  await resetFeed("boss");
  await logAuthEvent("calendar_reset", "boss", me.device_label, "MD's calendar link reset");
  revalidatePath("/ea/access");
  revalidatePath("/boss");
  return ok("New link made. The old one has stopped working. Send the MD the new one.");
}

/** Lead EA only: new link for the other EA. */
export async function resetCoEaCalendar(fd: FormData): Promise<ActionResult> {
  const me = await requireRole("ea");
  const memberId = String(fd.get("member_id") || "");
  const member = (await activeCoEas()).find((m) => m.id === memberId);
  if (!member) return ok();
  await resetFeed("co_ea", member.id);
  await logAuthEvent("calendar_reset", "co_ea", me.device_label, `${member.name}'s calendar link reset`);
  revalidatePath("/ea", "layout");
  return ok(`New link made for ${member.name}. Their old one has stopped working.`);
}

/** Either EA: a new link for themselves. */
export async function resetMyCalendar(): Promise<ActionResult> {
  const me = await requireRole("ea", "co_ea");
  await resetFeed(me.role === "co_ea" ? "co_ea" : "ea", me.role === "co_ea" ? me.member_id : null);
  await logAuthEvent("calendar_reset", me.role, me.device_label, "Own calendar link reset");
  revalidatePath("/ea/more");
  return ok("New link made. Add it to your calendar again; the old one has stopped working.");
}

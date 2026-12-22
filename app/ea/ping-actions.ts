"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { actorOf } from "@/lib/team";
import { sendPing } from "@/lib/pings";
import { applyMove, moveInputFrom } from "@/lib/moves";
import { PING_KINDS, PING_NOTE_MAX, type PingKind } from "@/lib/ping-text";
import { fail, type ActionResult } from "@/lib/action-result";
import { signalChange } from "@/lib/live";

// "Remind MD" and "Change time" for either EA (lead or co-EA). Checked on the server, like every action.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (fd: FormData, k: string, max: number) => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim().slice(0, max) : "";
};

function refresh() {
  revalidatePath("/ea", "layout");
  revalidatePath("/boss", "layout");
  signalChange("pings");
}

/** Send the MD a push about one meeting or follow-up, right now. */
export async function pingMd(fd: FormData): Promise<ActionResult> {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const kind = text(fd, "kind", 20);
  const id = text(fd, "id", 64);
  if ((kind !== "meeting" && kind !== "followup") || !UUID.test(id)) return fail("That item couldn't be found. Please reload.");
  const messageKind = text(fd, "message", 20) as PingKind;
  if (!PING_KINDS.includes(messageKind)) return fail("Please choose a message.");
  const r = await sendPing(a, {
    kind,
    id,
    messageKind,
    note: messageKind === "custom" ? text(fd, "note", PING_NOTE_MAX * 4) : null,
    clientKey: text(fd, "client_key", 80) || null,
  });
  refresh();
  return r;
}

/** Change a meeting's or follow-up's time from an EA screen. The MD is told. */
export async function eaMoveItem(fd: FormData): Promise<ActionResult> {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const input = moveInputFrom(fd);
  if ("error" in input) return fail(input.error);
  const r = await applyMove(a, input);
  refresh();
  return r;
}

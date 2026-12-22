"use server";
import { revalidatePath } from "next/cache";
import { trashAndDelete } from "@/lib/trash";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { fail, ok, okWithId, type ActionResult } from "@/lib/action-result";
import { signalChange } from "@/lib/live";
import { actorOf, addedBy, createdStamp, isLead, recordActivity, updatedStamp } from "@/lib/team";

// The voice notes inbox is shared by both EAs. Either can add notes and mark any note done;
// only the lead EA, or whoever added a note, can delete it.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};
const idOf = (fd: FormData) => {
  const v = text(fd, "id");
  return UUID.test(v) ? v : null;
};

export async function addVoiceNote(fd: FormData): Promise<ActionResult> {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const transcript = text(fd, "transcript").trim().slice(0, 20000);
  if (!transcript) return fail("Please paste the transcript or message first.");
  const label = text(fd, "label").trim().slice(0, 120) || null;
  const key = text(fd, "client_key").slice(0, 80) || null;
  const res = await db()
    .from("voice_notes")
    .insert({ source: "paste", label, transcript, ...createdStamp(a), client_key: key })
    .select("id")
    .maybeSingle();
  if (res.error?.code === "23505") {
    const prev = key ? (await db().from("voice_notes").select("id").eq("client_key", key).maybeSingle()).data : null;
    return okWithId(prev?.id, "Already saved");
  }
  const row = must(res, "save the transcript");
  await recordActivity(a, "added", `added a voice note to the inbox${label ? `: ${label}` : ""}`, "voice_note", row?.id);
  revalidatePath("/ea", "layout");
  signalChange("inbox");
  return okWithId(row?.id, "Added to the inbox");
}

export async function setVoiceNoteStatus(fd: FormData): Promise<ActionResult> {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const id = idOf(fd);
  if (!id) return fail("That note couldn't be found. Please reload.");
  const status = text(fd, "status") === "done" ? "done" : "new";
  must(
    await db()
      .from("voice_notes")
      .update({ status, updated_at: new Date().toISOString(), ...updatedStamp(a) })
      .eq("id", id),
    "update the voice note"
  );
  revalidatePath("/ea", "layout");
  signalChange("inbox");
  return ok();
}

export async function deleteVoiceNote(fd: FormData): Promise<ActionResult> {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const id = idOf(fd);
  if (!id) return ok();
  const note = (await db().from("voice_notes").select("id, label, created_by, created_by_member").eq("id", id).maybeSingle()).data;
  if (!note) return ok();
  if (!isLead(a) && !addedBy(a, note)) return fail("You can only delete notes you added. You can mark it done instead.");
  const token = await trashAndDelete("voice_notes", id, a);
  await recordActivity(a, "removed", `deleted a voice note${note.label ? `: ${note.label}` : ""}`, "voice_note", id);
  revalidatePath("/ea", "layout");
  signalChange("inbox");
  return ok("Deleted", token);
}

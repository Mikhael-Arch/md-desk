"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { logAuthEvent, requireRole, revokeSessions } from "@/lib/auth";
import { checkCurrentEaPasscode, passcodeTakenBy } from "@/lib/access";
import { db, must } from "@/lib/db";
import { generateRecoveryCode, hashPasscode, hashRecoveryCode, normalizePasscode } from "@/lib/passcode";
import { leadPasscodeProblem } from "@/lib/passcode-rules";
import { getBrand } from "@/lib/brand-server";
import { saveRecoveryHash } from "@/lib/setup";
import { APP_NAME } from "@/lib/brand";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { activeCoEas, getSetting, MAX_CO_EAS, setSetting } from "@/lib/team";
import { logError } from "@/lib/errors";

// Manage access is for the lead EA only: every action starts with requireRole("ea").

/** `code`: a recovery code to show once (createRecoveryCode only). */
export type FormResult = { ok: boolean; message: string; stamp?: number; code?: string };

const MIN_LENGTH = 6;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};

function tooWeak(code: string): string | null {
  const n = normalizePasscode(code);
  if (n.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (n.length > 100) return "That's too long. Use at most 100 characters.";
  if (/^(\d)\1+$/.test(n) || "0123456789".includes(n) || "9876543210".includes(n)) {
    return "That one is too easy to guess. Try “Generate one for me”.";
  }
  return null;
}

async function signOutAll(filter: { role: "boss" } | { member: string }): Promise<number> {
  let q = db().from("sessions").select("id").is("revoked_at", null);
  q = "role" in filter ? q.eq("role", filter.role) : q.eq("member_id", filter.member);
  const { data } = await q;
  const ids = (data ?? []).map((s) => s.id as string);
  await revokeSessions(ids);
  return ids.length;
}

export async function setBossPasscode(_prev: FormResult | null, fd: FormData): Promise<FormResult> {
  const me = await requireRole("ea");
  const code = text(fd, "passcode");
  const weak = tooWeak(code);
  if (weak) return { ok: false, message: weak };
  const taken = await passcodeTakenBy(code, { role: "boss" });
  if (taken) return { ok: false, message: `That's the same as ${taken}. Choose a different one.` };

  const { error } = await db()
    .from("app_passcodes")
    .upsert({ role: "boss", hash: await hashPasscode(code), updated_at: new Date().toISOString() });
  if (error) return saveFailed(error.message);

  const signedOut = fd.get("signout_devices") ? await signOutAll({ role: "boss" }) : 0;
  await logAuthEvent(
    "passcode_changed",
    "boss",
    me.device_label,
    signedOut ? `MD passcode changed; ${signedOut} MD device(s) signed out` : "MD passcode changed"
  );
  revalidatePath("/ea/access");
  return {
    ok: true,
    message: signedOut
      ? `Saved. ${signedOut} of their device${signedOut === 1 ? " was" : "s were"} signed out.`
      : "Saved. Their phones that are already signed in stay signed in.",
    stamp: Date.now(),
  };
}

export async function setCoEaPasscode(_prev: FormResult | null, fd: FormData): Promise<FormResult> {
  const me = await requireRole("ea");
  const memberId = text(fd, "member_id");
  if (!UUID.test(memberId)) return { ok: false, message: "Please reload the page." };
  const member = (await db().from("team_members").select("id, name, active").eq("id", memberId).maybeSingle()).data;
  if (!member?.active) return { ok: false, message: "That EA no longer has access. Add them again first." };
  const code = text(fd, "passcode");
  const weak = tooWeak(code);
  if (weak) return { ok: false, message: weak };
  const taken = await passcodeTakenBy(code, { role: "co_ea", memberId });
  if (taken) return { ok: false, message: `That's the same as ${taken}. Choose a different one.` };

  must(
    await db().from("team_members").update({ passcode_hash: await hashPasscode(code), updated_at: new Date().toISOString() }).eq("id", memberId),
    "save the passcode"
  );
  const signedOut = fd.get("signout_devices") ? await signOutAll({ member: memberId }) : 0;
  await logAuthEvent("passcode_changed", "co_ea", me.device_label, `${member.name}'s passcode changed${signedOut ? `; ${signedOut} device(s) signed out` : ""}`);
  revalidatePath("/ea/access");
  return {
    ok: true,
    message: signedOut
      ? `Saved. ${signedOut} of ${member.name}'s device${signedOut === 1 ? " was" : "s were"} signed out.`
      : `Saved. ${member.name}'s phones that are already signed in stay signed in.`,
    stamp: Date.now(),
  };
}

export async function changeEaPasscode(_prev: FormResult | null, fd: FormData): Promise<FormResult> {
  const me = await requireRole("ea");
  const current = text(fd, "current");
  const next = text(fd, "next");
  const confirm = text(fd, "confirm");
  if (!(await checkCurrentEaPasscode(current))) {
    await logAuthEvent("failed", "ea", me.device_label, "wrong current passcode in Manage access");
    return { ok: false, message: "Your current passcode isn't right." };
  }
  if (normalizePasscode(next) !== normalizePasscode(confirm)) return { ok: false, message: "The two new passcodes don't match." };
  const weak = leadPasscodeProblem(next, confirm, [(await getBrand()).orgName, await getSetting("lead_name"), APP_NAME]);
  if (weak) return { ok: false, message: weak };
  const taken = await passcodeTakenBy(next, { role: "ea" });
  if (taken) return { ok: false, message: `That's ${taken}. Choose a different one.` };

  const { error } = await db()
    .from("app_passcodes")
    .upsert({ role: "ea", hash: await hashPasscode(next), updated_at: new Date().toISOString() });
  if (error) return saveFailed(error.message);
  await logAuthEvent("passcode_changed", "ea", me.device_label, "EA passcode changed");
  revalidatePath("/ea/access");
  return { ok: true, message: "Your passcode is changed.", stamp: Date.now() };
}

/** Make (or replace) the lead EA's recovery code. Needs the current passcode. The code is returned once, never stored. */
export async function createRecoveryCode(_prev: FormResult | null, fd: FormData): Promise<FormResult> {
  const me = await requireRole("ea");
  if (!(await checkCurrentEaPasscode(text(fd, "current")))) {
    await logAuthEvent("failed", "ea", me.device_label, "wrong current passcode in Manage access");
    return { ok: false, message: "Your current passcode isn't right." };
  }
  const code = generateRecoveryCode();
  try {
    await saveRecoveryHash(await hashRecoveryCode(code));
  } catch (e) {
    return saveFailed(e instanceof Error ? e.message : String(e));
  }
  await logAuthEvent("recovery_created", "ea", me.device_label, "recovery code made in Manage access");
  revalidatePath("/ea/access");
  return { ok: true, message: "Here is your recovery code.", stamp: Date.now(), code };
}

export async function revokeDevice(fd: FormData): Promise<ActionResult> {
  const me = await requireRole("ea");
  const id = text(fd, "id");
  if (!UUID.test(id)) return ok();
  const { data } = await db().from("sessions").select("id, role, device_label").eq("id", id).maybeSingle();
  if (!data) return ok();
  await revokeSessions([data.id]);
  await logAuthEvent("revoked", data.role, data.device_label, "signed out from Manage access");
  if (data.id === me.id) redirect("/login");
  revalidatePath("/ea/access");
  return ok("Signed out");
}

export async function revokeAllBossDevices(): Promise<ActionResult> {
  const me = await requireRole("ea");
  const n = await signOutAll({ role: "boss" });
  await logAuthEvent("revoked", "boss", me.device_label, `all MD devices signed out (${n})`);
  revalidatePath("/ea/access");
  return ok(`${n} signed out`);
}

export async function revokeAllMemberDevices(fd: FormData): Promise<ActionResult> {
  const me = await requireRole("ea");
  const memberId = text(fd, "member_id");
  if (!UUID.test(memberId)) return ok();
  const n = await signOutAll({ member: memberId });
  await logAuthEvent("revoked", "co_ea", me.device_label, `all of the other EA's devices signed out (${n})`);
  revalidatePath("/ea/access");
  return ok(`${n} signed out`);
}

// ─── The other EA ───────────────────────────────────────────

export async function addCoEa(fd: FormData): Promise<ActionResult> {
  const me = await requireRole("ea");
  const name = text(fd, "name").trim().replace(/\s+/g, " ").slice(0, 60);
  if (name.length < 2) return fail("Please type their name.");
  if ((await activeCoEas()).length >= MAX_CO_EAS) return fail("There's already another EA. Remove their access first to add someone else.");
  must(await db().from("team_members").insert({ name, role: "co_ea" }), "add the EA");
  await logAuthEvent("member_added", "co_ea", me.device_label, `${name} added as EA`);
  revalidatePath("/ea", "layout");
  return ok(`${name} added. Now set their passcode.`);
}

export async function renameCoEa(fd: FormData): Promise<ActionResult> {
  await requireRole("ea");
  const memberId = text(fd, "member_id");
  const name = text(fd, "name").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!UUID.test(memberId)) return fail("Please reload the page.");
  if (name.length < 2) return fail("Please type their name.");
  must(await db().from("team_members").update({ name, updated_at: new Date().toISOString() }).eq("id", memberId), "save the name");
  revalidatePath("/ea", "layout");
  return ok("Name saved");
}

/** Take away the other EA's access: signs out all their phones; their past work stays, labelled with their name. */
export async function removeCoEa(fd: FormData): Promise<ActionResult> {
  const me = await requireRole("ea");
  const memberId = text(fd, "member_id");
  if (!UUID.test(memberId)) return ok();
  const member = (await db().from("team_members").select("name").eq("id", memberId).maybeSingle()).data;
  must(
    await db().from("team_members").update({ active: false, passcode_hash: null, updated_at: new Date().toISOString() }).eq("id", memberId),
    "remove access"
  );
  const n = await signOutAll({ member: memberId });
  await db().from("calendar_feeds").update({ revoked_at: new Date().toISOString() }).eq("member_id", memberId).is("revoked_at", null);
  await logAuthEvent("member_removed", "co_ea", me.device_label, `${member?.name ?? "EA"}'s access removed (${n} device(s) signed out)`);
  revalidatePath("/ea", "layout");
  return ok("Access removed");
}

export async function saveLeadName(fd: FormData): Promise<ActionResult> {
  await requireRole("ea");
  const name = text(fd, "name").trim().replace(/\s+/g, " ").slice(0, 60);
  await setSetting("lead_name", name || null);
  revalidatePath("/ea", "layout");
  return ok("Saved");
}

/** A database problem: logged for System status, and a plain message (never the database's own words) for the screen. */
async function saveFailed(detail: string) {
  await logError("access", "/ea/access", new Error(detail));
  return { ok: false as const, message: "Couldn't save. Please try again." };
}

/** Hide the welcome checklist shown on Today after setup. */
export async function dismissWelcome(): Promise<ActionResult> {
  await requireRole("ea");
  await setSetting("welcome", null);
  revalidatePath("/ea");
  return ok("Hidden");
}

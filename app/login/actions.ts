"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { clientIp, createSession, logAuthEvent, setSessionCookie } from "@/lib/auth";
import { failuresInARow, lockoutMinutesLeft, MAX_FAILURES, LOCK_MINUTES, passcodeTakenBy, roleForPasscode } from "@/lib/access";
import { isSetUp, markExistingSite, recoveryInfo } from "@/lib/setup";
import { generateRecoveryCode, hashPasscode, hashRecoveryCode, newToken, sha256, verifyRecoveryCode } from "@/lib/passcode";
import { leadPasscodeProblem } from "@/lib/passcode-rules";
import { getBrand } from "@/lib/brand-server";
import { getSetting } from "@/lib/team";
import { deviceLabel } from "@/lib/device";
import { notify } from "@/lib/push";
import { db } from "@/lib/db";
import { APP_NAME } from "@/lib/brand";
import { LIMITS, withinLimit } from "@/lib/rate-limit";

// Sign-in (and "Forgot passcode?") can't call requireRole first: they are how a role is obtained.
// Both refuse while the site has no owner yet (see lib/setup.ts).
export async function login(formData: FormData) {
  if (!(await isSetUp())) redirect("/setup");
  const raw = formData.get("passcode");
  const code = typeof raw === "string" ? raw.slice(0, 200) : "";
  const standalone = formData.get("standalone") === "1";
  const ua = (await headers()).get("user-agent");
  const device = deviceLabel(ua, standalone);
  const ip = await clientIp();

  const minutes = await lockoutMinutesLeft(ip);
  if (minutes > 0) redirect(`/login?locked=${minutes}`);
  if (!(await withinLimit(LIMITS.signin, ip))) redirect(`/login?locked=${LIMITS.signin.windowSeconds / 60}`);

  const match = await roleForPasscode(code);
  if (match) {
    await createSession(match.role, device, ua, match.viaMaster, match.memberId);
    await markExistingSite(); // an older site whose owner signs in (e.g. with EA_PASSCODE) is set up for good
    let detail = match.viaMaster ? "emergency master passcode" : undefined;
    if (match.role === "co_ea") {
      const { data } = await db().from("team_members").select("name").eq("id", match.memberId).maybeSingle();
      detail = data?.name ?? undefined;
    }
    await logAuthEvent("signin", match.role, device, detail);
    redirect(match.role === "boss" ? "/boss" : "/ea");
  }

  await logAuthEvent("failed", null, device);
  const inARow = await failuresInARow(ip);
  if (inARow >= MAX_FAILURES) {
    await logAuthEvent("locked", null, device, `${inARow} wrong passcodes in a row; paused ${LOCK_MINUTES} minutes`);
    await notify("ea", {
      title: `${APP_NAME}: sign-in paused`,
      body: `${inARow} wrong passcodes in a row on ${device}. Sign-in is paused for ${LOCK_MINUTES} minutes on that device.`,
      url: "/ea/access",
      tag: "lockout",
    });
    redirect(`/login?locked=${LOCK_MINUTES}`);
  }
  redirect(`/login?error=${MAX_FAILURES - inARow}`);
}

export type RecoverResult = { ok: true; code: string } | { ok: false; message: string };

const RECOVER_FAILED = "That didn't work. Check your recovery code and try again.";

/**
 * "Forgot passcode?" for the lead EA: the recovery code sets a new passcode. On success every other lead EA device is
 * signed out, all of them are told, this device is signed in, and a NEW recovery code is returned (shown once).
 * Rate-limited (5 tries per 15 minutes per address, 30 for the whole site), and a wrong code says nothing more.
 */
export async function recoverWithCode(_prev: RecoverResult | null, formData: FormData): Promise<RecoverResult> {
  if (!(await isSetUp())) redirect("/setup");
  const field = (k: string) => {
    const v = formData.get(k);
    return typeof v === "string" ? v.slice(0, 200) : "";
  };
  const ua = (await headers()).get("user-agent");
  const device = deviceLabel(ua, formData.get("standalone") === "1");
  const ip = await clientIp();

  const [mine, all] = await Promise.all([
    withinLimit(LIMITS.recovery, ip, { failClosed: true }),
    withinLimit(LIMITS.recoveryAll, "all", { failClosed: true }),
  ]);
  if (!mine || !all) return { ok: false, message: "Too many tries. Please wait 15 minutes and try again." };

  const next = field("next");
  const problem = leadPasscodeProblem(next, field("confirm"), [(await getBrand()).orgName, await getSetting("lead_name"), APP_NAME]);
  if (problem) return { ok: false, message: problem };

  const info = await recoveryInfo();
  // Always one scrypt check, whether or not a code exists, so the time taken gives nothing away.
  if (!(await verifyRecoveryCode(field("code"), info.hash)) || !info.hash) {
    await logAuthEvent("recovery_failed", null, device);
    return { ok: false, message: RECOVER_FAILED };
  }
  if (await passcodeTakenBy(next, { role: "ea" })) {
    return { ok: false, message: "That passcode is already used by someone else. Choose a different one." };
  }

  const fresh = generateRecoveryCode();
  const token = newToken();
  const { data, error } = await db().rpc("md_recover_lead", {
    p_old_recovery_hash: info.hash,
    p_passcode_hash: await hashPasscode(next),
    p_new_recovery_hash: await hashRecoveryCode(fresh),
    p_token_hash: sha256(token),
    p_device: device,
    p_user_agent: ua?.slice(0, 400) ?? null,
    p_ip: ip,
  });
  if (error) throw new Error(`Could not reset the passcode: ${error.message}`);
  const done = data as { session_id: string; signed_out: string[] | null } | null;
  if (!done) return { ok: false, message: RECOVER_FAILED }; // the code was used a moment ago (or replaced)

  // Tell every lead EA phone (including the ones just signed out), then stop notifications to the signed-out ones.
  await notify("ea", {
    title: `${APP_NAME}: your passcode was reset`,
    body: `The lead EA passcode was reset with the recovery code on ${device}. Every other lead EA device was signed out. If this wasn't you, contact whoever runs the hosting straight away.`,
    url: "/ea/access",
    tag: "recovery",
  });
  const signedOut = (done.signed_out ?? []).filter(Boolean);
  if (signedOut.length) await db().from("push_subscriptions").delete().in("session_id", signedOut);
  await setSessionCookie(token);
  return { ok: true, code: fresh };
}

"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { clientIp, setSessionCookie } from "@/lib/auth";
import { deviceLabel } from "@/lib/device";
import { generateRecoveryCode, hashPasscode, hashRecoveryCode, newToken, normalizeRecoveryCode, sha256 } from "@/lib/passcode";
import { leadPasscodeProblem } from "@/lib/passcode-rules";
import { claimSite, setupKeyMatches, setupState } from "@/lib/setup";
import { LIMITS, withinLimit } from "@/lib/rate-limit";
import { forgetBrand } from "@/lib/brand-server";
import { APP_NAME } from "@/lib/brand";
import { db } from "@/lib/db";

// The setup screen's actions. Like sign-in, they can't call requireRole first (nobody has a role yet): instead each
// one starts by checking that the site has no owner (otherwise it goes to /setup, which is then a plain 404),
// then the rate limit, then the setup key (SETUP_TOKEN), compared in constant time.

export type SetupResult =
  | { ok: true; recoveryCode: string }
  /** step: which step to go back to (1 = the key, 2 = organisation, 3 = your account, 4 = recovery code). */
  | { ok: false; message: string; step: 1 | 2 | 3 | 4 };

const NO_TOKEN = "This site isn't set up yet. Add a SETUP_TOKEN in your hosting settings (see docs/SETUP.md), then redeploy.";
const WRONG_KEY = "That setup key isn't right.";
const TOO_MANY = "Too many tries. Please wait 15 minutes and try again.";

const text = (fd: FormData, k: string, max = 200) => {
  const v = fd.get(k);
  return typeof v === "string" ? v.slice(0, max) : "";
};
const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);

/** Count one attempt: per device's network address, and for the whole site (a backstop against many addresses). */
async function allowed(ip: string): Promise<boolean> {
  const [mine, all] = await Promise.all([
    withinLimit(LIMITS.setup, ip, { failClosed: true }),
    withinLimit(LIMITS.setupAll, "all", { failClosed: true }),
  ]);
  return mine && all;
}

async function logAttempt(kind: "setup_failed", ip: string, device: string) {
  // Time and device only: never the key or anything typed.
  await db().from("auth_events").insert({ kind, role: null, device_label: device, ip, detail: "wrong setup key" });
}

async function gate(): Promise<{ ok: true; ip: string; device: string; ua: string | null } | { ok: false; result: SetupResult }> {
  const state = await setupState();
  if (state === "closed") redirect("/setup"); // already has an owner: /setup is a 404 now
  if (state === "no_token") return { ok: false, result: { ok: false, message: NO_TOKEN, step: 1 } };
  const ua = (await headers()).get("user-agent");
  const ip = await clientIp();
  return { ok: true, ip, device: deviceLabel(ua, false), ua };
}

/** Step 1: is this the right setup key? If so, a fresh recovery code is made for step 4 (saved only at the end). */
export async function checkSetupKey(_prev: SetupResult | null, fd: FormData): Promise<SetupResult> {
  const g = await gate();
  if (!g.ok) return g.result;
  if (!(await allowed(g.ip))) return { ok: false, message: TOO_MANY, step: 1 };
  if (!setupKeyMatches(text(fd, "key"))) {
    await logAttempt("setup_failed", g.ip, g.device);
    return { ok: false, message: WRONG_KEY, step: 1 };
  }
  return { ok: true, recoveryCode: generateRecoveryCode() };
}

/** The last step: check everything again, then claim the site in one transaction and sign this device in. */
export async function finishSetup(_prev: SetupResult | null, fd: FormData): Promise<SetupResult> {
  const g = await gate();
  if (!g.ok) return g.result;
  if (!(await allowed(g.ip))) return { ok: false, message: TOO_MANY, step: 1 };
  if (!setupKeyMatches(text(fd, "key"))) {
    await logAttempt("setup_failed", g.ip, g.device);
    return { ok: false, message: WRONG_KEY, step: 1 };
  }

  const orgName = oneLine(text(fd, "org_name"), 60);
  const choice = text(fd, "md_address");
  const mdName = oneLine(text(fd, "md_name"), 40);
  if (choice === "name" && mdName.length < 2) return { ok: false, message: "Please type how to address the MD, e.g. “Dr Bello”.", step: 2 };
  const mdAddress = choice === "Ma" ? "Ma" : choice === "name" ? mdName : "Sir";

  const leadName = oneLine(text(fd, "lead_name"), 60);
  if (leadName.length < 2) return { ok: false, message: "Please type your name.", step: 3 };
  const passcode = text(fd, "passcode");
  const problem = leadPasscodeProblem(passcode, text(fd, "confirm"), [orgName, leadName, choice === "name" ? mdName : null, APP_NAME]);
  if (problem) return { ok: false, message: problem, step: 3 };

  const recovery = normalizeRecoveryCode(text(fd, "recovery_code"));
  if (!recovery) return { ok: false, message: "Please start again.", step: 1 };
  if (fd.get("saved") !== "on") return { ok: false, message: "Please tick “I've saved it somewhere safe” first.", step: 4 };

  const token = newToken();
  const sessionId = await claimSite({
    passcodeHash: await hashPasscode(passcode),
    recoveryHash: await hashRecoveryCode(recovery),
    leadName,
    orgName,
    mdAddress,
    tokenHash: sha256(token),
    device: g.device,
    userAgent: g.ua,
    ip: g.ip,
  });
  if (!sessionId) redirect("/setup"); // someone else finished first: /setup is a 404 now
  forgetBrand();
  await setSessionCookie(token);
  redirect("/ea");
}

import "server-only";
import { cache } from "react";
import { db } from "./db";
import { envIsSet, envPasscode, setupToken } from "./env";
import { randomBytes } from "crypto";
import { sameSecret } from "./cron-auth";

// First-run setup. A new copy of the app has no owner: until someone with the SETUP_TOKEN (from the server's
// settings) creates the lead EA's account on /setup, every page sends people to /setup and every API route and
// server action refuses. Once set up, /setup is a plain 404 for good, whatever key is given.
//
// "Set up" means: the one-row table site_setup has its row (written by /setup, or by the 0007 upgrade for a
// database that was already in use). For older sites there are fallbacks, so their owner never sees /setup:
// - the upgrade hasn't been run yet (no site_setup table): this is an existing site;
// - the lead EA already has a stored passcode, or a co-EA exists (the row is then written straight away);
// - the older EA_PASSCODE is set in the server's settings: the site's owner put it there, so nobody else can
//   claim the site. (Its row is written the first time someone signs in.)

type SetupRow = { completed_at: string; how: string; recovery_hash: string | null; recovery_created_at: string | null };

/** Once a site is set up it stays set up, so this server process stops asking the database. */
let knownSetUp = false;

/** Tests only: forget what this process knows (the test database is emptied between tests). */
export function forgetSetupState() {
  knownSetUp = false;
}

function missingTable(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|Could not find the table/i.test(error.message ?? ""));
}

async function setupRow(): Promise<{ row: SetupRow | null; tableMissing: boolean }> {
  const { data, error } = await db().from("site_setup").select("completed_at, how, recovery_hash, recovery_created_at").maybeSingle();
  if (missingTable(error)) return { row: null, tableMissing: true };
  if (error) throw new Error(`Could not check whether the site is set up: ${error.message}`);
  return { row: (data as SetupRow | null) ?? null, tableMissing: false };
}

/** Write the "set up" row for a site that was already in use. Never throws: the fallbacks still hold. */
export async function markExistingSite() {
  try {
    await db().from("site_setup").upsert({ id: true, how: "existing" }, { onConflict: "id", ignoreDuplicates: true });
  } catch {
    // Tried again next time.
  }
}

/** Has this site got its owner? One database trip at most per request (none once known). */
export const isSetUp = cache(async (): Promise<boolean> => {
  if (knownSetUp) return true;
  // The older settings-file passcode: only the site's owner can have put it there. (Its row is written at sign-in.)
  if (envPasscode("EA_PASSCODE")) return (knownSetUp = true);
  const { row, tableMissing } = await setupRow();
  if (row || tableMissing) return (knownSetUp = true);
  // An older site whose upgrade didn't mark it (e.g. it was empty then): the lead EA's passcode or a co-EA exists.
  const [ea, members] = await Promise.all([
    db().from("app_passcodes").select("role", { count: "exact", head: true }).eq("role", "ea"),
    db().from("team_members").select("id", { count: "exact", head: true }),
  ]);
  if ((ea.count ?? 0) > 0 || (members.count ?? 0) > 0) {
    await markExistingSite();
    return (knownSetUp = true);
  }
  return false;
});

/** What the setup screen may do: "closed" = already set up (404); "no_token" = SETUP_TOKEN missing or too short. */
export async function setupState(): Promise<"closed" | "no_token" | "open"> {
  if (await isSetUp()) return "closed";
  return setupToken() ? "open" : "no_token";
}

/** Constant-time check of the setup key. False whenever SETUP_TOKEN isn't set properly. */
export function setupKeyMatches(given: string): boolean {
  const expected = setupToken();
  // Compare against a random value when there is no token, so the time taken says nothing (and nothing matches).
  const ok = sameSecret(given.trim(), expected ?? randomBytes(32).toString("hex"));
  return ok && !!expected;
}

export async function recoveryInfo(): Promise<{ hash: string | null; createdAt: string | null; tableMissing: boolean }> {
  const { row, tableMissing } = await setupRow();
  return { hash: row?.recovery_hash ?? null, createdAt: row?.recovery_created_at ?? null, tableMissing };
}

/** Save a new recovery code hash (Manage access). The row is created for an older site that has none yet. */
export async function saveRecoveryHash(hash: string) {
  const now = new Date().toISOString();
  const up = await db().from("site_setup").update({ recovery_hash: hash, recovery_created_at: now }).eq("id", true).select("id");
  if (up.error) throw new Error(`Could not save the recovery code: ${up.error.message}`);
  if ((up.data ?? []).length > 0) return;
  const ins = await db().from("site_setup").insert({ id: true, how: "existing", recovery_hash: hash, recovery_created_at: now });
  if (ins.error) throw new Error(`Could not save the recovery code: ${ins.error.message}`);
}

export type ClaimInput = {
  passcodeHash: string;
  recoveryHash: string;
  leadName: string;
  orgName: string;
  mdAddress: string;
  tokenHash: string;
  device: string;
  userAgent: string | null;
  ip: string;
};

/** Claim the site in one transaction (md_claim_site). Returns the new session id, or null if it already has an owner. */
export async function claimSite(c: ClaimInput): Promise<string | null> {
  const { data, error } = await db().rpc("md_claim_site", {
    p_passcode_hash: c.passcodeHash,
    p_recovery_hash: c.recoveryHash,
    p_lead_name: c.leadName,
    p_org_name: c.orgName,
    p_md_address: c.mdAddress,
    p_token_hash: c.tokenHash,
    p_device: c.device,
    p_user_agent: c.userAgent?.slice(0, 400) ?? null,
    p_ip: c.ip,
  });
  if (error) {
    // Two claims at the very same moment: the loser can hit the one-row key. Either way, it's taken.
    if (error.code === "23505") return null;
    throw new Error(`Could not finish setting up: ${error.message}`);
  }
  if (data) knownSetUp = true;
  return (data as string | null) ?? null;
}

/**
 * For API routes: while the site has no owner, refuse with no data. Returns the refusal, or null to go on.
 * Every route in app/api calls this first (checked by tests/unit/setup.test.ts).
 */
export async function notSetUpResponse(): Promise<Response | null> {
  if (await isSetUp()) return null;
  return Response.json({ error: "not_set_up" }, { status: 503, headers: { "Cache-Control": "no-store" } });
}

export type Welcome = { mdPasscode: boolean; coEa: boolean; tokenRemoved: boolean };

/** The lead EA's welcome checklist after setup, until they hide it (app_settings "welcome" = "show"). */
export async function welcomeChecklist(): Promise<Welcome | null> {
  const w = await db().from("app_settings").select("value").eq("key", "welcome").maybeSingle();
  if (w.error || w.data?.value !== "show") return null;
  const [boss, members] = await Promise.all([
    db().from("app_passcodes").select("role", { count: "exact", head: true }).eq("role", "boss"),
    db().from("team_members").select("id", { count: "exact", head: true }).eq("active", true),
  ]);
  return { mdPasscode: (boss.count ?? 0) > 0, coEa: (members.count ?? 0) > 0, tokenRemoved: !envIsSet("SETUP_TOKEN") };
}

import "server-only";
import { db } from "./db";
import type { Role } from "./auth";
import { hashPasscode, matchesEnvPasscode, needsRehash, verifyPasscode } from "./passcode";

export const MAX_FAILURES = 5; // wrong passcodes in a row before pausing
export const LOCK_MINUTES = 15;
const GLOBAL_MAX_FAILURES = 30; // from all devices together, as a backstop against guessing from many places

async function storedHash(role: "ea" | "boss"): Promise<string | null> {
  const { data, error } = await db().from("app_passcodes").select("hash").eq("role", role).maybeSingle();
  if (error) throw new Error(`Database error while checking the passcode: ${error.message}`);
  return data?.hash ?? null;
}

async function memberHashes(): Promise<{ id: string; hash: string }[]> {
  const { data, error } = await db().from("team_members").select("id, passcode_hash").eq("active", true).not("passcode_hash", "is", null);
  if (error) throw new Error(`Database error while checking the passcode: ${error.message}`);
  return (data ?? []).map((m) => ({ id: m.id as string, hash: m.passcode_hash as string }));
}

export type Match = { role: Role; viaMaster: boolean; memberId: string | null };

/**
 * Who does this passcode belong to?
 * - Lead EA: their own passcode, or the emergency passcode from the server settings (EA_EMERGENCY_PASSCODE, or the
 *   older name EA_PASSCODE) at any time.
 * - MD: the passcode set in Manage access. Until one is set, the starting BOSS_PASSCODE works.
 * - Co-EA: their own passcode, set by the lead EA in Manage access (only while their account is active).
 * A stored passcode in the older format is saved again in the current one after a correct sign-in.
 */
export async function roleForPasscode(code: string): Promise<Match | null> {
  if (!code || !code.trim()) return null;
  const [eaHash, bossHash, members] = await Promise.all([storedHash("ea"), storedHash("boss"), memberHashes()]);
  if (matchesEnvPasscode(code, "EA_EMERGENCY")) return { role: "ea", viaMaster: true, memberId: null };
  if (await verifyPasscode(code, eaHash)) {
    await upgrade(code, eaHash!, "ea");
    return { role: "ea", viaMaster: false, memberId: null };
  }
  if (bossHash) {
    if (await verifyPasscode(code, bossHash)) {
      await upgrade(code, bossHash, "boss");
      return { role: "boss", viaMaster: false, memberId: null };
    }
  } else if (matchesEnvPasscode(code, "BOSS_PASSCODE")) {
    return { role: "boss", viaMaster: false, memberId: null };
  }
  for (const m of members) {
    if (await verifyPasscode(code, m.hash)) {
      await upgrade(code, m.hash, m.id);
      return { role: "co_ea", viaMaster: false, memberId: m.id };
    }
  }
  return null;
}

/** Save an older-format passcode again in the current format. Never blocks a sign-in if it fails. */
async function upgrade(code: string, stored: string, who: "ea" | "boss" | string) {
  if (!needsRehash(stored)) return;
  try {
    const hash = await hashPasscode(code);
    const now = new Date().toISOString();
    if (who === "ea" || who === "boss") await db().from("app_passcodes").update({ hash, updated_at: now }).eq("role", who).eq("hash", stored);
    else await db().from("team_members").update({ passcode_hash: hash }).eq("id", who).eq("passcode_hash", stored);
  } catch {
    // Tried again at the next sign-in.
  }
}

/**
 * Is this passcode already used by someone other than `self`? Two people may never share one,
 * otherwise signing in would be ambiguous. Returns who uses it, or null.
 */
export async function passcodeTakenBy(code: string, self: { role: Role; memberId?: string | null }): Promise<string | null> {
  if (self.role !== "ea" && (matchesEnvPasscode(code, "EA_EMERGENCY") || (await verifyPasscode(code, await storedHash("ea"))))) {
    return "an EA passcode";
  }
  if (self.role !== "boss") {
    const bossHash = await storedHash("boss");
    if (bossHash ? await verifyPasscode(code, bossHash) : matchesEnvPasscode(code, "BOSS_PASSCODE")) return "the MD's passcode";
  }
  for (const m of await memberHashes()) {
    if (self.role === "co_ea" && self.memberId === m.id) continue;
    if (await verifyPasscode(code, m.hash)) return "the other EA's passcode";
  }
  return null;
}

export async function hasStoredPasscode(role: "ea" | "boss"): Promise<boolean> {
  return (await storedHash(role)) !== null;
}

export async function checkCurrentEaPasscode(code: string): Promise<boolean> {
  return matchesEnvPasscode(code, "EA_EMERGENCY") || verifyPasscode(code, await storedHash("ea"));
}

/**
 * Minutes left on a lockout for this IP address, or 0 if sign-in is allowed.
 * Locked when the last 5 attempts from this address were all wrong and the latest was under 15 minutes ago.
 */
export async function lockoutMinutesLeft(ip: string): Promise<number> {
  const since = new Date(Date.now() - LOCK_MINUTES * 60 * 1000).toISOString();

  const { data } = await db()
    .from("auth_events")
    .select("kind, created_at")
    .eq("ip", ip)
    .in("kind", ["signin", "failed"])
    .order("created_at", { ascending: false })
    .limit(MAX_FAILURES);
  const recent = data ?? [];
  if (
    recent.length === MAX_FAILURES &&
    recent.every((e) => e.kind === "failed") &&
    new Date(recent[0].created_at).getTime() > Date.parse(since)
  ) {
    return minutesUntil(recent[0].created_at);
  }

  const { count } = await db()
    .from("auth_events")
    .select("id", { count: "exact", head: true })
    .eq("kind", "failed")
    .gt("created_at", since);
  if ((count ?? 0) >= GLOBAL_MAX_FAILURES) {
    // Someone is guessing from many places. Addresses that signed in correctly in the last 90 days
    // (the office Wi-Fi, the MD's home) are still let through, so a stranger can't lock everyone out.
    const known = await db()
      .from("auth_events")
      .select("id", { count: "exact", head: true })
      .eq("ip", ip)
      .eq("kind", "signin")
      .gt("created_at", new Date(Date.now() - 90 * 24 * 3600_000).toISOString());
    if ((known.count ?? 0) === 0) return LOCK_MINUTES;
  }
  return 0;
}

/** How many wrong passcodes in a row from this IP (after the latest one has been logged). */
export async function failuresInARow(ip: string): Promise<number> {
  const { data } = await db()
    .from("auth_events")
    .select("kind")
    .eq("ip", ip)
    .in("kind", ["signin", "failed"])
    .order("created_at", { ascending: false })
    .limit(MAX_FAILURES);
  let n = 0;
  for (const e of data ?? []) {
    if (e.kind !== "failed") break;
    n++;
  }
  return n;
}

function minutesUntil(lastFailure: string): number {
  const unlockAt = new Date(lastFailure).getTime() + LOCK_MINUTES * 60 * 1000;
  return Math.max(1, Math.ceil((unlockAt - Date.now()) / 60000));
}

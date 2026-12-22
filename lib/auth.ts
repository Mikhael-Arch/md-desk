import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "./db";
import { newToken, sha256 } from "./passcode";
import { isSetUp } from "./setup";

/** "ea" is the lead EA, "co_ea" the second EA (a team member with a name), "boss" the MD. */
export type Role = "ea" | "co_ea" | "boss";
export const EA_ROLES: Role[] = ["ea", "co_ea"];

export type Session = {
  id: string;
  role: Role;
  member_id: string | null;
  member_name: string | null;
  device_label: string | null;
  via_master: boolean;
  created_at: string;
  last_seen_at: string;
};

const COOKIE = "md_session";
const ONE_YEAR = 60 * 60 * 24 * 365;
const TOUCH_EVERY_MS = 5 * 60 * 1000; // update "last used" at most every 5 minutes

/** Sign this device in: create a session row and give the browser a random token in an httpOnly cookie. */
export async function createSession(
  role: Role,
  deviceLabel: string,
  userAgent: string | null,
  viaMaster = false,
  memberId: string | null = null
) {
  const token = newToken();
  const { error } = await db().from("sessions").insert({
    token_hash: sha256(token),
    role,
    member_id: role === "co_ea" ? memberId : null,
    device_label: deviceLabel,
    user_agent: userAgent?.slice(0, 400) ?? null,
    via_master: viaMaster,
  });
  if (error) throw new Error(`Could not create a session: ${error.message}`);
  await setSessionCookie(token);
}

/** Give this browser its sign-in cookie (the session row, holding only the token's SHA-256, already exists). */
export async function setSessionCookie(token: string) {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ONE_YEAR, // the phone stays signed in for a year
  });
}

/** The current device's session, or null. Cached for the length of one request. One database trip (md_session). */
export const getSession = cache(async (): Promise<Session | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token || token.length < 20) return null;
  const hash = sha256(token);
  const { data, error } = await db().rpc("md_session", { p_hash: hash, p_touch_seconds: TOUCH_EVERY_MS / 1000 });
  if (!error) return (data as Session | null) ?? null;
  if (error.code !== "PGRST202" && error.code !== "42883") throw new Error(`Could not check the sign-in: ${error.message}`);
  return getSessionOld(hash); // the database is missing the newer md_session function
});

async function getSessionOld(hash: string): Promise<Session | null> {
  const { data, error } = await db()
    .from("sessions")
    .select("id, role, member_id, device_label, via_master, created_at, last_seen_at, revoked_at")
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) throw new Error(`Could not check the sign-in: ${error.message}`);
  if (!data || data.revoked_at) return null;
  let member_name: string | null = null;
  if (data.role === "co_ea") {
    // A co-EA's sign-in only counts while their account is active.
    if (!data.member_id) return null;
    const m = await db().from("team_members").select("name, active").eq("id", data.member_id).maybeSingle();
    if (m.error) throw new Error(`Could not check the sign-in: ${m.error.message}`);
    if (!m.data?.active) return null;
    member_name = m.data.name;
  }
  if (Date.now() - new Date(data.last_seen_at).getTime() > TOUCH_EVERY_MS) {
    await db().from("sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", data.id);
  }
  const { revoked_at: _r, ...rest } = data;
  return { ...rest, member_name } as Session;
}

export async function getRole(): Promise<Role | null> {
  return (await getSession())?.role ?? null;
}

/**
 * Every server action and page calls this first. Sends anyone without one of the allowed roles to the sign-in page
 * (or, while the site has no owner yet, to the setup screen).
 * requireRole("ea") is the lead EA only.
 */
export async function requireRole(...roles: Role[]): Promise<Session> {
  const session = await getSession();
  if (session && roles.includes(session.role)) return session;
  if (!session && !(await isSetUp())) redirect("/setup");
  redirect("/login");
}

/**
 * Why a device was signed out. "lead": by the lead EA (Manage access, a passcode change, removing the EA): that
 * phone wipes what it saved offline and drops its unsent changes. "signout": the person signed out themselves.
 */
export type RevokeReason = "lead" | "signout";

/** Revoke sessions and stop their notifications. */
export async function revokeSessions(ids: string[], reason: RevokeReason = "lead") {
  if (ids.length === 0) return;
  const at = new Date().toISOString();
  const r = await db().from("sessions").update({ revoked_at: at, revoked_reason: reason }).in("id", ids).is("revoked_at", null);
  // A database without the newer revoked_reason column: still sign them out.
  if (r.error) await db().from("sessions").update({ revoked_at: at }).in("id", ids).is("revoked_at", null);
  await db().from("push_subscriptions").delete().in("session_id", ids);
}

/**
 * Who this is, for the phone's offline store and outbox: "ea", "boss" or "co_ea:<member id>".
 * Saved data and queued changes belong to one person; another person signing in on the phone starts afresh.
 */
export function personOf(s: Pick<Session, "role" | "member_id">): string {
  return s.role === "co_ea" ? `co_ea:${s.member_id ?? ""}` : s.role;
}

export type SessionState =
  | { state: "ok"; session: Session }
  /** This phone's sign-in was ended: by the lead EA ("lead"), by the person ("signout"), or the EA was removed. */
  | { state: "revoked"; reason: RevokeReason | "unknown" }
  /** No sign-in on this phone (never signed in, or the cookie expired or was cleared). */
  | { state: "none" };

/** Like getSession, but also says WHY there is no sign-in (used when a phone reconnects). */
export async function sessionState(): Promise<SessionState> {
  const session = await getSession();
  if (session) return { state: "ok", session };
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token || token.length < 20) return { state: "none" };
  const { data } = await db().from("sessions").select("*").eq("token_hash", sha256(token)).maybeSingle();
  if (!data) return { state: "none" };
  const row = data as { revoked_at: string | null; revoked_reason?: string | null; role: Role };
  if (row.revoked_at) {
    const reason = row.revoked_reason === "signout" || row.revoked_reason === "lead" ? row.revoked_reason : "unknown";
    return { state: "revoked", reason };
  }
  // Not revoked, but no longer valid: the co-EA's access was removed.
  return { state: "revoked", reason: "lead" };
}

/** Sign out this device. */
export async function clearSession() {
  const session = await getSession();
  if (session) {
    await revokeSessions([session.id], "signout");
    await logAuthEvent("signout", session.role, session.device_label);
  }
  (await cookies()).delete(COOKIE);
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] || h.get("x-real-ip") || "unknown").trim();
}

export async function logAuthEvent(kind: string, role: Role | null, deviceLabel: string | null, detail?: string) {
  await db()
    .from("auth_events")
    .insert({ kind, role, device_label: deviceLabel, ip: await clientIp(), detail: detail ?? null });
}

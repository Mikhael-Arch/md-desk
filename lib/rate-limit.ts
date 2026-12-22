import "server-only";
import { createHash } from "crypto";
import { db } from "./db";

// Rate limits kept in the database (serverless functions share no memory). See md_rate_hit in supabase/schema.sql.
// Keys are stored only as SHA-256 hashes, so no IP address, session or calendar token is saved by this.

export type Limit = { bucket: string; limit: number; windowSeconds: number };

export const LIMITS = {
  /** Sign-in attempts from one address (the wrong-passcode lockout in lib/access.ts comes first). */
  signin: { bucket: "signin", limit: 20, windowSeconds: 10 * 60 },
  /** Transcripts from the voice-note helper, by address. */
  inbox: { bucket: "inbox", limit: 60, windowSeconds: 10 * 60 },
  /** Calendar feed downloads, by address (calendar apps check every 15 minutes or so). */
  calendar: { bucket: "calendar", limit: 120, windowSeconds: 60 * 60 },
  /** Remind MD, by person (each item also has its own 3-minute gap). */
  ping: { bucket: "ping", limit: 30, windowSeconds: 60 * 60 },
  /** Saving a phone for notifications, by sign-in. */
  push: { bucket: "push", limit: 20, windowSeconds: 60 * 60 },
  /** The setup screen's key, by address, and for the whole site together (while the site has no owner). */
  setup: { bucket: "setup", limit: 5, windowSeconds: 15 * 60 },
  setupAll: { bucket: "setup_all", limit: 30, windowSeconds: 15 * 60 },
  /** "Forgot passcode?" (the lead EA's recovery code), by address and for the whole site together. */
  recovery: { bucket: "recovery", limit: 5, windowSeconds: 15 * 60 },
  recoveryAll: { bucket: "recovery_all", limit: 30, windowSeconds: 15 * 60 },
} satisfies Record<string, Limit>;

/**
 * Count one hit. True = allowed. If the database can't count (for example the SQL hasn't been run yet),
 * the request is allowed and the problem logged: other checks (sign-in, secrets) still protect it.
 * With failClosed (the setup key and the recovery code, where the limit is the main protection), it is refused.
 */
export async function withinLimit(l: Limit, key: string, opts: { failClosed?: boolean } = {}): Promise<boolean> {
  const key_hash = createHash("sha256").update(`${l.bucket}:${key}`).digest("hex");
  const { data, error } = await db().rpc("md_rate_hit", {
    p_bucket: l.bucket,
    p_key_hash: key_hash,
    p_limit: l.limit,
    p_window_seconds: l.windowSeconds,
  });
  if (error) {
    console.error("rate limit check failed", error.code);
    return !opts.failClosed;
  }
  return data !== false;
}

/** The address a request came from (Vercel sets x-forwarded-for). */
export function requestIp(req: Request): string {
  return (req.headers.get("x-forwarded-for")?.split(",")[0] || req.headers.get("x-real-ip") || "unknown").trim();
}

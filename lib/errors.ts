import "server-only";
import { db } from "./db";

// Problems are saved to error_log for More › System status (lead EA only).
// Nothing secret is ever saved: known secret values, tokens and calendar links are blanked first.

const SECRET_ENVS = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "VAPID_PRIVATE_KEY",
  "CRON_SECRET",
  "INBOX_API_KEY",
  "EA_PASSCODE",
  "EA_EMERGENCY_PASSCODE",
  "BOSS_PASSCODE",
  "SETUP_TOKEN",
  "AUTH_SECRET",
  "REALTIME_CHANNEL_SECRET",
];

export function scrub(text: string): string {
  let s = text;
  for (const name of SECRET_ENVS) {
    const v = process.env[name];
    if (v && v.length >= 6) s = s.split(v).join("[hidden]");
  }
  return s
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[hidden-token]") // JWTs (Supabase keys)
    .replace(/(\/api\/calendar\/)[A-Za-z0-9_-]{20,}/g, "$1[hidden]") // private calendar links
    .replace(/(md_session=)[^;\s]+/g, "$1[hidden]")
    .replace(/(Bearer\s+)[^\s"']+/gi, "$1[hidden]")
    .replace(/(sb_secret_)[A-Za-z0-9_-]+/g, "$1[hidden]");
}

/** Save a problem. Never throws (logging must not cause a second problem). */
export async function logError(source: string, path: string | null, err: unknown, digest?: string | null) {
  try {
    const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const message = scrub(raw).slice(0, 1000);
    const cleanPath = path ? scrub(path.split("?")[0]).slice(0, 300) : null;
    console.error(`[${source}] ${cleanPath ?? ""} ${message}`);
    await db().from("error_log").insert({ source: source.slice(0, 40), path: cleanPath, message, digest: digest?.slice(0, 100) ?? null });
  } catch {
    // The database itself may be the problem; the console line above is still in Vercel's logs.
  }
}

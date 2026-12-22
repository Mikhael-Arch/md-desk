// Checks the server's secrets. The server refuses to start in production if any of them is missing,
// still a placeholder from .env.example, or too short (see instrumentation.ts). There are no default secrets.
// No "server-only" import: instrumentation.ts and the tests load this file directly.

/** Secrets that must be long random strings. Make each one with: openssl rand -hex 32 */
export const LONG_SECRETS = ["AUTH_SECRET", "CRON_SECRET", "INBOX_API_KEY", "REALTIME_CHANNEL_SECRET"] as const;
export type LongSecret = (typeof LONG_SECRETS)[number];
export const MIN_SECRET_LENGTH = 32;
/**
 * Passcodes that can be kept in the server's settings (all optional):
 *   EA_EMERGENCY_PASSCODE  the deployment owner's emergency way in as the lead EA: at least 16 characters, else ignored
 *   EA_PASSCODE            its older name, still accepted (at least 10 characters) so existing sites keep working
 *   BOSS_PASSCODE          older sites only: the MD's starting passcode, until one is set in Manage access
 */
export const MIN_ENV_PASSCODE_LENGTH = 10;
export const MIN_EMERGENCY_PASSCODE_LENGTH = 16;
/** SETUP_TOKEN: the one-time key that the setup screen asks for while the site has no owner yet. */
export const MIN_SETUP_TOKEN_LENGTH = 32;

// Words only a placeholder has (a random secret practically never contains them).
const PLACEHOLDER = /(replace-with|your[-_ ]|change[-_ ]?me|generate[-_ ]with|placeholder|<|>)/i;

export function looksLikePlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value);
}

/** A long secret's value, or null if it is missing, a placeholder or too short. Never use a secret that fails this. */
export function longSecret(name: LongSecret): string | null {
  const v = process.env[name]?.trim();
  if (!v || v.length < MIN_SECRET_LENGTH || looksLikePlaceholder(v)) return null;
  return v;
}

/** A passcode from the environment, or null if it is unset, a placeholder or shorter than 10 characters. */
export function envPasscode(name: "EA_PASSCODE" | "BOSS_PASSCODE", env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env[name]?.trim();
  if (!v || v.length < MIN_ENV_PASSCODE_LENGTH || looksLikePlaceholder(v)) return null;
  return v;
}

/** EA_EMERGENCY_PASSCODE if it is set properly (16+ characters, not a placeholder), else null. */
export function newEmergencyPasscode(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.EA_EMERGENCY_PASSCODE?.trim();
  if (!v || v.length < MIN_EMERGENCY_PASSCODE_LENGTH || looksLikePlaceholder(v)) return null;
  return v;
}

/**
 * The lead EA's emergency passcode: EA_EMERGENCY_PASSCODE, or else the older name EA_PASSCODE (sites set up before
 * the rename keep working). Null when neither is set properly. Never logged or shown.
 */
export function emergencyPasscode(env: NodeJS.ProcessEnv = process.env): string | null {
  return newEmergencyPasscode(env) ?? envPasscode("EA_PASSCODE", env);
}

/** Whether a setting has any value at all (for "please remove it" notes; the value itself is never read out). */
export function envIsSet(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env[name]?.trim();
}

/** The setup key (SETUP_TOKEN), or null if it is missing, a placeholder or shorter than 32 characters. */
export function setupToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.SETUP_TOKEN?.trim();
  if (!v || v.length < MIN_SETUP_TOKEN_LENGTH || looksLikePlaceholder(v)) return null;
  return v;
}

/** Everything wrong with the server's settings, in plain words. Values are never included. */
export function envProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  const val = (k: string) => env[k]?.trim() ?? "";

  for (const k of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    if (!val(k)) problems.push(`${k} is not set.`);
    else if (looksLikePlaceholder(val(k))) problems.push(`${k} is still the placeholder from .env.example.`);
  }
  for (const k of LONG_SECRETS) {
    const v = val(k);
    if (!v) problems.push(`${k} is not set. Make one with: openssl rand -hex 32`);
    else if (looksLikePlaceholder(v)) problems.push(`${k} is still the placeholder from .env.example. Make one with: openssl rand -hex 32`);
    else if (v.length < MIN_SECRET_LENGTH) problems.push(`${k} is too short (${v.length} characters; at least ${MIN_SECRET_LENGTH} are needed).`);
  }
  const channel = val("REALTIME_CHANNEL_SECRET");
  if (channel && !/^[A-Za-z0-9_-]+$/.test(channel)) problems.push("REALTIME_CHANNEL_SECRET may only use letters, numbers, - and _.");

  // The emergency passcode (EA_EMERGENCY_PASSCODE, or the older EA_PASSCODE) is optional: see envNotes.
  const boss = val("BOSS_PASSCODE");
  if (boss && (looksLikePlaceholder(boss) || boss.length < MIN_ENV_PASSCODE_LENGTH)) {
    problems.push(`BOSS_PASSCODE must be at least ${MIN_ENV_PASSCODE_LENGTH} characters and not a placeholder (or leave it empty).`);
  }
  return problems;
}

/**
 * Things worth knowing about the server's settings that don't stop it from running (shown in System status).
 * Values are never included.
 */
export function envNotes(env: NodeJS.ProcessEnv = process.env): string[] {
  const notes: string[] = [];
  const val = (k: string) => env[k]?.trim() ?? "";
  const neu = val("EA_EMERGENCY_PASSCODE");
  if (neu && !newEmergencyPasscode(env)) {
    notes.push(`EA_EMERGENCY_PASSCODE is ignored: it must be at least ${MIN_EMERGENCY_PASSCODE_LENGTH} characters and not a placeholder.`);
  }
  const old = val("EA_PASSCODE");
  if (old && !envPasscode("EA_PASSCODE", env)) {
    notes.push(`EA_PASSCODE is ignored: it must be at least ${MIN_ENV_PASSCODE_LENGTH} characters and not a placeholder.`);
  } else if (old && !newEmergencyPasscode(env)) {
    notes.push("Please rename EA_PASSCODE to EA_EMERGENCY_PASSCODE in your hosting settings (and .env.local). The old name still works for now.");
  } else if (old) {
    notes.push("EA_PASSCODE is no longer used because EA_EMERGENCY_PASSCODE is set: you can delete EA_PASSCODE.");
  }
  return notes;
}

/** Called once when the server starts. Production refuses to run with a bad setting; development only warns. */
export function checkEnvAtStartup(env: NodeJS.ProcessEnv = process.env) {
  const problems = envProblems(env);
  if (problems.length === 0) return;
  const text = `The server's settings need attention:\n- ${problems.join("\n- ")}\nSee .env.example and docs/SETUP.md.`;
  if (env.NODE_ENV === "production") throw new Error(text);
  console.warn(`\n${text}\n(Development mode: starting anyway. A production server refuses to start.)\n`);
}

import "server-only";
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "crypto";
import { emergencyPasscode, envPasscode, longSecret } from "./env";

// Passcodes are hashed with Node's built-in scrypt and a random salt. No extra packages needed.
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

/**
 * Passcodes are not case-sensitive, and spaces count the same as hyphens,
 * so "Mango River 42" works for "mango-river-42" (phones like to add capitals).
 */
export function normalizePasscode(code: string): string {
  return code.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

// Stored passcodes are also "peppered" with AUTH_SECRET (an HMAC before scrypt). The secret lives only in the
// server's settings, never in the database, so a copy of the database alone is not enough to guess passcodes.
// Changing AUTH_SECRET makes every stored passcode (and the recovery code) stop working: the lead EA then signs in
// with the emergency passcode (EA_EMERGENCY_PASSCODE, if set) and sets new ones in Manage access.
// "scrypt$…" is the older, unpeppered format: still accepted, and upgraded on the next correct sign-in.
const FORMAT = "scrypt-p1";
const LEGACY = "scrypt";

function pepper(code: string): string {
  const secret = longSecret("AUTH_SECRET");
  if (!secret) throw new Error("AUTH_SECRET is missing or too short, so passcodes can't be saved or checked. See .env.example.");
  return createHmac("sha256", secret).update(normalizePasscode(code)).digest("base64");
}

export async function hashPasscode(code: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pepper(code), salt, KEYLEN, { N, r: R, p: P });
  return [FORMAT, N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

/** True for a stored passcode in the older format, which should be saved again with hashPasscode. */
export function needsRehash(stored: string | null | undefined): boolean {
  return !!stored && stored.startsWith(`${LEGACY}$`);
}

export async function verifyPasscode(code: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || (parts[0] !== FORMAT && parts[0] !== LEGACY)) return false;
  const [format, n, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, "base64");
  const input = format === FORMAT ? pepper(code) : normalizePasscode(code);
  const key = await scrypt(input, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/**
 * Constant-time check of a passcode kept in the server's settings: "EA_EMERGENCY" is the lead EA's emergency
 * passcode (EA_EMERGENCY_PASSCODE, or the older name EA_PASSCODE); "BOSS_PASSCODE" is an older site's starting
 * passcode for the MD. One that is unset, a placeholder or too short never matches. The value is never logged.
 */
export function matchesEnvPasscode(code: string, name: "EA_EMERGENCY" | "BOSS_PASSCODE"): boolean {
  const envValue = name === "EA_EMERGENCY" ? emergencyPasscode() : envPasscode(name);
  if (!envValue) return false;
  const a = createHash("sha256").update(normalizePasscode(code)).digest();
  const b = createHash("sha256").update(normalizePasscode(envValue)).digest();
  return timingSafeEqual(a, b);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

// ─── The lead EA's recovery code ──────────────────────────────────────────
// 20 characters in 4 groups of 5, e.g. "K7QM2-HX9TB-…": 100 random bits. No 0/O or 1/I/L, so it can be read aloud
// and typed from paper. Stored only as a hash (hashPasscode: salted scrypt, peppered with AUTH_SECRET).
const RECOVERY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ#"; // 32 symbols; "#" never appears (see below)
const RECOVERY_SYMBOLS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // 31 symbols actually used
export const RECOVERY_LENGTH = 20;

export function generateRecoveryCode(): string {
  let out = "";
  while (out.length < RECOVERY_LENGTH) {
    for (const b of randomBytes(32)) {
      const c = RECOVERY_ALPHABET[b & 31];
      if (c !== "#" && out.length < RECOVERY_LENGTH) out += c; // rejection sampling: every symbol equally likely
    }
  }
  return out.match(/.{5}/g)!.join("-");
}

/** The code as typed (any case, spaces or dashes) in its plain 20-character form, or null if it can't be one. */
export function normalizeRecoveryCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (s.length !== RECOVERY_LENGTH) return null;
  for (const ch of s) if (!RECOVERY_SYMBOLS.includes(ch)) return null;
  return s;
}

export async function hashRecoveryCode(code: string): Promise<string> {
  const n = normalizeRecoveryCode(code);
  if (!n) throw new Error("Not a recovery code");
  return hashPasscode(n);
}

// A fixed, valid hash that no code matches in practice: checked when no code is stored, so a wrong guess takes
// the same time whether or not a recovery code exists.
let decoy: Promise<string> | null = null;

/** Constant-time-ish: always runs one scrypt, whatever was typed and whether or not a code is stored. */
export async function verifyRecoveryCode(input: string, stored: string | null | undefined): Promise<boolean> {
  const n = normalizeRecoveryCode(input);
  if (!decoy) decoy = hashPasscode(randomBytes(24).toString("base64url"));
  const target = stored || (await decoy);
  const ok = await verifyPasscode(n ?? "not-a-recovery-code", target);
  return ok && !!n && !!stored;
}

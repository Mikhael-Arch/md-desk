import "server-only";
import { createHash, timingSafeEqual } from "crypto";
import { longSecret, type LongSecret } from "./env";

/** Compares two strings in constant time (both are hashed first, so their lengths don't leak either). */
export function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** "Authorization: Bearer <secret>". A missing, placeholder or short secret (under 32 characters) never matches. */
export function bearerAuthorised(req: Request, name: LongSecret): boolean {
  const secret = longSecret(name);
  if (!secret) return false;
  return sameSecret(req.headers.get("authorization") || "", `Bearer ${secret}`);
}

/** "Authorization: Bearer <CRON_SECRET>": the daily job, the every-minute reminder check and the health check. */
export function cronAuthorised(req: Request): boolean {
  return bearerAuthorised(req, "CRON_SECRET");
}

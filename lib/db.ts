import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Server-side only. Never import this into a "use client" file.
// The "server-only" import above makes the build fail if that ever happens.
let client: SupabaseClient | null = null;

export function db(): SupabaseClient {
  if (!client) {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      throw new Error("Supabase is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
    }
    client = createClient(url, key, { auth: { persistSession: false } });
  }
  return client;
}

/** Unwrap a Supabase result and throw a readable error instead of failing silently. */
export function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`Database error while trying to ${what}: ${res.error.message}`);
  return res.data;
}

/** Like must(), for queries that must return a row (e.g. `.single()`). */
export function mustOne<T>(res: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  const data = must(res, what);
  if (data === null || data === undefined) throw new Error(`Couldn't ${what}: it wasn't found.`);
  return data as NonNullable<T>;
}

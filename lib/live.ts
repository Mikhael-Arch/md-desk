import "server-only";
import { after } from "next/server";
import { longSecret } from "./env";

// Live updates. After any change the server sends a tiny signal through Supabase Realtime Broadcast:
// { "changed": "brief" }. It carries NO data. Open screens hear it and re-fetch through our own server,
// with the normal sign-in and permission checks. The channel name includes REALTIME_CHANNEL_SECRET,
// which only signed-in pages are given, so outsiders can't even listen for "something changed".

export type Changed = "brief" | "tasks" | "decisions" | "inbox" | "pings" | "all";
export const LIVE_EVENT = "changed";

/** The channel name, or null when live updates aren't set up (screens then refresh on their own every minute). */
export function liveChannel(): string | null {
  const secret = longSecret("REALTIME_CHANNEL_SECRET");
  if (!secret || !/^[A-Za-z0-9_-]+$/.test(secret)) return null;
  return `md-desk-${secret}`;
}

/** What a signed-in page needs to listen (all public values except the channel name). */
export function liveConfig(): { url: string; key: string; channel: string } | null {
  const channel = liveChannel();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!channel || !url || !key) return null;
  return { url, key, channel };
}

/** Send the signal now. Never throws; gives up after 3 seconds (a missed signal is covered by the 60-second refresh). */
export async function broadcast(changed: Changed): Promise<boolean> {
  const channel = liveChannel();
  const base = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!channel || !base || !key) return false;
  try {
    const res = await fetch(`${base}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ topic: channel, event: LIVE_EVENT, payload: { changed }, private: false }] }),
      signal: AbortSignal.timeout(3000),
    });
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch (err) {
    console.error("live broadcast failed", (err as Error)?.message);
    return false;
  }
}

/**
 * Tell open screens something changed, after the response has gone back (so it never slows a save).
 * Outside a request (the every-minute check, cron) it is sent straight away.
 */
export function signalChange(changed: Changed = "all") {
  try {
    after(() => broadcast(changed));
  } catch {
    void broadcast(changed);
  }
}

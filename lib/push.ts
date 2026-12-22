import "server-only";
import webpush from "web-push";
import { db } from "./db";
import type { Role } from "./auth";
import { looksLikePlaceholder } from "./env";

/** renotify: buzz again even if a notification with the same tag is still showing (pings and reminders). */
export type PushPayload = { title: string; body: string; url: string; tag?: string; renotify?: boolean };
/** sent / failed phones; error = the lookup itself failed (e.g. database down), so nothing was tried. */
export type PushResult = { sent: number; failed: number; error?: boolean };

type Sub = { id: string; endpoint: string; p256dh: string; auth: string };

function configure(): boolean {
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv || looksLikePlaceholder(pub) || looksLikePlaceholder(priv)) return false; // push not configured yet
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", pub, priv);
  return true;
}

async function sendTo(subs: Sub[], payload: PushPayload): Promise<PushResult> {
  let sent = 0;
  let failed = 0;
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          { TTL: 60 * 60 * 12 } // keep trying for 12 hours if the phone is off
        );
        sent++;
      } catch (err: unknown) {
        failed++;
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) {
          await db().from("push_subscriptions").delete().eq("id", s.id); // expired phone subscription
        } else {
          console.error("Push failed", code, (err as Error).message);
        }
      }
    })
  );
  return { sent, failed };
}

/** Notify every phone signed in as this role. Never throws: a failed push must not break the action. */
export async function notify(role: Role, payload: PushPayload): Promise<PushResult> {
  try {
    if (!configure()) return { sent: 0, failed: 0 };
    const { data, error } = await db().from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("role", role);
    if (error) throw new Error(error.message);
    return await sendTo(data ?? [], payload);
  } catch (err) {
    console.error("notify() failed", err);
    return { sent: 0, failed: 0, error: true };
  }
}

/** How many phones signed in as this role can get notifications (0 also when push isn't set up). */
export async function phonesFor(role: Role): Promise<number> {
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return 0;
  const { count, error } = await db().from("push_subscriptions").select("id", { count: "exact", head: true }).eq("role", role);
  if (error) throw new Error(`Database error while trying to check the MD's phone: ${error.message}`);
  return count ?? 0;
}

/** Notify every phone of one team member (e.g. the co-EA). Never throws. */
export async function notifyMember(memberId: string, payload: PushPayload): Promise<PushResult> {
  try {
    if (!configure()) return { sent: 0, failed: 0 };
    const { data, error } = await db().from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("member_id", memberId);
    if (error) throw new Error(error.message);
    return await sendTo(data ?? [], payload);
  } catch (err) {
    console.error("notifyMember() failed", err);
    return { sent: 0, failed: 0, error: true };
  }
}

/** Notify one specific subscription of this device's own sign-in (used by "Send a test notification"). */
export async function notifyEndpoint(sessionId: string, endpoint: string, payload: PushPayload) {
  if (!configure()) return { sent: 0, failed: 0, configured: false };
  const { data } = await db()
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("session_id", sessionId)
    .eq("endpoint", endpoint);
  return { ...(await sendTo(data ?? [], payload)), configured: true, found: (data ?? []).length };
}

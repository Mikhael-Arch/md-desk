import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { logError } from "@/lib/errors";
import { LIMITS, withinLimit } from "@/lib/rate-limit";
import { notSetUpResponse } from "@/lib/setup";

// Saves this phone's notification address, linked to its sign-in (so signing the phone out stops its notifications).
export async function POST(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  if (!(await withinLimit(LIMITS.push, session.id))) return NextResponse.json({ error: "Too many tries. Please wait a while." }, { status: 429 });
  const sub = await req.json().catch(() => null);
  if (
    typeof sub?.endpoint !== "string" ||
    !/^https:\/\//.test(sub.endpoint) ||
    typeof sub?.keys?.p256dh !== "string" ||
    typeof sub?.keys?.auth !== "string"
  ) {
    return NextResponse.json({ error: "bad subscription" }, { status: 400 });
  }
  const { error } = await db()
    .from("push_subscriptions")
    .upsert(
      {
        role: session.role,
        session_id: session.id,
        member_id: session.member_id,
        endpoint: String(sub.endpoint).slice(0, 1000),
        p256dh: String(sub.keys.p256dh).slice(0, 200),
        auth: String(sub.keys.auth).slice(0, 200),
      },
      { onConflict: "endpoint" }
    );
  if (error) {
    await logError("push", "/api/push/subscribe", new Error(error.message));
    return NextResponse.json({ error: "Couldn't save this phone. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

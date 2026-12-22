import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { ensureFeed, feedUrls } from "@/lib/calendar";
import { requestOrigin } from "@/lib/origin";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

/**
 * The signed-in person's own calendar link (it contains a private key). Fetched when the screen shows it, never
 * written into the page, so pages saved on the phone for offline use don't contain it.
 */
export async function GET() {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const feed = await ensureFeed(s.role, s.role === "co_ea" ? s.member_id : null).catch(() => null);
  if (!feed) return NextResponse.json({ error: "Not available right now." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(feedUrls(await requestOrigin(), feed.token), { headers: { "Cache-Control": "no-store, private" } });
}

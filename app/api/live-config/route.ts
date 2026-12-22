import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { liveConfig } from "@/lib/live";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

/**
 * Where a signed-in screen listens for "something changed" signals. Asked for at run time (and never cached)
 * instead of being written into the page, so pages saved on the phone for offline use don't contain the channel name.
 */
export async function GET() {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ config: liveConfig() }, { headers: { "Cache-Control": "no-store" } });
}

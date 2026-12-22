import { NextResponse } from "next/server";
import { personOf, sessionState } from "@/lib/auth";
import { BUILD_ID } from "@/lib/build-id";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

/**
 * A tiny check the phone makes when it reconnects and before refreshing a screen:
 * - is there a connection at all (if this fails, the screen keeps what it shows);
 * - which version of the app is deployed ("New version available: Refresh");
 * - is this phone still signed in, and as whom. revoked=true: signed out from Manage access (or by the person),
 *   so the phone wipes what it saved offline and drops its unsent changes.
 * Never cached. Contains no secrets.
 */
export async function GET() {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const st = await sessionState();
  const body =
    st.state === "ok"
      ? { build: BUILD_ID, signedIn: true, person: personOf(st.session), role: st.session.role }
      : { build: BUILD_ID, signedIn: false, revoked: st.state === "revoked" };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}

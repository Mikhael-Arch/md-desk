import { NextResponse } from "next/server";
import { sessionState } from "@/lib/auth";
import { applyOnce, badMutation } from "@/lib/sync";
import { logError } from "@/lib/errors";
import type { Mutation } from "@/lib/sync-types";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The phone's outbox sends its queued changes here, one at a time and in order (components/outbox).
 * 200: the answer (applied, refused, needs a choice…). 401: not signed in (wipe=true: signed out by the lead EA,
 * so the phone deletes what it saved and drops its outbox). 409: try again shortly. 503: temporary problem.
 */
export async function POST(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  // Only this site's own pages may send changes (the cookie is SameSite=Lax as well).
  const origin = req.headers.get("origin");
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0].trim();
  if (origin && origin !== "null") {
    let ok = false;
    try {
      ok = new URL(origin).host === host;
    } catch {}
    if (!ok) return NextResponse.json({ error: "Not allowed" }, { status: 403, headers: NO_STORE });
  }
  const st = await sessionState();
  if (st.state !== "ok") {
    return NextResponse.json({ error: "Please sign in again.", signedOut: true, wipe: st.state === "revoked" }, { status: 401, headers: NO_STORE });
  }
  let m: Mutation;
  try {
    m = (await req.json()) as Mutation;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400, headers: NO_STORE });
  }
  const bad = badMutation(m);
  if (bad) return NextResponse.json({ error: `Bad change: ${bad}` }, { status: 400, headers: NO_STORE });
  try {
    const r = await applyOnce(m, st.session);
    return NextResponse.json(r.body, { status: r.status, headers: NO_STORE });
  } catch (e) {
    await logError("server", "/api/sync", e).catch(() => {});
    return NextResponse.json({ error: "The server had a problem. It will try again.", retry: true }, { status: 503, headers: NO_STORE });
  }
}

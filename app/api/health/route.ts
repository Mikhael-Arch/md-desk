import { NextResponse } from "next/server";
import { cronAuthorised } from "@/lib/cron-auth";
import { runChecks } from "@/lib/health";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

// Protected health check: "Authorization: Bearer <CRON_SECRET>". Lists checks with ok/problem, never secrets.

export async function GET(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  if (!cronAuthorised(req)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  try {
    const checks = await runChecks();
    const ok = checks.every((c) => c.ok);
    return NextResponse.json({ ok, checks }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false, checks: [{ name: "Database", ok: false, detail: "Check failed" }] }, { status: 503 });
  }
}

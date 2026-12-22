import { NextResponse } from "next/server";
import { cronAuthorised } from "@/lib/cron-auth";
import { runReminderTick } from "@/lib/reminders";
import { logError } from "@/lib/errors";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

// Called every minute by Supabase Cron (pg_cron + pg_net, set up by supabase/cron.sql)
// with "Authorization: Bearer <CRON_SECRET>". Sends reminders that are due, each exactly once.
export async function POST(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  if (!cronAuthorised(req)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  try {
    const result = await runReminderTick();
    return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    await logError("reminders", "/api/reminders/tick", err);
    return NextResponse.json({ ok: false, error: "reminder check failed" }, { status: 503 });
  }
}

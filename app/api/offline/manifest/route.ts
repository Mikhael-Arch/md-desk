import { NextResponse } from "next/server";
import { getSession, personOf } from "@/lib/auth";
import { db } from "@/lib/db";
import { addDays, todayLocal } from "@/lib/dates";
import { BUILD_ID } from "@/lib/build-id";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

/** How many past days are kept on the phone for reading offline. */
const OFFLINE_DAYS = 30;

type Entry = { url: string; tier: "core" | "archive" };

/**
 * The screens this person's phone keeps for offline use (the service worker fetches and saves each one).
 * Only screens this person may see: the server checks every one again when it is fetched.
 * "core" screens are refreshed often; "archive" (past days, weekly view) about once a day.
 * Never listed: sign-in, Manage access, Backup, System status.
 */
export async function GET() {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const s = await getSession();
  if (!s) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const today = todayLocal();
  const tomorrow = addDays(today, 1);
  const from = addDays(today, -OFFLINE_DAYS);
  const { data: briefs } = await db()
    .from("briefs")
    .select("id, brief_date, sent_at")
    .gte("brief_date", from)
    .lte("brief_date", tomorrow)
    .order("brief_date", { ascending: false });
  const rows = (briefs ?? []) as { id: string; brief_date: string; sent_at: string | null }[];
  const past = rows.filter((b) => b.brief_date < today);
  const urls: Entry[] = [];
  const core = (url: string) => urls.push({ url, tier: "core" });
  const archive = (url: string) => urls.push({ url, tier: "archive" });

  if (s.role === "boss") {
    const sentToday = rows.find((b) => b.brief_date === today && b.sent_at);
    const sentTomorrow = rows.find((b) => b.brief_date === tomorrow && b.sent_at);
    core("/boss");
    if (sentTomorrow) core("/boss?day=tomorrow");
    core("/boss/help");
    core("/boss/past");
    // Each meeting and follow-up they can open from their Today screen (Got it / Change time work offline).
    const briefIds = [sentToday?.id, sentTomorrow?.id].filter(Boolean) as string[];
    const [meetings, tasks, summary] = await Promise.all([
      briefIds.length ? db().from("brief_items").select("id").in("brief_id", briefIds).eq("kind", "meeting") : Promise.resolve({ data: [] }),
      db().from("tasks").select("id").neq("status", "done").eq("on_md_calendar", true).order("due_date", { ascending: true, nullsFirst: false }).order("created_at").limit(15),
      db().from("day_summaries").select("summary_date").eq("summary_date", today).not("sent_at", "is", null).maybeSingle(),
    ]);
    for (const m of (meetings.data ?? []) as { id: string }[]) core(`/boss/item/meeting/${m.id}`);
    for (const t of (tasks.data ?? []) as { id: string }[]) core(`/boss/item/followup/${t.id}`);
    if (summary.data) core(`/boss/summary?date=${today}`);
    for (const b of past.filter((b) => b.sent_at)) archive(`/boss/past/${b.brief_date}`);
  } else {
    const lead = s.role === "ea";
    core("/ea");
    core("/ea?day=tomorrow");
    core("/ea/followups");
    core("/ea/decisions");
    core("/ea/inbox");
    core("/ea/more");
    if (lead) core("/ea/summary");
    core("/ea/history");
    core("/boss/past");
    core("/boss/help");
    archive("/ea/week");
    for (const b of past) archive(`/ea/history?date=${b.brief_date}`);
    for (const b of past.filter((b) => b.sent_at)) archive(`/boss/past/${b.brief_date}`);
  }
  return NextResponse.json({ build: BUILD_ID, person: personOf(s), urls }, { headers: { "Cache-Control": "no-store" } });
}

import { NextResponse } from "next/server";
import { cronAuthorised } from "@/lib/cron-auth";
import { db } from "@/lib/db";
import { todayLocal } from "@/lib/dates";
import { notify, notifyMember } from "@/lib/push";
import { activeCoEas, flushActivity, ownerMatches, setSetting } from "@/lib/team";
import { runChecks } from "@/lib/health";
import { logError } from "@/lib/errors";
import { TRASH_KEEP_DAYS } from "@/lib/trash";
import { APP_NAME } from "@/lib/brand";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

// Vercel Cron calls this once a day (see vercel.json). Its times are in UTC: 08:00 UTC is 09:00 in the
// default time zone (Africa/Lagos); change the schedule in vercel.json for another time zone.
// Vercel sends "Authorization: Bearer <CRON_SECRET>" automatically when CRON_SECRET is set.

export async function GET(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  if (!cronAuthorised(req)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });

  const today = todayLocal();
  const force = new URL(req.url).searchParams.get("force") === "1";

  // Run once a day: if Vercel calls twice (it can retry), the second call does nothing.
  const claim = await db().from("app_settings").insert({ key: `cron_run:${today}`, value: new Date().toISOString() });
  if (claim.error && claim.error.code !== "23505") {
    await logError("cron", "/api/cron/daily", new Error(claim.error.message));
    return NextResponse.json({ ok: false, error: "database unavailable" }, { status: 503 });
  }
  if (claim.error && !force) return NextResponse.json({ ok: true, skipped: "already ran today" });

  const health = await housekeeping();

  const weekday = new Date(`${today}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const skip = (process.env.REMINDER_SKIP_DAYS || "")
    .split(",")
    .map((d) => d.trim().slice(0, 3).toLowerCase())
    .filter(Boolean);
  if (skip.includes(weekday.toLowerCase())) return NextResponse.json({ ok: true, skipped: weekday, health });

  // This daily query also keeps the free Supabase project from being paused for inactivity.
  const [{ data: brief }, { data: overdue }] = await Promise.all([
    db().from("briefs").select("sent_at, scheduled_send_at").eq("brief_date", today).maybeSingle(),
    db()
      .from("tasks")
      .select("title, owner, due_date")
      .neq("status", "done")
      .lt("due_date", today)
      .order("due_date", { ascending: true })
      .limit(50),
  ]);

  await flushActivity(); // send any grouped "changes by the other EA" push that is still waiting
  const coEa = await remindCoEas(today);

  // No nagging when it's sent, or scheduled to be sent automatically (if that send is overdue, the health check says so).
  const notSent = !brief?.sent_at && !brief?.scheduled_send_at;
  const late = overdue ?? [];
  if (!notSent && late.length === 0) return NextResponse.json({ ok: true, sent: false, reason: "nothing to remind", coEa, health });

  const parts: string[] = [];
  if (notSent) parts.push("Today's brief hasn't been sent yet.");
  if (late.length) {
    const top = late
      .slice(0, 3)
      .map((t) => `${t.title}${t.owner ? ` (${t.owner})` : ""}`)
      .join("; ");
    parts.push(`${late.length} overdue follow-up${late.length === 1 ? "" : "s"}: ${top}${late.length > 3 ? "…" : ""}`);
  }
  const result = await notify("ea", {
    title: notSent ? "Brief not sent yet" : "Overdue follow-ups",
    body: parts.join(" "),
    url: notSent ? "/ea" : "/ea/followups",
    tag: "daily-reminder",
  });
  return NextResponse.json({ ok: true, notSent, overdue: late.length, push: result, coEa, health });
}

/** Push each co-EA their own follow-ups that are due today or overdue. */
async function remindCoEas(today: string): Promise<number> {
  const members = await activeCoEas();
  if (!members.length) return 0;
  const { data } = await db()
    .from("tasks")
    .select("title, owner, due_date")
    .neq("status", "done")
    .lte("due_date", today)
    .order("due_date", { ascending: true })
    .limit(500);
  let sent = 0;
  for (const m of members) {
    const mine = (data ?? []).filter((t) => ownerMatches(t.owner, m.name));
    if (!mine.length) continue;
    const late = mine.filter((t) => t.due_date < today).length;
    await notifyMember(m.id, {
      title: late ? "Your follow-ups are due" : "Follow-ups due today",
      body: `${mine.length} for you${late ? ` (${late} overdue)` : ""}: ${mine
        .slice(0, 3)
        .map((t) => t.title)
        .join("; ")}${mine.length > 3 ? "…" : ""}`,
      url: "/ea/followups",
      tag: "my-followups",
    });
    sent++;
  }
  return sent;
}

/** Daily tidy-up and self-check. Tells the lead EA if something needs attention. */
async function housekeeping(): Promise<{ problems: string[] }> {
  await setSetting("cron_last_run", new Date().toISOString());
  const day = 24 * 3600_000;
  await db().from("error_log").delete().lt("created_at", new Date(Date.now() - 90 * day).toISOString());
  await db().from("deleted_items").delete().lt("created_at", new Date(Date.now() - TRASH_KEEP_DAYS * day).toISOString());
  await db().from("app_settings").delete().like("key", "cron_run:%").lt("value", new Date(Date.now() - 30 * day).toISOString());
  await db().from("app_settings").delete().like("key", "md_morning:%").lt("value", new Date(Date.now() - 30 * day).toISOString());
  // Old reminders (sent, cancelled, missed) and pings. Time-change history is kept.
  await db().from("scheduled_notifications").delete().neq("status", "pending").lt("created_at", new Date(Date.now() - 30 * day).toISOString());
  await db().from("pings").delete().lt("created_at", new Date(Date.now() - 180 * day).toISOString());
  // Offline sync receipts: a phone retries for minutes or days, never a month.
  await db().from("processed_mutations").delete().lt("created_at", new Date(Date.now() - 30 * day).toISOString());
  await db().from("rate_limits").delete().lt("window_start", new Date(Date.now() - day).toISOString());
  const checks = await runChecks();
  const problems = checks.filter((c) => !c.ok && c.name !== "Daily check").map((c) => `${c.name}: ${c.detail}`);
  if (problems.length) {
    await notify("ea", {
      title: `${APP_NAME} needs attention`,
      body: problems.join(" · ").slice(0, 220),
      url: "/ea/status",
      tag: "health",
    });
  }
  return { problems };
}

import "server-only";
import { db } from "./db";
import { getSetting } from "./team";
import { TICK_SETTING, TICK_STALE_MIN } from "./reminders";
import { SEND_OVERDUE_MIN } from "./schedule-config";
import { localTime, shortDate, todayLocal } from "./dates";
import { envIsSet, envNotes, envProblems } from "./env";

// One list of checks, used by /api/health, the daily cron (which tells the EA if something is wrong)
// and More › System status. Results never contain secrets: only "set" / "missing" and counts.

export type Check = { name: string; ok: boolean; detail: string };

const HOUR = 3600_000;

export async function runChecks(): Promise<Check[]> {
  const checks: Check[] = [];
  const t0 = Date.now();
  const ping = await db().from("briefs").select("id").limit(1);
  const ms = Date.now() - t0;
  checks.push({
    name: "Database",
    ok: !ping.error,
    detail: ping.error ? "Can't reach the database. If Supabase paused the project, restore it in the Supabase dashboard." : `Answering (${ms} ms)`,
  });
  if (ping.error) return checks; // nothing else can be checked

  // The newest tables: if any is missing, the latest SQL hasn't been run.
  const missing: string[] = [];
  for (const t of ["calendar_feeds", "error_log", "deleted_items", "team_members", "team_activity", "app_settings", "pings", "time_changes", "scheduled_notifications", "processed_mutations", "rate_limits", "site_setup"]) {
    const r = await db().from(t).select("*", { head: true }).limit(1); // "*": app_settings has no id column
    if (r.error) missing.push(t);
  }
  checks.push({
    name: "Database setup",
    ok: missing.length === 0,
    detail: missing.length ? `Run the latest SQL in Supabase (missing: ${missing.join(", ")})` : "Up to date",
  });

  checks.push({
    name: "Notifications",
    ok: !!(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
    detail: process.env.VAPID_PRIVATE_KEY ? "Keys set" : "VAPID keys missing in Vercel settings",
  });
  const envIssues = envProblems();
  checks.push({ name: "Secrets", ok: envIssues.length === 0, detail: envIssues.length === 0 ? "Set" : envIssues.join(" ") });
  // Notes only (never a failure, so the daily check doesn't send an alert for them).
  const notes = envNotes();
  if (envIsSet("SETUP_TOKEN")) notes.push("SETUP_TOKEN is no longer needed now that the site is set up: remove it from your hosting settings.");
  checks.push({ name: "Sign-in settings", ok: true, detail: notes.length ? notes.join(" ") : "Nothing to change" });

  const md = await db().from("push_subscriptions").select("id", { count: "exact", head: true }).eq("role", "boss");
  checks.push({
    name: "MD's phone",
    ok: (md.count ?? 0) > 0,
    detail: (md.count ?? 0) > 0 ? `${md.count} phone(s) get notifications` : "No MD phone has notifications turned on",
  });

  const since = new Date(Date.now() - 24 * HOUR).toISOString();
  const errs = await db().from("error_log").select("id", { count: "exact", head: true }).gte("created_at", since);
  const n = errs.count ?? 0;
  checks.push({ name: "Errors (24 hours)", ok: n < 5, detail: n === 0 ? "None" : `${n} problem(s): see System status` });

  const lastRun = await getSetting("cron_last_run").catch(() => null);
  const age = lastRun ? Date.now() - new Date(lastRun).getTime() : null;
  checks.push({
    name: "Daily check",
    ok: age !== null && age < 26 * HOUR,
    detail: lastRun ? `Last ran ${Math.round((age ?? 0) / HOUR)} hour(s) ago` : "Hasn't run yet (Vercel Cron)",
  });

  const tick = await reminderCheck();
  checks.push(tick);
  checks.push(await scheduledSendCheck(tick.ok));
  return checks;
}

/**
 * Plans scheduled to be sent automatically (7:00). Fails when one is overdue, or when one is waiting but the
 * every-minute check (which sends it) isn't running.
 */
export async function scheduledSendCheck(tickOk: boolean, now = Date.now()): Promise<Check> {
  const name = "Automatic plan sending";
  const r = await db()
    .from("briefs")
    .select("brief_date, scheduled_send_at")
    .not("scheduled_send_at", "is", null)
    .is("sent_at", null)
    .order("scheduled_send_at")
    .limit(5);
  if (r.error) return { name, ok: false, detail: "Run the newest upgrade files in Supabase (supabase/migrations/)" };
  const rows = (r.data ?? []) as { brief_date: string; scheduled_send_at: string }[];
  if (!rows.length) return { name, ok: true, detail: "Nothing scheduled" };
  const next = rows[0];
  const at = new Date(next.scheduled_send_at).getTime();
  const when = `${next.brief_date === todayLocal(new Date(now)) ? "Today's" : `The ${shortDate(next.brief_date)}`} plan, at ${localTime(next.scheduled_send_at)}`;
  if (now - at > SEND_OVERDUE_MIN * 60_000) {
    return { name, ok: false, detail: `${when}, is overdue and hasn't been sent: the every-minute check isn't running. Send it by hand from the Today screen.` };
  }
  if (!tickOk) return { name, ok: false, detail: `${when}, is scheduled, but the every-minute check isn't running, so it won't be sent.` };
  return { name, ok: true, detail: `Next: ${when}` };
}

/** The every-minute reminder check (Supabase Cron calling /api/reminders/tick). */
export async function reminderCheck(now = Date.now()): Promise<Check> {
  const last = await getSetting(TICK_SETTING).catch(() => null);
  const age = last ? now - new Date(last).getTime() : null;
  const mins = age === null ? null : Math.max(0, Math.round(age / 60_000));
  return {
    name: "Reminder check (every minute)",
    ok: age !== null && age < TICK_STALE_MIN * 60_000,
    detail:
      mins === null
        ? "Hasn't run yet: set up the every-minute check in Supabase (docs/SETUP.md, step 6). Reminders after a time change won't be sent until then."
        : mins < TICK_STALE_MIN
          ? `Last ran ${mins === 0 ? "less than a minute" : mins === 1 ? "1 minute" : `${mins} minutes`} ago`
          : `Hasn't run for ${mins < 120 ? `${mins} minutes` : `${Math.round(mins / 60)} hours`}: check the every-minute job in Supabase (docs/SETUP.md, step 6). Reminders are not being sent.`,
  };
}

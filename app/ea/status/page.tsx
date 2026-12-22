import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { localDateTime, localMidnightUtc, todayLocal } from "@/lib/dates";
import { runChecks } from "@/lib/health";
import ActionForm from "@/components/ActionForm";
import ConfirmButton from "@/components/ConfirmButton";
import SubmitButton from "@/components/SubmitButton";
import { clearErrors, runReminderCheck } from "./actions";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";

export const dynamic = "force-dynamic";

// Lead EA only: is everything working? The same checks run every morning at 9:00 and send you a notification if not.
export default async function StatusPage() {
  await requireRole("ea");
  const since = localMidnightUtc(todayLocal());
  const count = (status: string, today = true) => {
    let q = db().from("scheduled_notifications").select("id", { count: "exact", head: true }).eq("status", status);
    if (today) q = q.gte("send_at", since);
    return q.then((r) => r.count ?? 0);
  };
  const [checks, errorsRes, waiting, sentToday, missedToday, failedToday] = await Promise.all([
    runChecks(),
    db().from("error_log").select("id, created_at, source, path, message").order("created_at", { ascending: false }).limit(50),
    count("pending", false),
    count("sent"),
    count("missed"),
    count("failed"),
  ]);
  const errors = (errorsRes.data ?? []) as { id: string; created_at: string; source: string; path: string | null; message: string }[];
  const allOk = checks.every((c) => c.ok);

  return (
    <main>
      <AppHeader
        back={{ href: "/ea/more", label: "More" }}
        title="System status"
        summary={allOk ? "Everything is working" : "Needs attention"}
      />

      <Group
        label={
          <span className={`status-line ${allOk ? "approve" : "st-danger"}`}>
            <Icon name={allOk ? "circleCheck" : "alert"} size="sm" />
            {allOk ? "Everything is working" : "Needs attention"}
          </span>
        }
        note="These checks also run every morning at 9:00; you get a notification if one fails."
      >
        {checks.map((c) => (
          <div key={c.name} className={`item check-row ${c.ok ? "ok" : "bad"}`}>
            <span className={`status-line ${c.ok ? "approve" : "st-danger"}`}>
              <Icon name={c.ok ? "check" : "circleX"} size="sm" label={c.ok ? "Working" : "Not working"} />
              <b>{c.name}</b>
            </span>
            <span className="hint">{c.detail}</span>
          </div>
        ))}
      </Group>

      <Group label="Reminders after a time change">
        <div className="stack">
          <p className="hint tnum">
            Waiting: {waiting} · Sent today: {sentToday}
            {missedToday ? ` · Missed today (over 15 minutes late): ${missedToday}` : ""}
            {failedToday ? ` · Failed today: ${failedToday}` : ""}
          </p>
          <p className="hint">
            Supabase checks every minute and sends any that are due. To test it now, or if the check above says it hasn&apos;t run:
          </p>
          <ActionForm action={runReminderCheck}>
            <SubmitButton className="btn ghost" pendingText="Checking…">
              Run reminder check now
            </SubmitButton>
          </ActionForm>
        </div>
      </Group>

      <Group label="Recent problems">
        {errors.length === 0 ? (
          <p className="empty">None recorded.</p>
        ) : (
          <div className="stack">
            <p className="hint">
              Most are temporary (a weak connection, Supabase waking up). If the same one keeps appearing, copy it into a bug report (see the project&apos;s README).
              Passwords and keys are never saved here.
            </p>
            <ul className="errors">
              {errors.map((e) => (
                <li key={e.id}>
                  <span className="hint">
                    {localDateTime(e.created_at)} · {e.source}
                    {e.path ? ` · ${e.path}` : ""}
                  </span>
                  <code>{e.message}</code>
                </li>
              ))}
            </ul>
            <ActionForm action={clearErrors}>
              <ConfirmButton message="Clear the list of problems?" className="btn quiet small">
                Clear the list
              </ConfirmButton>
            </ActionForm>
          </div>
        )}
      </Group>
    </main>
  );
}

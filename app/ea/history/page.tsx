import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { notFound } from "next/navigation";
import { db, must } from "@/lib/db";
import { isIsoDate, localTime, prettyDate, shortDate, todayLocal } from "@/lib/dates";
import { getDay } from "@/lib/pastdays";
import DayView from "@/components/DayView";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";

export const dynamic = "force-dynamic";

export default async function HistoryPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  await requireRole("ea", "co_ea");
  const { date } = await searchParams;
  const today = todayLocal();

  if (isIsoDate(date)) {
    const day = await getDay(date, "ea", { today });
    if (!day) notFound();
    const sent = !!day.brief?.sent_at;
    return (
      <main>
        <AppHeader
          back={{ href: "/ea/history", label: "History" }}
          date={prettyDate(date)}
          title={date === today ? "Today" : shortDate(date)}
          summary={sent ? `Brief sent at ${localTime(day.brief!.sent_at)}` : "Brief not sent"}
        />
        <Group
          label={
            <>
              Brief
              {sent ? (
                <span className="status-line approve tnum">
                  <Icon name="check" size="xs" />
                  Sent {localTime(day.brief!.sent_at)}
                </span>
              ) : (
                <span className="pill">Not sent</span>
              )}
            </>
          }
        >
          <div className="stack">
            <p className="hint">
              {sent && date < today ? (
                <>
                  The MD sees this day in Past days. <Link href={`/boss/past/${date}`}>See it as the MD sees it</Link>
                </>
              ) : !sent ? (
                "This brief was never sent, so the MD can't see it."
              ) : (
                <>
                  Today&apos;s brief is on the <Link href="/ea">Today</Link> tab.
                </>
              )}
            </p>
            <p className="hint">
              To edit: <Link href="/ea/decisions">Decisions</Link> · <Link href="/ea/followups?show=done">Follow-ups (Done)</Link>
              {date === today && (
                <>
                  {" "}· <Link href="/ea">Today&apos;s brief</Link>
                </>
              )}
            </p>
          </div>
        </Group>
        <DayView day={day} viewer="ea" />
        {day.summary && !day.summary.sent_at && <p className="hint">This summary was written but not sent to the MD.</p>}
      </main>
    );
  }

  const briefs = must(
    await db().from("briefs").select("id, brief_date, sent_at").order("brief_date", { ascending: false }).limit(90),
    "load past briefs"
  ) as { id: string; brief_date: string; sent_at: string | null }[];

  return (
    <main>
      <AppHeader back={{ href: "/ea/more", label: "More" }} title="History" summary="Past briefs, newest first" />
      <form className="search-row section" action="/ea/history">
        <input type="date" name="date" max={today} aria-label="Pick a date" />
        <button className="btn" type="submit">Open</button>
      </form>
      <Group
        label="Briefs"
        action={
          <Link className="quiet-link" href="/boss/past">
            MD&apos;s view
          </Link>
        }
      >
        {briefs.length === 0 && <p className="empty">No briefs yet.</p>}
        {briefs.map((b) => (
          <Link key={b.id} href={`/ea/history?date=${b.brief_date}`} className="row-link">
            <span className="row-text">
              <span className="title">{b.brief_date === today ? "Today" : prettyDate(b.brief_date)}</span>
              <span className="hint tnum">{b.sent_at ? `Sent at ${localTime(b.sent_at)}` : "Not sent"}</span>
            </span>
            <Icon name="chevronRight" size="sm" className="chev" />
          </Link>
        ))}
      </Group>
    </main>
  );
}

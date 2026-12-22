import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { addDays, localMidnightUtc, localTime, shortDate, todayLocal } from "@/lib/dates";
import type { Task } from "@/lib/data";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";

export const dynamic = "force-dynamic";

const ON_TIME_BY = "10:00"; // a brief sent before 10:00 (local time) reaches the MD before the working day starts

function mondayOf(date: string) {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, day === 0 ? -6 : 1 - day);
}

export default async function WeekPage({ searchParams }: { searchParams: Promise<{ start?: string }> }) {
  await requireRole("ea", "co_ea");
  const today = todayLocal();
  const raw = (await searchParams).start;
  const start = mondayOf(raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : today);
  const end = addDays(start, 7); // exclusive
  const from = localMidnightUtc(start);
  const to = localMidnightUtc(end);

  const [decisionsRes, answersRes, closedRes, openedRes, openRes, briefsRes] = await Promise.all([
    db().from("decisions").select("id", { count: "exact", head: true }).gte("decided_on", start).lt("decided_on", end),
    db().from("brief_items").select("response").not("response", "is", null).gte("responded_at", from).lt("responded_at", to),
    db().from("tasks").select("id", { count: "exact", head: true }).eq("status", "done").gte("done_at", from).lt("done_at", to),
    db().from("tasks").select("id", { count: "exact", head: true }).gte("created_at", from).lt("created_at", to),
    db().from("tasks").select("owner, due_date, status").neq("status", "done"),
    db().from("briefs").select("brief_date, sent_at").gte("brief_date", start).lt("brief_date", end).order("brief_date"),
  ]);
  const answers = must(answersRes, "load the MD's answers") as { response: string }[];
  const open = must(openRes, "load open follow-ups") as Pick<Task, "owner" | "due_date" | "status">[];
  const briefs = must(briefsRes, "load briefs") as { brief_date: string; sent_at: string | null }[];

  const overdue = open.filter((t) => t.due_date && t.due_date < today);
  const byOwner = new Map<string, number>();
  for (const t of overdue) byOwner.set(t.owner || "Unassigned", (byOwner.get(t.owner || "Unassigned") ?? 0) + 1);
  const owners = [...byOwner.entries()].sort((a, b) => b[1] - a[1]);

  const sent = briefs.filter((b) => b.sent_at);
  const onTime = sent.filter((b) => localTime(b.sent_at) < ON_TIME_BY && todayLocal(new Date(b.sent_at!)) <= b.brief_date);
  const count = (r: string) => answers.filter((a) => a.response === r).length;
  const isThisWeek = start === mondayOf(today);

  return (
    <main>
      <AppHeader
        back={{ href: "/ea/more", label: "More" }}
        title="Weekly view"
        summary={`${shortDate(start)} – ${shortDate(addDays(start, 6))}`}
      />

      <div className="week-nav">
        <Link className="btn ghost small" href={`/ea/week?start=${addDays(start, -7)}`}>
          <Icon name="chevronLeft" size="sm" />
          Earlier
        </Link>
        <b className="tnum">
          {shortDate(start)} – {shortDate(addDays(start, 6))}
        </b>
        {isThisWeek ? (
          <span className="week-nav-spacer" />
        ) : (
          <Link className="btn ghost small" href={`/ea/week?start=${addDays(start, 7)}`}>
            Later
            <Icon name="chevronRight" size="sm" />
          </Link>
        )}
      </div>

      <div className="stats">
        <div className="stat">
          <div className="n tnum">{(decisionsRes.count ?? 0) + answers.length}</div>
          <div className="l">
            Decisions made
            <br />
            {decisionsRes.count ?? 0} logged · {answers.length} answered in the app
          </div>
        </div>
        <div className="stat">
          <div className="n tnum">
            {onTime.length}/{sent.length}
          </div>
          <div className="l">Briefs sent on time (before {ON_TIME_BY})</div>
        </div>
        <div className="stat">
          <div className="n tnum">{closedRes.count ?? 0}</div>
          <div className="l">Follow-ups closed · {openedRes.count ?? 0} new this week</div>
        </div>
        <div className="stat">
          <div className="n tnum">{open.length}</div>
          <div className="l">Open now · {overdue.length} overdue</div>
        </div>
      </div>

      {answers.length > 0 && (
        <Group label="The MD's answers">
          <div className="row">
            <span className="status-line approve tnum">
              <Icon name="check" size="sm" />
              {count("approve")} approved
            </span>
            <span className="status-line discuss tnum">
              <Icon name="message" size="sm" />
              {count("discuss")} discuss
            </span>
            <span className="status-line delegate tnum">
              <Icon name="forward" size="sm" />
              {count("delegate")} delegated
            </span>
          </div>
        </Group>
      )}

      <Group label="Overdue by owner (now)">
        {owners.length === 0 ? (
          <p className="empty">Nothing overdue.</p>
        ) : (
          owners.map(([name, n]) => (
            <div className="item split-row" key={name}>
              <span>
                {name === "Unassigned" ? name : <Link href={`/ea/followups?show=open&owner=${encodeURIComponent(name)}`}>{name}</Link>}
              </span>
              <span className="overdue tnum">{n}</span>
            </div>
          ))
        )}
      </Group>

      <Group label="Briefs this week">
        {Array.from({ length: 7 }, (_, i) => addDays(start, i))
          .filter((d) => d <= today)
          .map((d) => {
            const b = briefs.find((x) => x.brief_date === d);
            const time = b?.sent_at ? localTime(b.sent_at) : null;
            return (
              <div className="item split-row" key={d}>
                <Link href={`/ea/history?date=${d}`}>{shortDate(d)}</Link>
                {time ? (
                  <span className={`tnum ${time < ON_TIME_BY ? "st-ok" : "overdue"}`}>Sent {time}</span>
                ) : (
                  <span className="hint">Not sent</span>
                )}
              </div>
            );
          })}
      </Group>
    </main>
  );
}

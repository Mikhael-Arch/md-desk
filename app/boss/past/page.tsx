import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { addDays, isIsoDate, pastDayLabel, shortDateYear, todayLocal } from "@/lib/dates";
import { answerText, itemTime } from "@/lib/data";
import AppHeader from "@/components/AppHeader";
import Icon from "@/components/Icon";
import { ANSWER_ICON } from "@/components/DayView";
import { listPastDays, PAST_DAYS_PAGE, searchPastDays, type DayCard } from "@/lib/pastdays";

export const dynamic = "force-dynamic";

function DayHead({ date, today }: { date: string; today: string }) {
  return (
    <Link href={`/boss/past/${date}`} className="row-link day-link">
      <span className="row-text">
        <span className="title">{pastDayLabel(date, today)}</span>
      </span>
      <Icon name="chevronRight" className="chev" />
    </Link>
  );
}

function AnswerLines({ items }: { items: DayCard["items"] }) {
  return (
    <ul className="day-lines">
      {items.map((i) => (
        <li key={i.id}>
          {i.kind === "decision" && i.response ? (
            <span className={`status-line ${i.response}`}>
              <Icon name={ANSWER_ICON[i.response]} size="xs" />
            </span>
          ) : null}
          <span>
            {i.kind === "decision" && i.response ? <b>{answerText(i)}: </b> : null}
            {i.title}
            {i.response_note && <span className="md-note-inline"> “{i.response_note}”</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Card({ day, today }: { day: DayCard; today: string }) {
  const answered = day.items.filter((i) => i.kind === "decision" && i.response);
  const unanswered = day.items.filter((i) => i.kind === "decision" && !i.response).length;
  const meetings = day.items.filter((i) => i.kind === "meeting");
  return (
    <section className="section">
      <div className="group day-card">
        <DayHead date={day.date} today={today} />
        {(answered.length > 0 || unanswered > 0 || meetings.length > 0) && (
          <div className="stack">
            {answered.length > 0 && <AnswerLines items={answered} />}
            {unanswered > 0 && (
              <p className="hint">
                {unanswered} decision{unanswered === 1 ? "" : "s"} not answered
              </p>
            )}
            {meetings.length > 0 && (
              <ul className="day-lines meetings">
                {meetings.map((i) => (
                  <li key={i.id}>
                    <span className="time">{itemTime(i) || "–"}</span>
                    <span>{i.title}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="row">
          {day.closed.length > 0 ? (
            <Link className="btn quiet small" href={`/boss/past/${day.date}#closed`}>
              <Icon name="check" size="sm" />
              {day.closed.length} follow-up{day.closed.length === 1 ? "" : "s"} closed
            </Link>
          ) : (
            <span className="hint">No follow-ups closed</span>
          )}
          {day.summarySent && (
            <Link className="btn quiet small" href={`/boss/summary?date=${day.date}`}>
              <Icon name="note" size="sm" />
              End-of-day summary
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

export default async function PastDaysPage({ searchParams }: { searchParams: Promise<{ before?: string; q?: string }> }) {
  const me = await requireRole("boss", "ea", "co_ea");
  const sp = await searchParams;
  const today = todayLocal();
  const query = (typeof sp.q === "string" ? sp.q : "").slice(0, 100).trim(); // ?q=a&q=b gives an array
  const back = me.role === "boss" ? "/boss" : "/ea/history";

  const header = (
    <>
      <AppHeader
        md={me.role === "boss"}
        back={me.role === "boss" ? undefined : { href: back, label: "Back" }}
        title="Past days"
        summary="Your answers, meetings and summaries, read-only"
      />
      <form action="/boss/past" className="search-row" role="search">
        <input name="q" defaultValue={query} placeholder="Search past plans" aria-label="Search past plans" maxLength={100} enterKeyHint="search" />
        <button className="btn ghost" type="submit">
          <Icon name="search" size="sm" />
          Search
        </button>
      </form>
    </>
  );

  if (query) {
    const hits = await searchPastDays(query, { today });
    return (
      <main>
        {header}
        <p className="hint section">
          {hits.length === 0 ? "Nothing found for " : "Results for "}“{query}”. <Link href="/boss/past">Clear search</Link>
        </p>
        {hits.map((h) => (
          <section className="section" key={h.date}>
            <div className="group day-card">
              <DayHead date={h.date} today={today} />
              <AnswerLines items={h.items} />
            </div>
          </section>
        ))}
      </main>
    );
  }

  const before = isIsoDate(sp.before) && sp.before < today ? sp.before : today;
  const { days, from, hasOlder } = await listPastDays({ before, today });
  return (
    <main>
      {header}
      {before !== today && (
        <p className="hint section">
          Showing {shortDateYear(from, today)} to {shortDateYear(addDays(before, -1), today)}. <Link href="/boss/past">Back to the latest</Link>
        </p>
      )}
      {days.length === 0 && (
        <section className="empty-card section">
          <p className="empty">
            {before === today ? `No plans were sent in the last ${PAST_DAYS_PAGE} days.` : "No plans were sent in these days."}
          </p>
        </section>
      )}
      {days.map((d) => (
        <Card key={d.date} day={d} today={today} />
      ))}
      {hasOlder && (
        <Link className="btn ghost wide big" href={`/boss/past?before=${from}`}>
          Load older
        </Link>
      )}
    </main>
  );
}

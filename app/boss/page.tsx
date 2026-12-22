import Link from "next/link";
import SkeletonLink from "@/components/SkeletonLink";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { addDays, clock12, localDateTimeUtc, localMidnightUtc, localTime, parseDay, prettyDate, relativeDate, shortDate, todayLocal } from "@/lib/dates";
import { clip } from "@/lib/ping-text";
import { getBrief, isOverdue, itemTime, knownOwners, sortTasks, STATUS_LABEL, type Task } from "@/lib/data";
import { mdCanSee } from "@/lib/pastdays";
import { MyCalendarLink } from "@/components/CalendarLink";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import { getTimes } from "@/lib/schedule";
import PushSetup from "@/components/PushSetup";
import SignOut from "@/components/SignOut";
import Greeting from "@/components/Greeting";
import LiveItem from "@/components/LiveItem";
import DecisionActions from "./DecisionActions";
import Banner from "@/components/Banner";
import { getBrand } from "@/lib/brand-server";

export const dynamic = "force-dynamic";

export default async function BossPage({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  await requireRole("boss");
  const today = todayLocal();
  const tomorrow = addDays(today, 1);
  const wantTomorrow = parseDay((await searchParams).day) === "tomorrow";
  // Only what the screen shows (15), plus counts: stays fast however many follow-ups pile up.
  const openTasks = () => db().from("tasks").select("id", { count: "exact", head: true }).neq("status", "done").eq("on_md_calendar", true);
  const [todayPlan, tomorrowPlan, tasksRes, totalRes, overdueRes, summaryRes, owners, pingRes, times] = await Promise.all([
    // Only SENT plans reach the MD's screen: today's, and tomorrow's if it was sent the night before.
    getBrief(today, { sentOnly: true }),
    getBrief(tomorrow, { sentOnly: true }),
    db()
      .from("tasks")
      .select("*")
      .neq("status", "done")
      .eq("on_md_calendar", true)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("created_at")
      .limit(15),
    openTasks(),
    openTasks().lt("due_date", today),
    db().from("day_summaries").select("sent_at").eq("summary_date", today).not("sent_at", "is", null).maybeSingle(),
    knownOwners(8, { forMd: true }),
    // A reminder from their EA in the last 2 hours that they haven't answered with "Got it".
    db()
      .from("pings")
      .select("item_kind, item_id, item_title, message, created_at")
      .is("acknowledged_at", null)
      .gte("created_at", new Date(Math.max(Date.now() - 2 * 3600_000, new Date(localMidnightUtc(today)).getTime())).toISOString())
      .order("created_at", { ascending: false })
      .limit(1),
    getTimes(),
  ]);
  const hasTomorrow = !!tomorrowPlan.brief?.sent_at;
  const showTomorrow = wantTomorrow && hasTomorrow;
  const { brief, items } = showTomorrow ? tomorrowPlan : todayPlan;
  const ping = (pingRes.data ?? [])[0] as { item_kind: string; item_id: string; item_title: string; message: string; created_at: string } | undefined;
  const sent = !!brief?.sent_at;
  const shownTasks = sortTasks((must(tasksRes, "load follow-ups") as Task[]).filter(mdCanSee)); // internal ones stay with the EAs
  const totalOpen = totalRes.count ?? shownTasks.length;
  const overdueCount = overdueRes.count ?? 0;
  const summarySent = !!must(summaryRes, "load the summary");
  const decisions = items.filter((i) => i.kind === "decision");
  const meetings = items.filter((i) => i.kind === "meeting");
  const fyis = items.filter((i) => i.kind === "fyi");
  const waiting = decisions.filter((i) => !i.response).length;
  const dayWord = showTomorrow ? "tomorrow" : "today";
  const firstMeeting = meetings.find((m) => m.start_time) ?? meetings[0];
  // "7:00am": the automatic send time, while it is still ahead.
  const autoAhead = localDateTimeUtc(today, times.autoSend).getTime() > Date.now();
  const summary = !sent
    ? "Plan not sent yet"
    : [
        waiting > 0 ? `${waiting} decision${waiting === 1 ? " needs" : "s need"} you` : decisions.length ? "All decisions answered" : "No decisions",
        firstMeeting ? `First meeting ${firstMeeting.start_time ? clock12(firstMeeting.start_time) : itemTime(firstMeeting)}` : "No meetings",
      ].join(" · ");

  const MD_ADDRESS = (await getBrand()).mdAddress;

  return (
    <main>
      <AppHeader
        md
        date={showTomorrow ? `Tomorrow · ${shortDate(tomorrow)}` : prettyDate(today)}
        title={<Greeting name={MD_ADDRESS} />}
        summary={summary}
      >
        {hasTomorrow && (
          <nav className="segmented day-switch" aria-label="Which day">
            <SkeletonLink href="/boss" className={!showTomorrow ? "active" : ""} aria-current={!showTomorrow ? "page" : undefined}>
              Today
            </SkeletonLink>
            <SkeletonLink href="/boss?day=tomorrow" className={showTomorrow ? "active" : ""} aria-current={showTomorrow ? "page" : undefined}>
              Tomorrow · {shortDate(tomorrow)}
            </SkeletonLink>
          </nav>
        )}
      </AppHeader>
      <PushSetup />

      {!showTomorrow && ping && (
        <Link href={`/boss/item/${ping.item_kind}/${ping.item_id}`} className="banner link-banner ping-banner">
          <Icon name="bell" />
          <span className="banner-body">
            <b>{ping.message}</b>
            <span className="hint">
              {clip(ping.item_title, 60)} · {localTime(ping.created_at)}. Tap to open
            </span>
          </span>
          <Icon name="chevronRight" className="chev" />
        </Link>
      )}
      {!showTomorrow && summarySent && (
        <Link href={`/boss/summary?date=${today}`} className="banner link-banner">
          <Icon name="note" />
          <span className="banner-body">Today&apos;s end-of-day summary is ready. Tap to read</span>
          <Icon name="chevronRight" className="chev" />
        </Link>
      )}
      {!showTomorrow && hasTomorrow && (
        <Link href="/boss?day=tomorrow" className="banner link-banner">
          <Icon name="calendar" />
          <span className="banner-body">Tomorrow&apos;s plan is ready. Tap to read</span>
          <Icon name="chevronRight" className="chev" />
        </Link>
      )}

      {!sent && (
        <div className="empty-card section">
          <p className="empty">
            {autoAhead
              ? `Today's plan will be here by ${clock12(times.autoSend).replace(" ", "")}.`
              : "Today's plan hasn't been sent yet. You'll get a notification when it's ready."}
          </p>
        </div>
      )}
      {sent && brief?.note && (
        <Banner icon="note" tone="note" as="div">
          {brief.note}
        </Banner>
      )}

      {sent && (
        <section className="section sec-decision">
          <h2 className="group-label">Needs your decision</h2>
          {decisions.length === 0 && (
            <div className="empty-card">
              <p className="empty">No decisions waiting, {MD_ADDRESS}.</p>
            </div>
          )}
          {decisions.map((i) => (
            <LiveItem className="item decision-card" key={i.id} oid={i.id} title={i.title} sig={`${i.version ?? 1}:${i.response ?? ""}:${i.updated_at ?? ""}`}>
              {itemTime(i) && <div className="meta tnum">{itemTime(i)}</div>}
              <div className="title">{i.title}</div>
              {i.detail && <div className="detail">{i.detail}</div>}
              <DecisionActions
                id={i.id}
                title={i.title}
                owners={owners}
                answer={i.response ? { response: i.response, delegateTo: i.delegate_to, note: i.response_note } : null}
                at={i.responded_at}
              />
            </LiveItem>
          ))}
        </section>
      )}

      {sent && (
        <Group label="Meetings" className="sec-meeting">
          {meetings.length === 0 && <p className="empty">No meetings {dayWord}.</p>}
          {meetings.map((i) => (
            <LiveItem className="item timed" key={i.id} oid={i.id} title={i.title} sig={`${i.version ?? 1}:${i.response ?? ""}:${i.updated_at ?? ""}`}>
              <div className={`time${i.start_time || i.time_label ? "" : " none"}`}>{i.start_time ? clock12(i.start_time) : i.time_label || "–"}</div>
              <div className="title">{i.title}</div>
              {i.start_time && i.time_label && <div className="meta">{i.time_label}</div>}
              {i.moved_at && i.original_start_time && i.original_start_time !== i.start_time && (
                <div className="meta st-discuss">Moved from {clock12(i.original_start_time)}</div>
              )}
              {i.location && (
                <div className="meta loc">
                  <Icon name="pin" size="xs" />
                  <span>{i.location}</span>
                </div>
              )}
              {i.detail && <div className="detail">{i.detail}</div>}
              <div className="item-actions">
                <Link className="btn ghost small cal-one" href={`/boss/item/meeting/${i.id}`}>
                  <Icon name="clock" size="sm" />
                  Change time
                </Link>
                {i.start_time && (
                  <a className="btn quiet small cal-one" href={`/api/calendar/item?kind=meeting&id=${i.id}`}>
                    <Icon name="calendarPlus" size="sm" />
                    Add to calendar
                  </a>
                )}
              </div>
            </LiveItem>
          ))}
        </Group>
      )}

      {sent && fyis.length > 0 && (
        <Group label="For your information" className="sec-fyi">
          {fyis.map((i) => (
            <LiveItem className="item" key={i.id} oid={i.id} title={i.title} sig={`${i.version ?? 1}:${i.response ?? ""}:${i.updated_at ?? ""}`}>
              <div className="title">{i.title}</div>
              {i.detail && <div className="detail">{i.detail}</div>}
            </LiveItem>
          ))}
        </Group>
      )}

      {!showTomorrow && (
        <Group
          label="Open follow-ups"
          action={overdueCount > 0 ? <span className="pill high tnum">{overdueCount} overdue</span> : undefined}
          note={totalOpen > shownTasks.length ? `…and ${totalOpen - shownTasks.length} more.` : undefined}
        >
          {shownTasks.length === 0 && <p className="empty">Nothing outstanding.</p>}
          {shownTasks.map((t) => (
            <Link className="row-link item" key={t.id} href={`/boss/item/followup/${t.id}`}>
              <span className="row-text">
                <span className="title">{t.title}</span>
                <span className="meta">
                  <span>{t.owner ?? "Unassigned"}</span>
                  {t.status !== "open" && <span>{STATUS_LABEL[t.status]}</span>}
                  {t.due_date && <span className={isOverdue(t, today) ? "overdue" : ""}>due {relativeDate(t.due_date, today)}</span>}
                </span>
              </span>
              <Icon name="chevronRight" className="chev" />
            </Link>
          ))}
        </Group>
      )}

      {sent && brief?.sent_at && <p className="hint center section">Plan sent at {localTime(brief.sent_at)}.</p>}
      <Group label="Your calendar" className="cal-card">
        <div className="stack">
          <p className="hint">Meetings and follow-ups appear in your phone&apos;s calendar, with reminders. Set it up once.</p>
          <MyCalendarLink />
        </div>
      </Group>
      <footer className="foot">
        <SignOut />
      </footer>
    </main>
  );
}

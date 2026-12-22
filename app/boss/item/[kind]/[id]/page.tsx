import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { clock12, localMidnightUtc, localTime, prettyDate, todayLocal } from "@/lib/dates";
import { whenLabel } from "@/lib/reschedule";
import MdItemActions from "../../MdItemActions";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import Banner from "@/components/Banner";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type View = {
  kind: "meeting" | "followup";
  id: string;
  title: string;
  detail: string | null;
  location: string | null;
  owner: string | null;
  date: string | null;
  time: string | null;
  timeWords: string | null;
  movedFrom: string | null;
  past: boolean;
  done: boolean;
};

/** Only what the MD can see on their own screens: meetings from sent plans, and follow-ups on their calendar. */
async function load(kind: string, id: string, today: string): Promise<View | null> {
  if (!UUID.test(id)) return null;
  if (kind === "meeting") {
    const { data: it } = await db().from("brief_items").select("*").eq("id", id).maybeSingle();
    if (!it || it.kind !== "meeting") return null;
    const { data: br } = await db().from("briefs").select("brief_date, sent_at").eq("id", it.brief_id).maybeSingle();
    if (!br?.sent_at) return null;
    const time = it.start_time?.slice(0, 5) ?? null;
    const orig = it.original_start_time?.slice(0, 5) ?? null;
    return {
      kind,
      id,
      title: it.title,
      detail: it.detail,
      location: it.location,
      owner: null,
      date: br.brief_date,
      time,
      timeWords: it.time_label,
      movedFrom: it.moved_at ? (orig && orig !== time ? clock12(orig) : it.original_time_label) : null,
      past: br.brief_date < today,
      done: false,
    };
  }
  if (kind === "followup") {
    const { data: t } = await db().from("tasks").select("*").eq("id", id).maybeSingle();
    if (!t || t.on_md_calendar === false) return null;
    const time = t.due_time?.slice(0, 5) ?? null;
    const origTime = t.original_due_time?.slice(0, 5) ?? null;
    const moved = t.moved_at && t.original_due_date && (t.original_due_date !== t.due_date || origTime !== time);
    return {
      kind,
      id,
      title: t.title,
      detail: t.detail,
      location: null,
      owner: t.owner,
      date: t.due_date,
      time,
      timeWords: null,
      movedFrom: moved ? whenLabel(t.original_due_date, origTime, today) : null,
      past: !!t.due_date && t.due_date < today,
      done: t.status === "done",
    };
  }
  return null;
}

export default async function MdItemPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  await requireRole("boss");
  const { kind, id } = await params;
  const today = todayLocal();
  const v = await load(kind, id, today);

  if (!v)
    return (
      <main>
        <AppHeader md back={{ href: "/boss", label: "Today" }} title="Not on your plan" />
        <Banner icon="alert" tone="readonly">
          This item isn&apos;t on your plan any more. Your EA may have removed it.
        </Banner>
        <Link className="btn wide big" href="/boss">
          Back to today&apos;s plan
        </Link>
      </main>
    );

  const { data: pingRows } = await db()
    .from("pings")
    .select("message, created_at, acknowledged_at")
    .eq("item_id", v.id)
    .gte("created_at", localMidnightUtc(today))
    .order("created_at", { ascending: false })
    .limit(1);
  const ping = (pingRows ?? [])[0] as { message: string; created_at: string; acknowledged_at: string | null } | undefined;
  const when = v.date ? whenLabel(v.date, v.time, today) : "";
  const canChange = !v.past && !v.done && (v.kind === "followup" || !!v.date);
  const calendarHref = v.kind === "meeting" || v.date ? `/api/calendar/item?kind=${v.kind}&id=${v.id}` : null;

  return (
    <main>
      <AppHeader
        md
        back={{ href: "/boss", label: "Today" }}
        date={v.date && v.date !== today ? prettyDate(v.date) : undefined}
        title={v.kind === "meeting" ? "Meeting" : "Follow-up"}
        summary={when || v.timeWords ? `${v.kind === "followup" ? "Due " : ""}${v.time ? when : v.timeWords ?? when}` : undefined}
      />

      {ping && !ping.acknowledged_at && (
        <Banner icon="bell" className="ping-banner" as="div" role="status">
          <span className="hint">From your EA at {localTime(ping.created_at)}</span>
          <b>{ping.message}</b>
        </Banner>
      )}

      <Group className="md-item">
        <div className="item">
          {(when || v.timeWords) && (
            <div className="time big-time">
              {v.kind === "followup" ? "Due " : ""}
              {v.time ? when : v.timeWords ?? when}
            </div>
          )}
          {v.movedFrom && <div className="meta st-discuss">Moved from {v.movedFrom}</div>}
          <div className="title">{v.title}</div>
          {v.location && (
            <div className="meta loc">
              <Icon name="pin" size="xs" />
              <span>{v.location}</span>
            </div>
          )}
          {v.owner && <div className="meta">{v.owner}</div>}
          {v.detail && <div className="detail">{v.detail}</div>}
        </div>
      </Group>

      {v.past ? (
        <Banner icon="history" tone="readonly">
          This was on a day that has passed, so it can&apos;t be changed here. Please ask your EA.
        </Banner>
      ) : v.done ? (
        <Banner icon="circleCheck" tone="ok">
          This follow-up is done.
        </Banner>
      ) : (
        <MdItemActions item={{ kind: v.kind, id: v.id, date: v.date, time: v.time }} title={v.title} canChange={canChange} calendarHref={calendarHref} />
      )}
    </main>
  );
}

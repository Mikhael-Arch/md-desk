import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { isIsoDate, pastDayLabel, prettyDate, todayLocal } from "@/lib/dates";
import { getDay } from "@/lib/pastdays";
import DayView from "@/components/DayView";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

// One past day, read-only, exactly as the MD sees it. The EA can open it too.
export default async function PastDayPage({ params }: { params: Promise<{ date: string }> }) {
  const me = await requireRole("boss", "ea", "co_ea");
  const { date } = await params;
  const today = todayLocal();
  if (isIsoDate(date) && date === today) redirect(me.role === "boss" ? "/boss" : "/ea");
  const day = isIsoDate(date) ? await getDay(date, "boss", { today }) : null;

  return (
    <main>
      <AppHeader
        md={me.role === "boss"}
        back={{ href: "/boss/past", label: "Past days" }}
        date={day ? prettyDate(date) : undefined}
        title={day ? pastDayLabel(date, today) : "Past day"}
      />
      {day ? (
        <DayView day={day} viewer="boss" />
      ) : (
        <Group label="Past day">
          <div className="stack">
            <p className="empty">There&apos;s no sent plan for this day.</p>
            <Link className="btn ghost wide" href="/boss/past">
              See all past days
            </Link>
          </div>
        </Group>
      )}
    </main>
  );
}

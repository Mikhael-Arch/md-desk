import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import { getRole } from "@/lib/auth";
import { redirect } from "next/navigation";
import { db, must } from "@/lib/db";
import { isIsoDate, prettyDate, todayLocal } from "@/lib/dates";

export const dynamic = "force-dynamic";

// The MD's end-of-day summary page. The EA can open it too, to see exactly what they see.
export default async function BossSummaryPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const role = await getRole();
  if (!role) redirect("/login");
  const raw = (await searchParams).date;
  const date = isIsoDate(raw) ? raw : todayLocal();
  let q = db().from("day_summaries").select("*").eq("summary_date", date);
  if (role !== "ea") q = q.not("sent_at", "is", null); // only the lead EA sees unsent drafts
  const summary = must(await q.maybeSingle(), "load the summary") as { body: string } | null;

  return (
    <main>
      <AppHeader
        md={role === "boss"}
        back={{ href: role !== "boss" ? "/ea/summary" : date < todayLocal() ? `/boss/past/${date}` : "/boss", label: "Back" }}
        date={prettyDate(date)}
        title="End of day"
      />
      <Group label="Summary">
        {summary ? <div className="summary-text">{summary.body}</div> : <p className="empty">No summary for this day yet.</p>}
      </Group>
    </main>
  );
}

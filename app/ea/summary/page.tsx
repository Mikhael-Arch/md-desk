import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { localTime, prettyDate, todayLocal } from "@/lib/dates";
import SubmitButton from "@/components/SubmitButton";
import ActionForm from "@/components/ActionForm";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import Banner from "@/components/Banner";

export const dynamic = "force-dynamic";

export default async function SummaryPage({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  await requireRole("ea");
  const { sent } = await searchParams;
  const today = todayLocal();
  const summary = must(
    await db().from("day_summaries").select("*").eq("summary_date", today).maybeSingle(),
    "load the summary"
  ) as { body: string; sent_at: string | null; updated_at: string } | null;

  return (
    <main>
      <AppHeader
        back={{ href: "/ea/more", label: "More" }}
        date={prettyDate(today)}
        title="End-of-day summary"
        summary={summary?.sent_at ? `Sent to the MD at ${localTime(summary.sent_at)}` : summary ? "Ready to check and send" : "Not written yet"}
      />

      {sent && (
        <Banner icon="circleCheck" tone="ok">
          Sent to the MD, who has been notified.
        </Banner>
      )}

      <Group>
        <div className="stack">
          <p className="hint">
            Writes a short summary from today&apos;s follow-ups, decisions and the MD&apos;s answers: what was done, what is
            still pending, and what&apos;s due tomorrow. You can edit it before sending.
          </p>
          <ActionForm op="prepareSummary" target="summary">
            <SubmitButton className="btn ghost wide" pendingText="Writing…">
              {summary ? "Re-write from latest data" : "Prepare today's summary"}
            </SubmitButton>
          </ActionForm>
        </div>
      </Group>

      {summary && (
        <Group
          label={
            <>
              Summary
              {summary.sent_at && (
                <span className="status-line approve tnum">
                  <Icon name="check" size="xs" />
                  Sent {localTime(summary.sent_at)}
                </span>
              )}
            </>
          }
          note={
            <>
              The MD sees it on <Link href={`/boss/summary?date=${today}`}>their summary page</Link> (opens when they tap the
              notification).
            </>
          }
        >
          <ActionForm op="saveSummary" target="summary" className="stack" reset={false} key={summary.updated_at}>
            <textarea name="body" defaultValue={summary.body} className="tall" aria-label="Summary text" maxLength={8000} />
            <div className="grid2">
              <SubmitButton className="btn ghost" name="intent" value="save">Save edits</SubmitButton>
              <SubmitButton className="btn" name="intent" value="send" pendingText="Sending…">
                {summary.sent_at ? "Re-send to MD" : "Send to MD"}
              </SubmitButton>
            </div>
          </ActionForm>
        </Group>
      )}
    </main>
  );
}

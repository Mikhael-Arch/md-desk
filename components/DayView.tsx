import Link from "next/link";
import { localTime } from "@/lib/dates";
import { answerText, itemTime, type BriefItem } from "@/lib/data";
import type { FullDay, Viewer } from "@/lib/pastdays";
import Group from "./Group";
import Icon, { type IconName } from "./Icon";
import Banner from "./Banner";

export const ANSWER_ICON: Record<string, IconName> = { approve: "check", discuss: "message", delegate: "forward" };

/** "Approved" / "Discussed" / "Delegated to Chris" in its status colour, with its icon. */
export function AnswerLine({ i }: { i: BriefItem }) {
  if (!i.response) return <span className="hint">No answer was given.</span>;
  return (
    <span className={`status-line ${i.response}`}>
      <Icon name={ANSWER_ICON[i.response]} size="sm" />
      {answerText(i)}
      {i.responded_at && <span className="hint tnum"> {localTime(i.responded_at)}</span>}
    </span>
  );
}

/**
 * One whole day, read-only. Shared by the MD's Past days and the EA's History, so both see the same thing.
 * `viewer="boss"` must only ever be given data from getDay(..., "boss").
 */
export default function DayView({ day, viewer, extra }: { day: FullDay; viewer: Viewer; extra?: React.ReactNode }) {
  const decisions = day.items.filter((i) => i.kind === "decision");
  const meetings = day.items.filter((i) => i.kind === "meeting");
  const fyis = day.items.filter((i) => i.kind === "fyi");

  return (
    <>
      {viewer === "boss" && (
        <Banner icon="history" tone="readonly">
          This day has passed, so it can&apos;t be changed here. To change anything, please ask your EA.
        </Banner>
      )}
      {day.brief?.note && (
        <Banner icon="note" tone="note" as="div">
          {day.brief.note}
        </Banner>
      )}

      {decisions.length > 0 && (
        <Group label="Decisions" className="sec-decision">
          {decisions.map((i) => (
            <div className="item" key={i.id}>
              <div className="title">{i.title}</div>
              {i.detail && <div className="detail">{i.detail}</div>}
              <div className="answered">
                <AnswerLine i={i} />
                {i.response_note && <p className="md-note">“{i.response_note}”</p>}
              </div>
            </div>
          ))}
        </Group>
      )}

      {meetings.length > 0 && (
        <Group label="Meetings">
          {meetings.map((i) => (
            <div className="item timed" key={i.id}>
              <div className={`time${itemTime(i) ? "" : " none"}`}>{itemTime(i) || "–"}</div>
              <div className="title">{i.title}</div>
              {i.detail && <div className="detail">{i.detail}</div>}
            </div>
          ))}
        </Group>
      )}

      {fyis.length > 0 && (
        <Group label="For your information">
          {fyis.map((i) => (
            <div className="item" key={i.id}>
              <div className="title">{i.title}</div>
              {i.detail && <div className="detail">{i.detail}</div>}
            </div>
          ))}
        </Group>
      )}

      {day.items.length === 0 && (
        <Group label="The plan">
          <p className="empty">Nothing was on the plan that day.</p>
        </Group>
      )}

      {day.decisions.length > 0 && (
        <Group label="Decisions recorded">
          {day.decisions.map((d) => (
            <div className="item" key={d.id}>
              <div className="title">{d.decision}</div>
              {d.owner && <div className="meta">{d.owner}</div>}
              {d.context && <div className="detail">{d.context}</div>}
            </div>
          ))}
        </Group>
      )}

      <Group label={`Follow-ups closed that day (${day.closed.length})`} id="closed">
        {day.closed.length === 0 && <p className="empty">None.</p>}
        {day.closed.map((t) => (
          <div className="item timed" key={t.id}>
            <div className="time st-ok">{t.done_at ? localTime(t.done_at) : <Icon name="check" size="sm" label="Done" />}</div>
            <div className="title">{t.title}</div>
            <div className="meta">
              <span className="with-icon st-ok">
                <Icon name="check" size="xs" />
                Done
              </span>
              <span>{t.owner ?? "Unassigned"}</span>
            </div>
          </div>
        ))}
      </Group>

      {day.summary && (
        <Group label="End-of-day summary" id="summary">
          <div className="summary-text">{day.summary.body}</div>
        </Group>
      )}

      {extra}
      {viewer === "boss" && (
        <p className="center">
          <Link href="/boss/past" className="btn quiet">
            <Icon name="chevronLeft" size="sm" />
            All past days
          </Link>
        </p>
      )}
    </>
  );
}

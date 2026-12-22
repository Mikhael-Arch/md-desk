"use client";
import { useEffect, useState } from "react";
import ActionForm from "./ActionForm";
import SubmitButton from "./SubmitButton";
import { clock12 } from "@/lib/dates";
import { localParts, parseTarget, quickDateOptions, quickTimeOptions, whenLabel } from "@/lib/reschedule";
import { parseClock } from "@/lib/dates";

export type PickerItem = { kind: "meeting" | "followup"; id: string; date: string | null; time: string | null };

/** The current time, ticking every 20 seconds; null until the page is running in the browser (avoids a server/phone mismatch). */
export function useNow(everyMs = 20_000): Date | null {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/**
 * "Change time": +15 / +30 / +45 / +1 hour, each showing the time it gives, a "Pick exact time" box and an optional note.
 * Used by the MD (big buttons) and by both EAs. The change applies as soon as a button is tapped.
 */
/** "3:00 pm" / "Tue 22 Dec" for the time a Change time form asks for (shown while it waits to be sent). */
export function targetWords(fd: FormData, today: string): string {
  const t = parseTarget(String(fd.get("to") || ""));
  if (t) return whenLabel(t.date, t.time, today);
  const d = String(fd.get("to_date") || "");
  const time = parseClock(String(fd.get("to_time") || "").replace(/^(\d{2}:\d{2}):\d{2}$/, "$1"));
  return d ? whenLabel(d, time, today) : "a new time";
}

export default function TimePicker({
  item,
  op,
  title,
  big = false,
  onDone,
}: {
  item: PickerItem;
  /** The MD's or an EA's "Change time" (the outbox sends it now, or when the connection is back). */
  op: "mdMoveItem" | "eaMoveItem";
  title?: string;
  big?: boolean;
  onDone?: (message: string, queued: boolean) => void;
}) {
  const now = useNow();
  if (!now) return <p className="hint">One moment…</p>;
  const today = localParts(now).date;
  const allDay = item.kind === "followup" && !item.time;
  const quick = allDay
    ? { base: "scheduled" as const, options: quickDateOptions(item, now), leftOut: 0 }
    : quickTimeOptions({ date: item.date ?? today, time: item.time }, now, { sameDayOnly: item.kind === "meeting" });

  return (
    <ActionForm
      op={op}
      className="stack picker"
      reset={false}
      quiet={!!onDone}
      target={item.id}
      // Conflicts: the time this screen showed when the change was made.
      base={{ values: { date: item.date ?? "", time: item.time ?? "" } }}
      label={(fd) => `Change time${title ? `: ${title}` : ""} to ${targetWords(fd, today)}`}
      effect={(fd) => ({ note: `Moving to ${targetWords(fd, today)}` })}
      onSuccess={(r) => {
        const queued = !!(r && r.ok && r.queued);
        onDone?.(queued ? "The time will change when you're back online." : (r && r.ok && r.message) || "Moved", queued);
      }}
    >
      <input type="hidden" name="kind" value={item.kind} />
      <input type="hidden" name="id" value={item.id} />
      <input
        name="note"
        maxLength={200}
        placeholder="Short note (optional), e.g. “Still with the bank”"
        aria-label="Note (optional)"
        // Enter would "tap" the first time button; the time must always be a deliberate choice.
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      />
      {item.time && quick.base === "now" && !allDay && (
        <p className="hint">{clock12(item.time)} has passed, so these are counted from now.</p>
      )}
      <div className={`quick-times ${big ? "big" : ""}`}>
        {quick.options.map((o) => (
          <SubmitButton key={o.value} name="to" value={o.value} className={`btn ghost ${big ? "big" : ""} quick`} pendingText="Moving…">
            {o.label}
          </SubmitButton>
        ))}
      </div>
      {quick.leftOut > 0 && (
        <p className="hint">
          {quick.options.length ? "Later choices" : "These choices"} would be after midnight. A meeting can only move within its own day.
        </p>
      )}
      <details className="exact">
        <summary className={`btn quiet wide ${big ? "big" : ""}`}>Pick exact time</summary>
        <div className="stack">
          {item.kind === "meeting" ? (
            <input type="hidden" name="to_date" value={item.date ?? today} />
          ) : (
            <label className="field">
              <span className="field-label">Day</span>
              <input type="date" name="to_date" defaultValue={today} min={today} aria-label="New date" />
            </label>
          )}
          <label className="field">
            <span className="field-label">{allDay ? "Time (optional)" : "Time"}</span>
            <input type="time" name="to_time" defaultValue={item.time ?? ""} step={300} aria-label="New time" />
          </label>
          <SubmitButton className={`btn wide ${big ? "big" : ""}`} pendingText="Moving…">
            Move to this time
          </SubmitButton>
        </div>
      </details>
    </ActionForm>
  );
}

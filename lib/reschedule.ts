// "Change time" choices, worked out in the office's time zone (lib/dates.ts handles daylight saving).
// Plain functions with no server code, so the MD's and EAs' screens can show the resulting times live.
import { addDays, clock12, isIsoDate, localMoment as momentInZone, localParts as partsInZone, shortDate } from "./dates";

const MIN = 60_000;

/** The quick choices, in minutes. */
export const QUICK_STEPS_MIN = [15, 30, 45, 60] as const;
/** Quick choices for an all-day follow-up, in days. */
export const QUICK_DAY_STEPS = [1, 2, 7] as const;

/** Local date (YYYY-MM-DD) and time ("HH:MM") of a moment. */
export function localParts(d: Date): { date: string; time: string } {
  return partsInZone(d);
}

/** A local date + "HH:MM" as a real moment. */
export function localMoment(date: string, time: string): Date {
  return momentInZone(date, time);
}

/** Round to the nearest 5 minutes (2:17:30 and later → 2:20; before → 2:15). */
export function roundTo5(d: Date): Date {
  const step = 5 * MIN;
  return new Date(Math.round(d.getTime() / step) * step);
}

/** "+15 min", "+1 hour" */
export function stepLabel(min: number): string {
  if (min < 60) return `+${min} min`;
  return min === 60 ? "+1 hour" : `+${min / 60} hours`;
}

/** "+1 day", "+2 days", "+1 week" */
export function dayStepLabel(days: number): string {
  if (days === 7) return "+1 week";
  return days === 1 ? "+1 day" : `+${days} days`;
}

/** "2:15 pm" (today), "12:05 am tomorrow", "Wed 23 Dec, 9:00 am"; without a time: "today", "tomorrow", "Wed 23 Dec". */
export function whenLabel(date: string, time: string | null | undefined, today: string): string {
  const day = date === today ? "" : date === addDays(today, 1) ? "tomorrow" : shortDate(date);
  if (!time) return day || "today";
  const t = clock12(time);
  if (!day) return t;
  return day === "tomorrow" ? `${t} tomorrow` : `${day}, ${t}`;
}

/** Minutes from one local date+time to another (negative = earlier). */
export function minutesBetween(fromDate: string, fromTime: string, toDate: string, toTime: string): number {
  return Math.round((localMoment(toDate, toTime).getTime() - localMoment(fromDate, fromTime).getTime()) / MIN);
}

/** "+45 min", "+1 hr", "+1 hr 15 min", "−30 min"; "" for no change or a day or more. */
export function diffLabel(minutes: number): string {
  if (!minutes || Math.abs(minutes) >= 24 * 60) return "";
  const sign = minutes > 0 ? "+" : "−";
  const m = Math.abs(minutes);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${sign}${h ? `${h} hr` : ""}${h && r ? " " : ""}${r ? `${r} min` : ""}`;
}

export type QuickOption = {
  /** Button text, e.g. "+15 min (2:15 pm)". */
  label: string;
  /** Sent to the server: "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" (all-day). */
  value: string;
  date: string;
  time: string | null;
  /** Just the resulting time, e.g. "2:15 pm". */
  result: string;
};

/**
 * +15 / +30 / +45 / +1 hour, each showing the time it gives.
 * Added to the scheduled time, or to the current time if the scheduled time has passed (or there isn't one).
 * Results are rounded to the nearest 5 minutes. With sameDayOnly (meetings), choices that land on another day are left out.
 */
export function quickTimeOptions(
  item: { date: string; time: string | null | undefined },
  now: Date,
  opts: { sameDayOnly?: boolean } = {}
): { base: "scheduled" | "now"; options: QuickOption[]; leftOut: number } {
  const today = localParts(now).date;
  const scheduled = item.time ? localMoment(item.date, item.time) : null;
  const fromScheduled = !!scheduled && scheduled.getTime() > now.getTime();
  const base = fromScheduled ? scheduled! : now;
  const options: QuickOption[] = [];
  let leftOut = 0;
  for (const step of QUICK_STEPS_MIN) {
    const r = localParts(roundTo5(new Date(base.getTime() + step * MIN)));
    if (opts.sameDayOnly && r.date !== item.date) {
      leftOut++;
      continue;
    }
    const result = whenLabel(r.date, r.time, today);
    options.push({ label: `${stepLabel(step)} (${result})`, value: `${r.date}T${r.time}`, date: r.date, time: r.time, result });
  }
  return { base: fromScheduled ? "scheduled" : "now", options, leftOut };
}

/** For an all-day follow-up: +1 day / +2 days / +1 week, counted from its due date (or today if that has passed). */
export function quickDateOptions(item: { date: string | null | undefined }, now: Date): QuickOption[] {
  const today = localParts(now).date;
  const base = item.date && item.date > today ? item.date : today;
  return QUICK_DAY_STEPS.map((n) => {
    const d = addDays(base, n);
    const result = whenLabel(d, null, today);
    return { label: `${dayStepLabel(n)} (${result === "tomorrow" ? "tomorrow" : result})`, value: d, date: d, time: null, result };
  });
}

/** Read "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD" from a button. Anything else gives null. */
export function parseTarget(v: string | null | undefined): { date: string; time: string | null } | null {
  if (!v) return null;
  const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (!m || !isIsoDate(m[1])) return null;
  if (m[2] === undefined) return { date: m[1], time: null };
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 23 || min > 59) return null;
  return { date: m[1], time: `${m[2]}:${m[3]}` };
}

// Every date and time in MD Desk is in the office's time zone: NEXT_PUBLIC_TIME_ZONE (an IANA name such as
// "Africa/Lagos", "Europe/London" or "America/New_York"; default Africa/Lagos). Daylight saving is handled here,
// in one place: every other file converts between local times and real moments with the helpers below.
export const DEFAULT_TIME_ZONE = "Africa/Lagos";

/** The configured time zone, checked once. A name the runtime doesn't know stops the app with a clear message. */
export function resolveTimeZone(value: string | undefined | null): string {
  const zone = (value ?? "").trim() || DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    throw new Error(`NEXT_PUBLIC_TIME_ZONE "${zone}" is not a time zone name. Use an IANA name such as "Africa/Lagos" or "Europe/London".`);
  }
  return zone;
}

export const TIME_ZONE = resolveTimeZone(process.env.NEXT_PUBLIC_TIME_ZONE);

// Formatters are made once per zone: building one is slow (about 0.5 ms), and lists call these thousands of times.
const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(kind: "day" | "time" | "parts", zone: string): Intl.DateTimeFormat {
  const key = `${kind}|${zone}`;
  let f = formatters.get(key);
  if (!f) {
    f =
      kind === "day"
        ? new Intl.DateTimeFormat("en-CA", { timeZone: zone })
        : kind === "time"
          ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone })
          : new Intl.DateTimeFormat("en-US", {
              timeZone: zone,
              hourCycle: "h23",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            });
    formatters.set(key, f);
  }
  return f;
}

/** The wall-clock reading in a zone at a moment, as if it were UTC (milliseconds). */
function wallClockMs(at: Date, zone: string): number {
  const p: Record<string, number> = {};
  for (const part of fmt("parts", zone).formatToParts(at)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
}

/** How far the zone is ahead of UTC at a moment (milliseconds; negative west of Greenwich). */
export function zoneOffsetMs(at: Date, zone: string = TIME_ZONE): number {
  return wallClockMs(at, zone) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * A local date + "HH:MM" in the zone as a real moment. Daylight saving: a time that is skipped when the clocks
 * go forward moves forward by the gap (02:30 becomes 03:30); a time that happens twice when they go back is the
 * first of the two.
 */
export function localMoment(date: string, hhmm = "00:00", zone: string = TIME_ZONE): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.slice(0, 5).split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const first = wall - zoneOffsetMs(new Date(wall), zone);
  const second = wall - zoneOffsetMs(new Date(first), zone);
  const fits = [first, second].filter((t) => wallClockMs(new Date(t), zone) === wall);
  return new Date(fits.length ? Math.min(...fits) : Math.max(first, second));
}

/** The local date (YYYY-MM-DD) and time ("HH:MM") of a moment in the zone. */
export function localParts(at: Date, zone: string = TIME_ZONE): { date: string; time: string } {
  const iso = new Date(wallClockMs(at, zone)).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** YYYY-MM-DD for a moment in the office's time zone (defaults to now). */
export function todayLocal(at: Date = new Date(), zone: string = TIME_ZONE): string {
  return fmt("day", zone).format(at);
}

/** Add whole days to a YYYY-MM-DD string. */
export function addDays(iso: string, days: number): string {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "Friday 19 December" */
const PRETTY_FMT = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const SHORT_FMT = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function prettyDate(iso: string): string {
  return PRETTY_FMT.format(new Date(iso + "T12:00:00Z"));
}

/** "Fri 19 Dec" */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return SHORT_FMT.format(new Date(iso.slice(0, 10) + "T12:00:00Z"));
}

/** "Today", "Tomorrow", "Yesterday" or "Fri 19 Dec" relative to today (local). */
export function relativeDate(iso: string | null | undefined, today = todayLocal()): string {
  if (!iso) return "";
  if (iso === today) return "today";
  if (iso === addDays(today, 1)) return "tomorrow";
  if (iso === addDays(today, -1)) return "yesterday";
  return shortDate(iso);
}

/** "Fri 19 Dec", plus the year when it isn't the current (local) year: "Fri 19 Dec 2025". */
export function shortDateYear(iso: string, today = todayLocal()): string {
  const s = shortDate(iso);
  return iso.slice(0, 4) === today.slice(0, 4) ? s : `${s} ${iso.slice(0, 4)}`;
}

/** Heading for a past day: "Yesterday · Sat 19 Dec", or just "Fri 18 Dec" for older days. */
export function pastDayLabel(iso: string, today = todayLocal()): string {
  return iso === addDays(today, -1) ? `Yesterday · ${shortDate(iso)}` : shortDateYear(iso, today);
}

/** The UTC moment (ISO string) a local day starts. */
export function localMidnightUtc(date: string, zone: string = TIME_ZONE): string {
  return localMoment(date, "00:00", zone).toISOString();
}

/** True for a real calendar date written as YYYY-MM-DD (rejects 2026-02-30 and friends). */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** "09:42" in local time for a timestamp. */
export function localTime(ts: string | Date | null | undefined, zone: string = TIME_ZONE): string {
  if (!ts) return "";
  return fmt("time", zone).format(new Date(ts));
}

/** "9:42 am" in local time for a timestamp (for messages people read). */
export function localClock(ts: string | Date | null | undefined): string {
  return ts ? clock12(localTime(ts)) : "";
}

/** "Fri 19 Dec, 09:42" in local time. */
export function localDateTime(ts: string | Date | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${shortDate(todayLocal(d))}, ${localTime(d)}`;
}

/**
 * Turn a free-text time label into minutes after midnight, for sorting.
 * Understands "9:00", "09:30", "9.30", "2pm", "2:30 PM", "14:00", "10am - 11am".
 * Returns null when there's no recognisable time (e.g. "After prayer meeting").
 */
export function timeToMinutes(label: string | null | undefined): number | null {
  if (!label) return null;
  const m = label.toLowerCase().match(/(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ampm = m[3]?.replace(/\./g, "");
  if (h > 23 || min > 59) return null;
  if (ampm === "pm" && h < 12) h += 12;
  if (ampm === "am" && h === 12) h = 0;
  // Office hours guess: "2:00" with no am/pm almost always means 2pm.
  if (!ampm && h >= 1 && h <= 6) h += 12;
  return h * 60 + min;
}

/**
 * Read a typed time strictly ("10:30", "10.30", "2pm", "2:30 pm", "14:00") into "HH:MM", or null.
 * Same rules as md_parse_time() in supabase/schema.sql: a bare "10" is too vague, and "2:30" with no am/pm
 * means 2:30 pm (office hours) unless written "02:30".
 */
export function parseClock(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.trim().toLowerCase().match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = (m[3] ?? "").replace(/\./g, "");
  if (!m[2] && !ap) return null;
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
  } else if (h > 23) return null;
  else if (h >= 1 && h <= 6 && !m[1].startsWith("0")) h += 12;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** "14:30" or "14:30:00" → "2:30 pm"; "09:00" → "9:00 am". */
export function clock12(t: string | null | undefined): string {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  const ap = h < 12 ? "am" : "pm";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${ap}`;
}

/** A local date + "HH:MM" as a real moment (same as localMoment). */
export function localDateTimeUtc(date: string, hhmm: string): Date {
  return localMoment(date, hhmm);
}

/** The EA's Today | Tomorrow switch. "Tomorrow" is the next local calendar day. */
export type Day = "today" | "tomorrow";
export function parseDay(v: unknown): Day {
  return v === "tomorrow" ? "tomorrow" : "today";
}
export function dateForDay(day: Day, now: Date = new Date()): string {
  const today = todayLocal(now);
  return day === "tomorrow" ? addDays(today, 1) : today;
}

// A tiny iCalendar (RFC 5545) writer: just what MD Desk needs, no packages.
// Times are written in UTC ("...Z"), which every calendar app understands; all-day events use plain dates.

export type IcsAlarm = { minutesBefore: number; description?: string };

export type IcsEvent = {
  uid: string;
  summary: string;
  description?: string | null;
  location?: string | null;
  url?: string | null;
  /** Timed event: start and end moments. */
  start?: Date;
  end?: Date;
  /** All-day event: the date (YYYY-MM-DD). */
  date?: string;
  sequence?: number;
  lastModified?: Date;
  /** Alarms, in minutes before the start (negative = after). For all-day events the start is 00:00 on the day. */
  alarms?: IcsAlarm[];
};

export type IcsCalendar = {
  name: string;
  refresh?: string; // e.g. "PT15M"
  timezone?: string; // shown name only (X-WR-TIMEZONE)
  events: IcsEvent[];
  method?: "PUBLISH";
};

/** Escape TEXT values: backslash, semicolon, comma and new lines. */
export function escapeText(v: string): string {
  return v
    .replace(/\r\n?/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/** Fold a content line at 75 octets (bytes, not characters), never splitting a multi-byte character. */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curBytes = 0;
  let limit = 75; // first line 75; continuation lines start with a space, so 74 more
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (curBytes + b > limit) {
      out.push(cur);
      cur = "";
      curBytes = 0;
      limit = 74;
    }
    cur += ch;
    curBytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 20261220T093000Z */
export function utcStamp(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(
    d.getUTCSeconds()
  )}Z`;
}

/** 2026-12-20 → 20261220 */
const icsDate = (iso: string) => iso.replace(/-/g, "");

function nextDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** -PT30M, PT9H, -PT6H, PT0M */
export function duration(minutesBefore: number): string {
  const after = -minutesBefore;
  const sign = after < 0 ? "-" : "";
  const m = Math.abs(after);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${sign}PT${h ? `${h}H` : ""}${mm || !h ? `${mm}M` : ""}`;
}

function eventLines(e: IcsEvent, now: Date): string[] {
  const lines = ["BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${utcStamp(e.lastModified ?? now)}`];
  if (e.date) {
    lines.push(`DTSTART;VALUE=DATE:${icsDate(e.date)}`, `DTEND;VALUE=DATE:${icsDate(nextDay(e.date))}`, "TRANSP:TRANSPARENT");
  } else if (e.start && e.end) {
    lines.push(`DTSTART:${utcStamp(e.start)}`, `DTEND:${utcStamp(e.end)}`);
  } else {
    throw new Error(`Event ${e.uid} needs a date or a start and end`);
  }
  lines.push(`SUMMARY:${escapeText(e.summary)}`);
  if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.location) lines.push(`LOCATION:${escapeText(e.location)}`);
  if (e.url) lines.push(`URL:${e.url.replace(/[\r\n]/g, "")}`);
  lines.push(`SEQUENCE:${Math.max(0, Math.floor(e.sequence ?? 0))}`);
  if (e.lastModified) lines.push(`LAST-MODIFIED:${utcStamp(e.lastModified)}`);
  for (const a of e.alarms ?? []) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeText(a.description ?? e.summary)}`,
      `TRIGGER${e.date ? "" : ";RELATED=START"}:${duration(a.minutesBefore)}`,
      "END:VALARM"
    );
  }
  lines.push("END:VEVENT");
  return lines;
}

/** The whole .ics file (CRLF line ends, folded lines). */
export function buildIcs(cal: IcsCalendar, now = new Date()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MD Desk//Calendar//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${cal.method ?? "PUBLISH"}`,
    `X-WR-CALNAME:${escapeText(cal.name)}`,
  ];
  if (cal.timezone) lines.push(`X-WR-TIMEZONE:${cal.timezone}`);
  if (cal.refresh) lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${cal.refresh}`, `X-PUBLISHED-TTL:${cal.refresh}`);
  for (const e of cal.events) lines.push(...eventLines(e, now));
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

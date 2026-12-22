// "10:42am", "yesterday 4:10pm", "Mon 21 Dec, 4:10pm" in the office's time zone (for "Offline: last updated …").
import { addDays, TIME_ZONE as TZ } from "../dates";
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: TZ });
const SHORT = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });

function clock(d: Date): string {
  return TIME.format(d).replace(/\s/g, "").toLowerCase(); // "10:42am"
}

export function savedLabel(at: Date | number | string, now: Date = new Date()): string {
  const d = new Date(at);
  const day = DAY.format(d);
  const today = DAY.format(now);
  const yesterday = addDays(today, -1);
  if (day === today) return clock(d);
  if (day === yesterday) return `yesterday ${clock(d)}`;
  return `${SHORT.format(d)}, ${clock(d)}`;
}

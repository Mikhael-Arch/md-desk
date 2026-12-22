// "Good morning / afternoon / evening". Used on phones (with the phone's own clock) and by the server
// (with the office's time zone, for notifications). No server-only imports: safe in the browser.
import { localParts } from "./dates";

export type DayPart = "morning" | "afternoon" | "evening";

/** 00:00–11:59 morning, 12:00–15:59 afternoon, 16:00 onwards evening. */
export function dayPart(hour: number): DayPart {
  if (hour < 12) return "morning";
  if (hour < 16) return "afternoon";
  return "evening";
}

/** "Good evening, Sir" / "Good morning, Daniel" / "Good afternoon" (no name). */
export function greeting(hour: number, name?: string | null): string {
  const g = `Good ${dayPart(hour)}`;
  return name ? `${g}, ${name}` : g;
}


/** The local hour (0–23) at a moment. */
export function localHour(at: Date = new Date()): number {
  return Number(localParts(at).time.slice(0, 2));
}

/** Milliseconds until the greeting next changes (12:00, 16:00 or midnight), on the phone's own clock. */
export function msUntilNextPart(now: Date): number {
  const next = new Date(now);
  const h = now.getHours();
  if (h < 12) next.setHours(12, 0, 0, 0);
  else if (h < 16) next.setHours(16, 0, 0, 0);
  else {
    next.setDate(next.getDate() + 1);
    next.setHours(0, 0, 0, 0);
  }
  return Math.max(1000, next.getTime() - now.getTime());
}

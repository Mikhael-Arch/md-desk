// ── The automatic times, in one place ─────────────────────────────────────────────
// These are the defaults. The lead EA can change them in the app (More › Automatic times),
// which saves them in app_settings; the saved values win. All times are local time ("HH:MM", 24-hour).

/** When a scheduled plan is sent to the MD ("Schedule for 7:00am"). */
export const DEFAULT_AUTO_SEND_TIME = "07:00";
/** When the MD gets their "Good morning, Sir. Today: …" reminder (if today's plan was sent). */
export const DEFAULT_MD_REMINDER_TIME = "09:30";
/** The reminder is only sent within this many minutes after its time (if the every-minute check was down longer, it's skipped). */
export const MD_REMINDER_WINDOW_MIN = 60;
/** System status warns when a scheduled send is this many minutes overdue (the every-minute check isn't running). */
export const SEND_OVERDUE_MIN = 5;

export const SETTING_AUTO_SEND_TIME = "auto_send_time";
export const SETTING_MD_REMINDER_TIME = "md_reminder_time";

/** "07:00" for a valid "H:MM"/"HH:MM" (or "HH:MM:SS") 24-hour time, else null. */
export function normaliseHhmm(v: string | null | undefined): string | null {
  const m = (v ?? "").trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

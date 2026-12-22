// Calendar settings, all in one place. Change a number here and every calendar link follows
// (phones pick up the change at their next refresh, usually within 15 minutes on iPhone).

/** Meeting length choices in the form (minutes). 30 is the default. */
export const DURATIONS = [15, 30, 45, 60, 90, 120] as const;
export const DEFAULT_DURATION = 30;

/** Alerts before a meeting, in minutes. */
export const MEETING_ALERTS_MIN = [30, 10];

/** Alerts before a follow-up that has a due time, in minutes. Such follow-ups are 15-minute events. */
export const TIMED_FOLLOWUP_ALERTS_MIN = [30, 10];
export const TIMED_FOLLOWUP_LENGTH_MIN = 15;

/**
 * Alerts for an all-day follow-up (no due time): at 9:00 on the day, and at 18:00 the day before.
 * dayOffset 0 = the due day, -1 = the day before; hour is local time on the phone.
 */
export const ALLDAY_FOLLOWUP_ALERTS = [
  { dayOffset: 0, hour: 9 },
  { dayOffset: -1, hour: 18 },
];

/** Which days a calendar link covers, counted from today (local). */
export const FEED_PAST_DAYS = 14;
export const FEED_FUTURE_DAYS = 60;

/** How often calendar apps are asked to check for changes. */
export const FEED_REFRESH = "PT15M";

// The calendar's name ("Northwind Foods · MD Desk") comes from getBrand() in lib/brand-server.ts.

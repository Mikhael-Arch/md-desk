// "Remind MD" messages and notification text. Plain functions (no server code), shared by the EA's sheet and the server.
import { localMoment, localParts, whenLabel } from "./reschedule";
import { MD_ADDRESS } from "./brand";

/** "Sir, they're ready for you", with the MD's form of address (chosen at setup; default "Sir"). */
export const readyText = (address: string = MD_ADDRESS) => `${address}, they're ready for you`;

/** The same item can't be pinged again for this long (by either EA). */
export const PING_GAP_SECONDS = 180;
/** After this long without the MD opening it, the EA sees "Not seen yet. Consider calling." */
export const NOT_SEEN_AFTER_MIN = 5;
export const PING_NOTE_MAX = 140;

export type PingKind = "starts_in" | "gentle" | "ready" | "custom";
export const PING_KINDS: readonly PingKind[] = ["starts_in", "gentle", "ready", "custom"];

export const NO_PHONE = "MD's phone isn't receiving notifications. Call instead.";

// One segmenter, made once: cutting text must never split an emoji or an accented letter.
const SEGMENTER = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;

/** Shorten to at most `max` characters (emoji count as one), ending with "…" when cut. */
export function clip(text: string, max: number): string {
  const s = text.replace(/\s+/g, " ").trim();
  const parts = SEGMENTER ? Array.from(SEGMENTER.segment(s), (x) => x.segment) : Array.from(s);
  if (parts.length <= max) return s;
  return parts.slice(0, Math.max(1, max - 1)).join("").trimEnd() + "…";
}

/** Whole minutes until a local date+time (rounded up), or null without a time. 0 or less = started. */
export function minutesUntil(date: string | null | undefined, time: string | null | undefined, now: Date): number | null {
  if (!date || !time) return null;
  return Math.ceil((localMoment(date, time).getTime() - now.getTime()) / 60_000);
}

/** "Your meeting starts in 25 minutes", "… in 1 hour", "… in 2 hours 5 minutes". */
export function startsInText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h ? `${h} hour${h === 1 ? "" : "s"}` : "";
  const mins = m || !h ? `${m} minute${m === 1 ? "" : "s"}` : "";
  return `Your meeting starts in ${[hours, mins].filter(Boolean).join(" ")}`;
}

export type PingItem = { kind: "meeting" | "followup"; title: string; date: string | null; time: string | null };

/** "2:45 pm", "Wed 23 Dec, 2:45 pm", "tomorrow" or "" (no date). */
export function itemWhen(item: Pick<PingItem, "date" | "time">, now: Date): string {
  if (!item.date) return "";
  return whenLabel(item.date, item.time, localParts(now).date);
}

/** The message the MD reads. "starts_in" is only for meetings that haven't started. */
export function pingMessage(
  kind: PingKind,
  item: PingItem,
  now: Date,
  note?: string | null,
  mdAddress: string = MD_ADDRESS
): { ok: true; text: string } | { ok: false; error: string } {
  if (kind === "starts_in") {
    if (item.kind !== "meeting") return { ok: false, error: "Please choose another message." };
    const m = minutesUntil(item.date, item.time, now);
    if (m === null) return { ok: false, error: "This meeting has no start time. Please choose another message." };
    if (m <= 0) return { ok: false, error: "This meeting has already started. Please choose another message." };
    return { ok: true, text: startsInText(m) };
  }
  if (kind === "gentle") {
    const when = itemWhen(item, now);
    return { ok: true, text: `Gentle reminder: ${clip(item.title, 80)}${when ? ` at ${when}` : ""}` };
  }
  if (kind === "ready") return { ok: true, text: readyText(mdAddress) };
  const text = (note ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, error: "Please write a short note, or choose a ready-made message." };
  if (Array.from(text).length > PING_NOTE_MAX) return { ok: false, error: `Please keep the note to ${PING_NOTE_MAX} characters.` };
  return { ok: true, text };
}

/** The notification the MD gets: "Supplier meeting · 2:45 pm" + the message. */
export function pingPush(item: PingItem, message: string, now: Date): { title: string; body: string } {
  const when = itemWhen(item, now);
  return { title: `${clip(item.title, 48)}${when ? ` · ${when}` : ""}`, body: clip(message, 180) };
}

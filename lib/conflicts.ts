// Conflict rules for changes made offline (plain functions, no server code, so they can be unit-tested).
//
// A queued edit carries the values the person STARTED from (base) and what they typed (mine). If the item
// changed on the server meanwhile (its version moved on):
// - fields only one side changed are merged: both changes are kept;
// - a field BOTH changed, to different values, is a clash: the server's value is kept, and the person whose
//   change arrived late is asked "Keep 2:45 pm / Use your 3:00 pm".
import { clock12, isIsoDate, parseClock, shortDate } from "./dates";

export type FieldType = "text" | "time" | "date" | "bool" | "int" | "enum";
export type FieldSpec = {
  key: string;
  label: string;
  type: FieldType;
  /** For bool fields sent by a checkbox: only counted if this marker field was in the form. */
  presentIf?: string;
  /** Words for enum values ("in_progress" › "In progress"). */
  words?: Record<string, string>;
};

const STATUS_WORDS = { open: "Open", in_progress: "In progress", blocked: "Blocked", done: "Done" };
const KIND_WORDS = { meeting: "Meeting", decision: "Needs decision", fyi: "For your info" };
const PRIORITY_WORDS = { high: "High priority", normal: "Normal priority", low: "Low priority" };

/** The fields each edit form can change, by table. */
export const EDIT_FIELDS: Record<"brief_items" | "tasks" | "decisions", FieldSpec[]> = {
  brief_items: [
    { key: "title", label: "title", type: "text" },
    { key: "detail", label: "details", type: "text" },
    { key: "kind", label: "type", type: "enum", words: KIND_WORDS },
    { key: "start_time", label: "time", type: "time" },
    { key: "time_label", label: "time in words", type: "text" },
    { key: "duration_min", label: "length", type: "int" },
    { key: "location", label: "place", type: "text" },
  ],
  tasks: [
    { key: "title", label: "title", type: "text" },
    { key: "detail", label: "details", type: "text" },
    { key: "owner", label: "owner", type: "text" },
    { key: "due_date", label: "due date", type: "date" },
    { key: "due_time", label: "due time", type: "time" },
    { key: "priority", label: "priority", type: "enum", words: PRIORITY_WORDS },
    { key: "source", label: "source", type: "text" },
    { key: "on_md_calendar", label: "“On MD's calendar”", type: "bool", presentIf: "cal_field" },
    { key: "status", label: "status", type: "enum", words: STATUS_WORDS },
  ],
  decisions: [
    { key: "decision", label: "decision", type: "text" },
    { key: "context", label: "context", type: "text" },
    { key: "owner", label: "owner", type: "text" },
    { key: "decided_on", label: "date", type: "date" },
  ],
};

/** A value as comparable text: "" for empty; times "HH:MM"; dates "YYYY-MM-DD"; booleans "on" / "". */
export function norm(type: FieldType, v: unknown): string {
  if (v === null || v === undefined) return "";
  if (type === "bool") return v === true || v === "on" || v === "true" || v === "1" ? "on" : "";
  const s = String(v).trim();
  if (s === "") return "";
  if (type === "time") return parseClock(s.replace(/^(\d{2}:\d{2}):\d{2}$/, "$1")) ?? s;
  if (type === "date") return isIsoDate(s.slice(0, 10)) ? s.slice(0, 10) : s;
  if (type === "int") return String(Number(s));
  return s.replace(/\r\n/g, "\n");
}

/** A value in words, for the "Keep … / Use your …" buttons. */
export function show(spec: FieldSpec, v: string): string {
  if (v === "") return spec.type === "bool" ? "Off" : "(empty)";
  if (spec.type === "time") return clock12(v);
  if (spec.type === "date") return shortDate(v);
  if (spec.type === "bool") return "On";
  if (spec.type === "enum") return spec.words?.[v] ?? v;
  if (spec.type === "int" && spec.key === "duration_min") return Number(v) < 60 ? `${v} min` : `${Number(v) / 60} h`;
  return v.length > 40 ? `“${v.slice(0, 39)}…”` : `“${v}”`;
}

export type Clash = { key: string; label: string; server: string; mine: string; serverText: string; mineText: string };
export type MergePlan = {
  /** The values to save: the person's changes, plus the server's for everything they didn't change or that clashed. */
  merged: Record<string, string>;
  clashes: Clash[];
  mineChanged: string[];
  serverChanged: string[];
};

function mineValue(spec: FieldSpec, mine: Record<string, string>): string | undefined {
  if (spec.type === "bool") {
    if (spec.presentIf && !(spec.presentIf in mine)) return undefined; // the form didn't have this switch
    return norm("bool", mine[spec.key]);
  }
  return spec.key in mine ? norm(spec.type, mine[spec.key]) : undefined;
}

/**
 * Work out what to save when the item changed on the server after the person started editing.
 * base: what their form started with; mine: what they submitted; server: the row as it is now.
 */
export function planMerge(specs: FieldSpec[], base: Record<string, string>, mine: Record<string, string>, server: Record<string, unknown>): MergePlan {
  const merged: Record<string, string> = {};
  const clashes: Clash[] = [];
  const mineChanged: string[] = [];
  const serverChanged: string[] = [];
  for (const spec of specs) {
    const m = mineValue(spec, mine);
    const s = norm(spec.type, server[spec.key]);
    if (m === undefined) {
      merged[spec.key] = s; // not on this form: leave the server's value
      continue;
    }
    // A field missing from the base (an older form) counts as unchanged by the person only if it equals the server.
    const b = spec.key in base || spec.type === "bool" ? norm(spec.type, base[spec.key]) : s;
    const iChanged = m !== b;
    const theyChanged = s !== b;
    if (iChanged) mineChanged.push(spec.key);
    if (theyChanged) serverChanged.push(spec.key);
    if (iChanged && theyChanged && m !== s) {
      clashes.push({ key: spec.key, label: spec.label, server: s, mine: m, serverText: show(spec, s), mineText: show(spec, m) });
      merged[spec.key] = s;
    } else {
      merged[spec.key] = iChanged ? m : s;
    }
  }
  return { merged, clashes, mineChanged, serverChanged };
}

/** The fields to send as a form: the merged values (booleans as a checkbox would send them). */
export function mergedFields(specs: FieldSpec[], plan: MergePlan, mine: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...mine };
  for (const spec of specs) {
    if (!(spec.key in plan.merged)) continue;
    if (spec.type === "bool") {
      if (spec.presentIf && !(spec.presentIf in mine)) continue;
      if (plan.merged[spec.key]) out[spec.key] = "on";
      else delete out[spec.key];
    } else out[spec.key] = plan.merged[spec.key];
  }
  return out;
}

/** "the time" / "the time and the place". */
export function clashWords(clashes: Clash[]): string {
  const labels = clashes.map((c) => `the ${c.label}`);
  return labels.length <= 1 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** A simple value (a status, a time) both sides changed: the person's late change clashes if it differs from both. */
export function simpleClash(base: string, mine: string, server: string): "apply" | "same" | "clash" {
  if (server === mine) return "same";
  if (server === base) return "apply";
  return "clash";
}

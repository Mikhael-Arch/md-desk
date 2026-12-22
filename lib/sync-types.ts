// What a phone sends to /api/sync (one queued change) and what it gets back. Safe to import in the browser.

/** Every change the outbox can carry. Each maps to the server action of the same name (lib/sync.ts). */
export const SYNC_OPS = [
  // Brief (EA)
  "addItem",
  "updateItem",
  "removeItem",
  "clearResponse",
  "saveNote",
  "carryOver",
  "sendBrief",
  "scheduleBrief",
  "cancelSchedule",
  // Follow-ups and decisions (EA)
  "addTask",
  "updateTask",
  "setTaskStatus",
  "deleteTask",
  "addDecision",
  "updateDecision",
  "deleteDecision",
  // Inbox (EA)
  "addVoiceNote",
  "setVoiceNoteStatus",
  "deleteVoiceNote",
  // Remind MD / Change time (EA)
  "pingMd",
  "eaMoveItem",
  // Summary and settings (lead EA)
  "prepareSummary",
  "saveSummary",
  "saveAutoTimes",
  // The MD
  "respond",
  "changeAnswer",
  "gotIt",
  "markSeen",
  "mdMoveItem",
] as const;
export type SyncOp = (typeof SYNC_OPS)[number];
export const isSyncOp = (v: unknown): v is SyncOp => typeof v === "string" && (SYNC_OPS as readonly string[]).includes(v);

/** One queued change, as sent to the server. */
export type Mutation = {
  /** Unique id made on the phone (a UUID). The server applies each id once. Also used as the client_key. */
  id: string;
  op: SyncOp;
  /** The form's fields (all text). Temporary ids ("tmp-…") are already replaced by real ones before sending. */
  fields: Record<string, string>;
  /** What the screen showed when the change was made: the version and the values the person started from. */
  base?: { version?: number | null; values?: Record<string, string> } | null;
  /** When the person tapped (ISO). */
  made_at: string;
  /** True if the phone had no connection when it was tapped (or the first send failed). */
  offline?: boolean;
  /** Who queued it: "ea", "boss" or "co_ea:<member id>". Must match the signed-in person. */
  person: string;
  /** The person answered "Still send it?" with yes (late Remind MD). */
  confirm_late?: boolean;
};

export type ConflictInfo = {
  /** e.g. "The MD moved this to 2:45 pm while you were offline." */
  message: string;
  /** e.g. "Keep 2:45 pm" (the server's value; nothing to do). Absent when the server's value always wins. */
  keepLabel?: string;
  /** e.g. "Use your 3:00 pm": queue this change to apply the person's own value. */
  useLabel?: string;
  retry?: { op: SyncOp; fields: Record<string, string>; base?: Mutation["base"] };
};

/** The server's answer for one change. */
export type SyncAnswer =
  | { outcome: "ok"; message?: string; undo?: { token: string; label: string }; id?: string; merged?: boolean }
  /** Not applied, and it won't be by sending it again (not allowed, invalid, too late…). */
  | { outcome: "failed"; error: string }
  /** Needs the person's answer first ("This reminder is 25 minutes late. Still send it?"). Nothing was applied. */
  | { outcome: "confirm"; message: string; minutesLate: number }
  /** Someone else changed the same thing; the other person's value was kept (other fields may have been merged). */
  | { outcome: "conflict"; conflict: ConflictInfo; id?: string }
  /** The item was deleted on the server meanwhile. */
  | { outcome: "gone"; message: string; recreate?: { op: SyncOp; fields: Record<string, string>; label: string } };

/** A Remind MD delayed by more than this many minutes asks "Still send it?" first. */
export const LATE_PING_MINUTES = 15;
/** Prefix of a temporary id for something created offline (replaced by the real id once it is saved). */
export const TEMP_PREFIX = "tmp-";

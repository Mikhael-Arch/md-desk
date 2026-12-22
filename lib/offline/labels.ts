// Words for queued changes, as listed under "3 changes waiting to send" and in the ⚠️ messages.
import type { SyncOp } from "../sync-types";
import type { Effect } from "./core";

const WORDS: Record<SyncOp, string> = {
  addItem: "Add to brief",
  updateItem: "Edit",
  removeItem: "Remove",
  clearResponse: "Clear the MD's answer",
  saveNote: "Save the note for the MD",
  carryOver: "Carry over",
  sendBrief: "Send the brief to the MD",
  scheduleBrief: "Schedule the brief",
  cancelSchedule: "Cancel the automatic send",
  addTask: "Add follow-up",
  updateTask: "Edit follow-up",
  setTaskStatus: "Change status",
  deleteTask: "Delete follow-up",
  addDecision: "Log decision",
  updateDecision: "Edit decision",
  deleteDecision: "Delete decision",
  addVoiceNote: "Add to inbox",
  setVoiceNoteStatus: "Inbox note",
  deleteVoiceNote: "Delete inbox note",
  pingMd: "Remind MD",
  eaMoveItem: "Change time",
  prepareSummary: "Prepare the summary",
  saveSummary: "Save the summary",
  saveAutoTimes: "Save automatic times",
  respond: "Answer",
  changeAnswer: "Change answer",
  gotIt: "Got it",
  markSeen: "Seen",
  mdMoveItem: "Change time",
};

const STATUS: Record<string, string> = { done: "Mark done", in_progress: "Mark in progress", open: "Reopen", blocked: "Mark blocked" };
const ANSWER: Record<string, string> = { approve: "Approve", discuss: "Discuss", delegate: "Delegate" };

/** "Mark done: Call the bank", "Approve: New generator", "Add follow-up: …". */
export function labelFor(op: SyncOp, fields: Record<string, string>, title?: string | null): string {
  let w = WORDS[op];
  if (op === "setTaskStatus") w = STATUS[fields.status] ?? w;
  if (op === "setVoiceNoteStatus") w = fields.status === "done" ? "Mark inbox note done" : "Move inbox note back";
  if (op === "respond") w = ANSWER[fields.response] ?? w;
  if (op === "saveSummary" && fields.intent === "send") w = "Send the summary to the MD";
  if (op === "addVoiceNote") title = fields.label || fields.transcript?.slice(0, 40) || title;
  const t = (fields.title || fields.decision || title || "").trim();
  return t ? `${w}: ${t.length > 60 ? `${t.slice(0, 59)}…` : t}` : w;
}

/** How the change shows on its item until it's confirmed, if the caller didn't say. */
export function defaultEffect(op: SyncOp, fields: Record<string, string>): Effect | null {
  switch (op) {
    case "setTaskStatus":
      return fields.status === "done" ? { cls: "is-done", note: "Done" } : fields.status === "in_progress" ? { cls: "opt-in-progress", note: "In progress" } : { cls: "opt-reopen", note: "Reopened" };
    case "setVoiceNoteStatus":
      return { cls: fields.status === "done" ? "is-done" : "", note: fields.status === "done" ? "Done with this note" : "Moved back to To do" };
    case "removeItem":
    case "deleteTask":
    case "deleteDecision":
    case "deleteVoiceNote":
      return { cls: "is-removing", note: "Removing" };
    case "updateItem":
    case "updateTask":
      return { fields: { title: fields.title ?? "", detail: fields.detail ?? "" }, note: "Edited" };
    case "updateDecision":
      return { fields: { title: fields.decision ?? "", detail: fields.context ?? "" }, note: "Edited" };
    case "pingMd":
      return { note: "Reminder to the MD" };
    case "clearResponse":
      return { note: "Clearing the MD's answer" };
    case "gotIt":
      return { note: "Got it" };
    default:
      return null;
  }
}

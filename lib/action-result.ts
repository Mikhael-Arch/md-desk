// What a server action tells the screen. Safe to import in the browser (types and tiny helpers only).
export type ActionResult =
  | { ok: true; message?: string; undo?: { token: string; label: string }; id?: string }
  | { ok: false; error: string };

/** Success, optionally with an Undo button (token from lib/trash.ts). */
export const ok = (message?: string, undoToken?: string | null): ActionResult =>
  undoToken ? { ok: true, message, undo: { token: undoToken, label: "Undo" } } : { ok: true, message };
export const fail = (error: string): ActionResult => ({ ok: false, error });

/** Success for an add: includes the new row's id (the outbox swaps an offline item's temporary id for it). */
export const okWithId = (id: string | null | undefined, message?: string): ActionResult =>
  id ? { ok: true, message, id } : { ok: true, message };

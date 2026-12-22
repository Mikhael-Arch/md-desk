"use client";
import { useEffect, useState } from "react";
import { getServerSnapshot, getSnapshot, subscribe, type OfflineSnapshot } from "./runtime";
import type { Entry } from "./core";

/**
 * The phone's offline state: connection, outbox, sign-in, update.
 * Plain state rather than useSyncExternalStore on purpose: that hook's updates are always urgent, and an urgent
 * update that reaches a part of the page React hasn't finished hydrating makes React drop and redraw it
 * (React error #418). The outbox starts while the page is still hydrating, so its updates must be able to wait.
 */
export function useOffline(): OfflineSnapshot {
  const [s, setS] = useState(getServerSnapshot); // the same as the server rendered, until hydration is done
  useEffect(() => {
    setS(getSnapshot());
    const unsubscribe = subscribe(() => setS(getSnapshot()));
    return () => void unsubscribe();
  }, []);
  return s;
}

/** Does this change concern this item (by its id, or by the temporary id it had before it was saved)? */
export function concerns(e: Entry, oid: string, idmap: Record<string, string>): boolean {
  if (e.target === oid || e.realTarget === oid) return true;
  if (e.target && idmap[e.target] === oid) return true;
  if (e.tempId && (e.tempId === oid || e.result?.id === oid)) return true;
  return false;
}

/** The queued changes for one item, oldest first. */
export function useEntriesFor(oid: string | null | undefined): Entry[] {
  const s = useOffline();
  if (!oid) return [];
  return s.entries.filter((e) => !e.silent && concerns(e, oid, s.idmap));
}

export type SyncMarkState = "waiting" | "done" | "attention" | null;

/** One mark for an item: ⚠️ if anything needs the person, else 🕓 while anything waits, else ✓ once confirmed. */
export function markOf(entries: Entry[]): SyncMarkState {
  if (entries.length === 0) return null;
  if (entries.some((e) => e.state === "failed" || e.state === "conflict" || e.state === "gone" || e.state === "confirm")) return "attention";
  if (entries.some((e) => e.state === "waiting" || e.state === "sending")) return "waiting";
  return "done";
}

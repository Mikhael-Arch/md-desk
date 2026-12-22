"use client";
import { useEntriesFor } from "@/lib/offline/hooks";

/** An item's text, replaced by this phone's edit while it waits to be sent (or until the screen shows it). */
export default function PendingText({ oid, field, children }: { oid: string; field: "title" | "detail"; children?: React.ReactNode }) {
  const entries = useEntriesFor(oid);
  const edit = [...entries].reverse().find((e) => (e.state === "waiting" || e.state === "sending" || e.state === "done") && e.effect?.fields && field in e.effect.fields);
  if (!edit) return <>{children}</>;
  return <>{edit.effect!.fields![field]}</>;
}

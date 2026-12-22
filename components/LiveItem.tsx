"use client";
import { useEffect, useRef, useState } from "react";
import { markOf, useEntriesFor } from "@/lib/offline/hooks";
import SyncMark from "./SyncMark";
import Icon from "./Icon";

/** When the last live refresh started (set by LiveSync). Items that appear or change soon after it flash "Updated". */
export function markLiveRefresh() {
  (window as unknown as { __mdLiveAt?: number }).__mdLiveAt = Date.now();
}
const recentlyRefreshed = () => Date.now() - ((window as unknown as { __mdLiveAt?: number }).__mdLiveAt ?? 0) < 4000;

/**
 * An item that shows a small "Updated" flash when it changes (sig = its version and answer) or appears because
 * someone else did something. It's the same element as before (no flicker), only a class and a tiny badge are added.
 * With `oid` (the item's id) it also shows this phone's queued changes to it: at once (e.g. struck through when
 * marked Done), with a clock until the server confirms them, then a check; an alert triangle if one wasn't saved.
 */
export default function LiveItem({
  sig,
  className,
  id,
  oid,
  title,
  children,
}: {
  sig: string;
  className?: string;
  id?: string;
  oid?: string;
  /** The item's title, for the list of waiting changes ("Mark done: …"). */
  title?: string;
  children: React.ReactNode;
}) {
  const prev = useRef<string | null>(null);
  const [flash, setFlash] = useState(false);
  const entries = useEntriesFor(oid);
  useEffect(() => {
    const first = prev.current === null;
    const changed = !first && prev.current !== sig;
    prev.current = sig;
    if (changed || (first && recentlyRefreshed())) {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 2200);
      return () => clearTimeout(t);
    }
  }, [sig]);
  const live = entries.filter((e) => e.state === "waiting" || e.state === "sending" || e.state === "done");
  const cls = live.map((e) => e.effect?.cls).filter(Boolean).join(" ");
  const notes = entries.filter((e) => (e.state === "waiting" || e.state === "sending") && e.effect?.note).map((e) => e.effect!.note!);
  const mark = markOf(entries);
  return (
    <div
      className={`${className ?? ""}${flash ? " live-flash" : ""}${cls ? ` ${cls}` : ""}`}
      id={id}
      data-sig={sig}
      data-oid={oid}
      data-title={title}
      data-sync={mark ?? undefined}
    >
      {mark && <SyncMark state={mark} />}
      {flash && (
        <span className="updated-badge" role="status">
          Updated
        </span>
      )}
      {children}
      {notes.length > 0 && (
        <div className="sync-note">
          <Icon name="clock" size="xs" />
          {[...new Set(notes)].join(" · ")}: waiting to send
        </div>
      )}
      {mark === "attention" && (
        <div className="sync-note warn">
          <Icon name="alert" size="xs" />
          Not saved. See the message below.
        </div>
      )}
    </div>
  );
}

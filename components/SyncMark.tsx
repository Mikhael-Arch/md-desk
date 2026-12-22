"use client";
import type { SyncMarkState } from "@/lib/offline/hooks";
import Icon, { type IconName } from "./Icon";

const MARK: Record<Exclude<SyncMarkState, null>, { icon: IconName; text: string }> = {
  waiting: { icon: "clock", text: "Waiting to send" },
  done: { icon: "check", text: "Saved" },
  attention: { icon: "alert", text: "Not saved" },
};

/** Clock: waiting to send · check: saved on the server · alert triangle: not saved (needs you). */
export default function SyncMark({ state }: { state: SyncMarkState }) {
  if (!state) return null;
  const m = MARK[state];
  return (
    <span className={`sync-mark sync-${state}`} role="status" aria-label={m.text} title={m.text} data-testid="sync-mark">
      <Icon name={m.icon} size="sm" />
    </span>
  );
}

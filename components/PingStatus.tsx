"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { localTime } from "@/lib/dates";
import { NOT_SEEN_AFTER_MIN } from "@/lib/ping-text";
import { useNow } from "./TimePicker";
import { safeRefresh } from "@/lib/offline/runtime";
import Icon from "./Icon";

export type PingView = {
  sentAt: string;
  by: string; // "you", "Chris", "Amina"
  message: string;
  delivered: number | null;
  openedAt: string | null;
  ackAt: string | null;
};

/** On the EA screens: "Sent 10:42 by you › Seen 10:44 › MD: Got it" (bell, double check, check icons), with a quiet hint if they haven't opened it. */
export default function PingStatus({ ping }: { ping: PingView }) {
  const router = useRouter();
  const now = useNow(15_000);
  const age = now ? now.getTime() - new Date(ping.sentAt).getTime() : 0;
  const waiting = !ping.ackAt && age < 30 * 60_000;

  // While waiting for the MD (up to 30 minutes), check every 15 seconds so "Seen" and "Got it" appear by themselves.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void safeRefresh(() => router.refresh()), 15_000);
    return () => clearInterval(t);
  }, [waiting, router]);

  const notDelivered = ping.delivered === 0;
  return (
    <div className="ping-status" aria-live="polite">
      <span className="with-icon">
        <Icon name="bell" size="xs" />
        <span>
          Sent {localTime(ping.sentAt)}
          {ping.by ? ` by ${ping.by}` : ""}
          {ping.openedAt && (
            <>
              {" › "}
              <b className="seen with-icon">
                <Icon name="checks" size="xs" />
                Seen {localTime(ping.openedAt)}
              </b>
            </>
          )}
          {ping.ackAt && (
            <>
              {" › "}
              <b className="seen with-icon">
                <Icon name="check" size="xs" />
                MD: Got it
              </b>
            </>
          )}
        </span>
      </span>
      <span className="hint ping-msg">“{ping.message}”</span>
      {notDelivered && <span className="ping-hint">Not delivered: the MD&apos;s phone isn&apos;t receiving notifications. Call instead.</span>}
      {!notDelivered && !ping.openedAt && now && age > NOT_SEEN_AFTER_MIN * 60_000 && (
        <span className="ping-hint">Not seen yet. Consider calling.</span>
      )}
    </div>
  );
}

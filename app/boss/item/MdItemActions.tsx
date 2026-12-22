"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import ActionForm from "@/components/ActionForm";
import SubmitButton from "@/components/SubmitButton";
import TimePicker, { type PickerItem } from "@/components/TimePicker";
import { submitChange } from "@/lib/offline/runtime";
import { useEntriesFor } from "@/lib/offline/hooks";
import SyncMark from "@/components/SyncMark";
import Icon from "@/components/Icon";
import Banner from "@/components/Banner";

/** The MD's two big buttons on a meeting or follow-up: "Got it" and "Change time". */
export default function MdItemActions({
  item,
  title,
  canChange,
  calendarHref,
}: {
  item: PickerItem;
  title?: string;
  canChange: boolean;
  calendarHref: string | null;
}) {
  const [mode, setMode] = useState<"buttons" | "change">("buttons");
  const [done, setDone] = useState<{ kind: "moved" | "ack"; text: string } | null>(null);
  const seen = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const entries = useEntriesFor(item.id);
  // "Got it" tapped earlier on this phone (e.g. offline) and not sent yet: show it as given.
  const queuedAck = entries.find((e) => e.op === "gotIt" && (e.state === "waiting" || e.state === "sending" || e.state === "done"));

  // Opening the item counts as seeing the EA's reminder ("Seen" on their screens). Sent later if offline.
  useEffect(() => {
    if (seen.current) return;
    seen.current = true;
    void submitChange({ op: "markSeen", fields: { kind: item.kind, id: item.id }, silent: true, target: item.id }, 0).catch(() => {});
  }, [item.kind, item.id]);

  const shown = done ?? (queuedAck ? { kind: "ack" as const, text: "Your EA will see you've got it." } : null);
  const queuedMove = !!shown && shown.kind === "moved" && shown.text.includes("when you're back online");
  if (shown)
    return (
      <div className="stack md-done">
        <Banner
          icon={queuedMove ? "clock" : "circleCheck"}
          tone={queuedMove ? "readonly" : "ok"}
          className="big-text"
          role="status"
          after={<SyncMark state={entries.length ? (entries.some((e) => e.state === "waiting" || e.state === "sending") ? "waiting" : entries.some((e) => e.state === "done") ? "done" : null) : null} />}
        >
          {shown.text}
        </Banner>
        {shown.kind === "moved" && calendarHref && !queuedMove && (
          <a className="btn ghost wide big" href={calendarHref}>
            <Icon name="calendarPlus" size="sm" />
            Add updated time to calendar
          </a>
        )}
        {shown.kind === "moved" && (
          <p className="hint">Please tell anyone else involved, or ask your EA to.</p>
        )}
        <Link className="btn quiet wide" href="/boss">
          Back to today&apos;s plan
        </Link>
      </div>
    );

  if (mode === "change")
    return (
      <div className="stack">
        <h2 className="picker-title">Change time</h2>
        <TimePicker item={item} op="mdMoveItem" title={title} big onDone={(text) => setDone({ kind: "moved", text })} />
        <button type="button" className="btn quiet wide" onClick={() => setMode("buttons")}>
          Back
        </button>
      </div>
    );

  return (
    <div className="md-buttons">
      {failed && (
        <Banner icon="alert" tone="warn" role="alert">
          {failed}
        </Banner>
      )}
      <ActionForm
        op="gotIt"
        target={item.id}
        label={`Got it${title ? `: ${title}` : ""}`}
        // Shown straight away; if it doesn't save, the buttons come back with the reason.
        onStart={() => setDone({ kind: "ack", text: "Thank you. Your EA can see you've got it." })}
        onFail={(msg) => {
          setDone(null);
          setFailed(msg);
        }}
        onSuccess={(r) =>
          setDone({ kind: "ack", text: r && r.ok && r.queued ? "Thank you. Your EA will see it when you're back online." : (r && r.ok && r.message) || "OK" })
        }
      >
        <input type="hidden" name="kind" value={item.kind} />
        <input type="hidden" name="id" value={item.id} />
        <SubmitButton className="btn big wide" pendingText="One moment…">
          <Icon name="check" size="sm" />
          Got it
        </SubmitButton>
      </ActionForm>
      {canChange && (
        <button type="button" className="btn ghost big wide" onClick={() => setMode("change")}>
          <Icon name="clock" size="sm" />
          Change time
        </button>
      )}
    </div>
  );
}

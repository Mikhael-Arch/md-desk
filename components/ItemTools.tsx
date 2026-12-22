"use client";
import { useState } from "react";
import ActionForm, { toast } from "./ActionForm";
import SubmitButton from "./SubmitButton";
import TimePicker, { useNow, type PickerItem } from "./TimePicker";
import { localTime } from "@/lib/dates";
import Icon from "./Icon";
import Sheet from "./Sheet";
import { clip, itemWhen, startsInText, minutesUntil, NO_PHONE, PING_GAP_SECONDS, PING_NOTE_MAX, readyText, type PingKind } from "@/lib/ping-text";
import Banner from "./Banner";

type Props = {
  item: PickerItem & { title: string };
  /** Why the MD can't be reminded about this (e.g. brief not sent), or null. */
  blocked: string | null;
  lastPingAt: string | null;
  mdPhoneOff: boolean;
  canMove: boolean;
  mdAddress?: string;
};

/** "Remind MD" and "Change time" under a meeting or follow-up on the EA screens, each opening a small sheet. */
export default function ItemTools({ item, blocked, lastPingAt, mdPhoneOff, canMove, mdAddress }: Props) {
  const [open, setOpen] = useState<null | "remind" | "move">(null);
  const close = () => setOpen(null);

  return (
    <>
      <div className="item-actions item-tools">
        <button type="button" className="btn ghost small" onClick={() => setOpen("remind")}>
          <Icon name="bell" size="sm" />
          Remind MD
        </button>
        {canMove && (
          <button type="button" className="btn ghost small" onClick={() => setOpen("move")}>
            <Icon name="clock" size="sm" />
            Change time
          </button>
        )}
      </div>
      {open && (
        <Sheet
          label={open === "remind" ? "Remind MD" : "Change time"}
          title={`${open === "remind" ? "Remind MD" : "Change time"} · ${clip(item.title, 40)}`}
          onClose={close}
        >
          {open === "remind" ? (
            <RemindForm item={item} blocked={blocked} lastPingAt={lastPingAt} mdPhoneOff={mdPhoneOff} onSent={close} mdAddress={mdAddress} />
          ) : (
            <>
              <p className="hint">
                The change applies straight away. The MD{item.kind === "meeting" ? "" : " (if it's on their calendar)"} and the other EA are
                told, and reminders are set for the new time.
              </p>
              <TimePicker item={item} op="eaMoveItem" title={item.title} onDone={close} />
            </>
          )}
        </Sheet>
      )}
    </>
  );
}

function RemindForm({
  item,
  blocked,
  lastPingAt,
  mdPhoneOff,
  onSent,
  mdAddress,
}: {
  mdAddress?: string;
  item: Props["item"];
  blocked: string | null;
  lastPingAt: string | null;
  mdPhoneOff: boolean;
  onSent: () => void;
}) {
  const now = useNow(5_000);
  const mins = now && item.kind === "meeting" ? minutesUntil(item.date, item.time, now) : null;
  const canStartsIn = mins !== null && mins > 0;
  const [choice, setChoice] = useState<PingKind | null>(null);
  const [note, setNote] = useState("");
  const picked: PingKind = choice === "starts_in" && !canStartsIn ? "gentle" : choice ?? (canStartsIn ? "starts_in" : "gentle");
  const nextAt = lastPingAt ? new Date(new Date(lastPingAt).getTime() + PING_GAP_SECONDS * 1000) : null;
  const waiting = !!(now && nextAt && nextAt.getTime() > now.getTime());
  const when = now ? itemWhen(item, now) : "";

  const options: { kind: PingKind; label: string }[] = [
    ...(canStartsIn ? [{ kind: "starts_in" as const, label: startsInText(mins!) }] : []),
    { kind: "gentle", label: `Gentle reminder: ${clip(item.title, 80)}${when ? ` at ${when}` : ""}` },
    { kind: "ready", label: readyText(mdAddress) },
  ];

  return (
    <ActionForm
      op="pingMd"
      target={item.id}
      label={`Remind MD: ${clip(item.title, 60)}`}
      effect={{ note: "Reminder to the MD" }}
      className="stack"
      // The sheet closes straight away and the result follows as a message (optimistic). When their phone is
      // already known to be off, it stays open so the warning and the result are seen together.
      // Offline, it waits on the phone: "Will send when you're back online." (if it's then more than 15 minutes
      // late, you're asked first; if the meeting has ended, it isn't sent).
      onStart={() => {
        if (mdPhoneOff) return;
        onSent();
        toast(navigator.onLine === false ? "Will send when you're back online." : "Sending to the MD…");
      }}
      onSuccess={() => mdPhoneOff && onSent()}
      onFail={(msg) => !mdPhoneOff && toast(`Not sent: ${msg}`, undefined, { long: true })}
    >
      <input type="hidden" name="kind" value={item.kind} />
      <input type="hidden" name="id" value={item.id} />
      <input type="hidden" name="message" value={picked} />
      {mdPhoneOff && (
        <Banner icon="alert" tone="warn" role="alert">
          {NO_PHONE}
        </Banner>
      )}
      {blocked && (
        <Banner icon="alert" tone="readonly">
          {blocked}
        </Banner>
      )}
      {waiting && nextAt && lastPingAt && (
        <Banner icon="clock" tone="readonly">
          The MD was reminded at {localTime(lastPingAt)}. You can send another reminder at {localTime(nextAt)}.
        </Banner>
      )}
      <div className="choices" role="radiogroup" aria-label="Message">
        {options.map((o) => (
          <label key={o.kind} className={`choice ${picked === o.kind ? "on" : ""}`}>
            <input type="radio" name="message_pick" checked={picked === o.kind} onChange={() => setChoice(o.kind)} />
            <span>{o.label}</span>
          </label>
        ))}
        <label className={`choice ${picked === "custom" ? "on" : ""}`}>
          <input type="radio" name="message_pick" checked={picked === "custom"} onChange={() => setChoice("custom")} />
          <span>Your own short note</span>
        </label>
        {picked === "custom" && (
          <>
            <textarea
              name="note"
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, PING_NOTE_MAX))}
              maxLength={PING_NOTE_MAX}
              placeholder="e.g. Oga, dem don reach. Make you come abeg"
              aria-label="Your note"
              autoFocus
            />
            <span className="hint right">
              {Array.from(note).length}/{PING_NOTE_MAX}
            </span>
          </>
        )}
      </div>
      {blocked || waiting ? (
        <button type="button" className="btn wide big" disabled>
          Send to MD now
        </button>
      ) : (
        <SubmitButton className="btn wide big" pendingText="Sending…">
          Send to MD now
        </SubmitButton>
      )}
    </ActionForm>
  );
}

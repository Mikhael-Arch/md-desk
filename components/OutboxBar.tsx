"use client";
import { useState } from "react";
import { useOffline } from "@/lib/offline/hooks";
import { confirmEntry, discardEntry, recreateEntry, resolveEntry, retryEntry, syncNow } from "@/lib/offline/runtime";
import { core, type Entry } from "@/lib/offline/core";
import { savedLabel } from "@/lib/offline/when";
import Icon, { type IconName } from "./Icon";
import Sheet from "./Sheet";
import Banner from "./Banner";
import IconText from "./IconText";

const STATE_WORDS: Record<string, { icon: IconName; text: string }> = {
  waiting: { icon: "clock", text: "Waiting to send" },
  sending: { icon: "clock", text: "Sending…" },
  done: { icon: "check", text: "Sent" },
  failed: { icon: "alert", text: "Not saved" },
  confirm: { icon: "alert", text: "Needs your answer" },
  conflict: { icon: "alert", text: "Changed by someone else" },
  gone: { icon: "alert", text: "Deleted meanwhile" },
};

/** The buttons for a change that needs the person: Retry / Discard, Send / Don't send, Keep / Use yours, Re-create. */
function Choices({ e, big }: { e: Entry; big?: boolean }) {
  const b = `btn small${big ? " big" : ""}`;
  if (e.state === "failed")
    return (
      <div className="row">
        <button type="button" className={b} onClick={() => void retryEntry(e.id)}>
          <Icon name="refresh" size="sm" />
          Retry
        </button>
        <button type="button" className={`${b} ghost`} onClick={() => void discardEntry(e.id)}>Discard</button>
      </div>
    );
  if (e.state === "confirm")
    return (
      <div className="row">
        <button type="button" className={b} onClick={() => void confirmEntry(e.id, true)}>Send it</button>
        <button type="button" className={`${b} ghost`} onClick={() => void confirmEntry(e.id, false)}>Don&apos;t send</button>
      </div>
    );
  if (e.state === "conflict") {
    const c = e.result?.conflict;
    if (!c?.retry)
      return (
        <div className="row">
          <button type="button" className={b} onClick={() => void resolveEntry(e.id, false)}>OK</button>
        </div>
      );
    return (
      <div className="row">
        <button type="button" className={b} onClick={() => void resolveEntry(e.id, false)}>{c.keepLabel ?? "Keep theirs"}</button>
        <button type="button" className={`${b} ghost`} onClick={() => void resolveEntry(e.id, true)}>{c.useLabel ?? "Use yours"}</button>
      </div>
    );
  }
  if (e.state === "gone")
    return (
      <div className="row">
        {e.result?.recreate && (
          <button type="button" className={b} onClick={() => void recreateEntry(e.id, true)}>{e.result.recreate.label}</button>
        )}
        <button type="button" className={`${b} ghost`} onClick={() => void recreateEntry(e.id, false)}>OK</button>
      </div>
    );
  return null;
}

function messageOf(e: Entry): string {
  if (e.state === "failed") {
    const why = e.result?.error ?? "";
    return /^Not (saved|sent)\b/.test(why) ? why : `Not saved: ${why}`;
  }
  if (e.state === "confirm") return e.result?.message ?? "Still send it?";
  if (e.state === "conflict") return e.result?.conflict?.message ?? "Someone else changed this while you were offline.";
  if (e.state === "gone") return e.result?.message ?? "This was deleted while you were offline.";
  return "";
}

/**
 * - "3 changes waiting to send" (tap to see them);
 * - a message above the tab bar for each change that needs the person (not saved, a late reminder, a conflict,
 *   deleted meanwhile), with clear choices;
 * - "You've been signed out" (the changes are kept and sent after signing in).
 * `big`: the MD's screens (larger buttons).
 */
export default function OutboxBar({ big = false }: { big?: boolean }) {
  const s = useOffline();
  const [open, setOpen] = useState(false);
  if (!s.ready) return null;
  const waiting = core.waitingCount(s.entries);
  const attention = s.entries.filter((e) => e.state === "failed" || e.state === "confirm" || e.state === "conflict" || e.state === "gone");
  const shown = s.entries.filter((e) => !e.silent && e.state !== "done");
  return (
    <>
      {(s.signedOut || attention.length > 0 || waiting > 0) && (
        <div className="offline-stack">
          {s.signedOut && (
            <Banner icon="alert" tone="warn" className="outbox-signedout" as="div" role="alert">
              <span>
                You&apos;ve been signed out on this phone.{" "}
                {waiting > 0 ? `Your ${waiting} change${waiting === 1 ? " is" : "s are"} saved here and will be sent after you sign in.` : ""}
              </span>
              <div className="row">
                <a className="btn small" href="/login">Sign in</a>
              </div>
            </Banner>
          )}
          {attention.map((e) => (
            <Banner key={e.id} icon="alert" tone="warn" className={`outbox-attention${big ? " big-text" : ""}`} as="div" role="alert" testId="outbox-attention">
              <div className="hint">{e.label}</div>
              <p>{messageOf(e)}</p>
              <Choices e={e} big={big} />
            </Banner>
          ))}
          {waiting > 0 && (
            <button type="button" className={`outbox-pill${big ? " big" : ""}`} onClick={() => setOpen(true)} data-testid="outbox-pill">
              <IconText icon="clock">
                {waiting} change{waiting === 1 ? "" : "s"} waiting to send
              </IconText>
            </button>
          )}
        </div>
      )}
      {open && (
        <Sheet title="Changes on this phone" label="Changes waiting to send" onClose={() => setOpen(false)} cancelLabel="Close">
          <p className="hint">
            {s.online
              ? "They're being sent now, in the order you made them."
              : "You're offline. They're saved on this phone and will be sent, in the order you made them, as soon as you're back online."}
          </p>
          <ul className="outbox-list group">
            {shown.length === 0 && (
              <li className="hint with-icon">
                <IconText icon="check" size="xs">Nothing waiting. Everything has been sent.</IconText>
              </li>
            )}
            {shown.map((e) => {
              const w = STATE_WORDS[e.state];
              return (
                <li key={e.id} data-state={e.state}>
                  <b>{e.label}</b>
                  <div className="hint with-icon state">
                    {w && <Icon name={w.icon} size="xs" />}
                    {w?.text ?? e.state} · made {savedLabel(e.made_at)}
                  </div>
                  {messageOf(e) && <p className="hint">{messageOf(e)}</p>}
                  <Choices e={e} big={big} />
                </li>
              );
            })}
          </ul>
          {s.online && waiting > 0 && (
            <button type="button" className="btn wide" onClick={() => syncNow()}>
              <Icon name="send" size="sm" />
              Send now
            </button>
          )}
        </Sheet>
      )}
    </>
  );
}

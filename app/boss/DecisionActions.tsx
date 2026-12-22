"use client";
import { useState } from "react";
import { submitChange } from "@/lib/offline/runtime";
import { markOf, useEntriesFor } from "@/lib/offline/hooks";
import SyncMark from "@/components/SyncMark";
import Icon, { type IconName } from "@/components/Icon";
import Sheet from "@/components/Sheet";
import { localTime } from "@/lib/dates";

type Resp = "approve" | "discuss" | "delegate";
export type Answer = { response: Resp; delegateTo?: string | null; note?: string | null };

const LABEL: Record<Resp, string> = { approve: "Approved", discuss: "Discuss", delegate: "Delegated" };
const ICON: Record<Resp, IconName> = { approve: "check", discuss: "message", delegate: "forward" };
/**
 * The MD's Approve / Discuss / Delegate buttons (Discuss and Delegate open a small extra step), and their answer
 * once given, with "Change answer". The answer shows the moment they tap and is kept on their phone (clock) until it
 * reaches the server (check), even with no signal: it is sent when they're back online. If the server refuses it,
 * the buttons come back with the reason.
 */
export default function DecisionActions({
  id,
  title,
  owners,
  answer,
  at,
}: {
  id: string;
  title?: string;
  owners: string[];
  answer: Answer | null;
  /** When they answered (shown as "Approved 10:42"). */
  at?: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"pick" | "discuss" | "delegate">("pick");
  const [who, setWho] = useState("");
  const entries = useEntriesFor(id).filter((e) => e.op === "respond" || e.op === "changeAnswer");
  // Their latest answer on this phone that hasn't been refused wins over what the page showed.
  const latest = [...entries].reverse().find((e) => e.state === "waiting" || e.state === "sending" || e.state === "done");
  const shown: Answer | null = latest ? (latest.op === "respond" ? latest.effect?.answer ?? null : null) : answer;
  const mark = markOf(entries);
  const waiting = mark === "waiting";

  function save(next: Answer | null, fields: Record<string, string>) {
    setError(null);
    const before = mode;
    setMode("pick");
    const word = next ? LABEL[next.response] : "Change answer";
    void submitChange({
      op: next ? "respond" : "changeAnswer",
      fields,
      target: id,
      label: `${next?.response === "approve" ? "Approve" : next?.response === "discuss" ? "Discuss" : next ? `Delegate to ${next.delegateTo}` : word}${title ? `: ${title}` : ""}`,
      effect: { answer: next },
    }).then((r) => {
      if (r.kind === "failed") {
        setError(r.error);
        setMode(before); // back to where the MD was (the name picked is kept)
      }
    });
  }

  const answerWith = (response: Resp) => (fd: FormData) => {
    const note = String(fd.get("note") || "").trim();
    const delegateTo = response === "delegate" ? String(fd.get("delegate_to") || "").trim() : "";
    save(
      { response, delegateTo: delegateTo || null, note: note || null },
      { id, response, ...(note ? { note } : {}), ...(delegateTo ? { delegate_to: delegateTo } : {}) }
    );
  };

  const problem = error ? (
    <p className="form-error" role="alert">
      <span className="with-icon">
        <Icon name="alert" size="xs" />
        <span>{error}</span>
      </span>
    </p>
  ) : null;

  if (shown)
    return (
      <div className="answered">
        <div className="status-row">
          <span className={`status-line ${shown.response}`}>
            <Icon name={ICON[shown.response]} />
            <span>
              {LABEL[shown.response]}
              {shown.delegateTo && ` to ${shown.delegateTo}`}
            </span>
            {!latest && at && <span className="tnum">{localTime(at)}</span>}
          </span>
          <SyncMark state={mark === "attention" ? null : mark} />
        </div>
        {shown.note && <p className="md-note">“{shown.note}”</p>}
        {waiting && typeof navigator !== "undefined" && navigator.onLine === false && (
          <p className="hint saving-hint">Saved on your phone. It will be sent when you&apos;re back online.</p>
        )}
        <button className="btn quiet start" type="button" onClick={() => save(null, { id })}>
          Change answer
        </button>
        {problem}
      </div>
    );

  return (
    <>
      <div className="answer-buttons">
        <form action={answerWith("approve")}>
          <button type="submit" className="btn big approve">
            <Icon name="check" size="sm" />
            Approve
          </button>
        </form>
        <button type="button" className="btn ghost big discuss" onClick={() => setMode("discuss")}>
          Discuss
        </button>
        <button type="button" className="btn ghost big delegate" onClick={() => setMode("delegate")}>
          Delegate
        </button>
      </div>
      {problem}
      {mode === "discuss" && (
        <Sheet label="Discuss" title={title ? `Discuss · ${title}` : "Discuss"} onClose={() => setMode("pick")}>
          <form action={answerWith("discuss")} className="stack answer-form">
            <label htmlFor={`note-${id}`}>Add a short note (optional)</label>
            <textarea id={`note-${id}`} name="note" placeholder="e.g. Let's talk after the prayer meeting" maxLength={1000} />
            {problem}
            <button type="submit" className="btn big wide">
              <Icon name="message" size="sm" />
              Send
            </button>
          </form>
        </Sheet>
      )}
      {mode === "delegate" && (
        <Sheet label="Delegate" title={title ? `Delegate · ${title}` : "Delegate"} onClose={() => setMode("pick")}>
          <form action={answerWith("delegate")} className="stack answer-form">
            <label htmlFor={`who-${id}`}>Who should handle it?</label>
            {owners.length > 0 && (
              <div className="chips">
                {owners.map((o) => (
                  <button type="button" key={o} className={`chip ${who === o ? "on" : ""}`} onClick={() => setWho(o)}>
                    {o}
                  </button>
                ))}
              </div>
            )}
            <input
              id={`who-${id}`}
              name="delegate_to"
              value={who}
              onChange={(e) => setWho(e.target.value)}
              placeholder="Or type a name"
              required
              maxLength={100}
            />
            <textarea name="note" placeholder="Any instruction? (optional)" maxLength={1000} aria-label="Instruction (optional)" />
            {problem}
            <button type="submit" className="btn big wide">
              <Icon name="forward" size="sm" />
              Send
            </button>
          </form>
        </Sheet>
      )}
    </>
  );
}

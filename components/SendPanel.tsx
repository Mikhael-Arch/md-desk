"use client";
import { useState } from "react";
import ActionForm from "./ActionForm";
import SubmitButton from "./SubmitButton";
import { clock12, localTime, shortDate, todayLocal } from "@/lib/dates";
import { useEntriesFor } from "@/lib/offline/hooks";
import Banner from "./Banner";
import IconText from "./IconText";

export type SendPanelProps = {
  /** The plan's date, and today's (local). */
  date: string;
  today: string;
  itemCount: number;
  sent: boolean;
  scheduledAt: string | null;
  autoStatus: string | null;
  /** The default automatic time ("07:00"), and whether it is still ahead for this plan. */
  autoTime: string;
  autoTimeAhead: boolean;
};

/**
 * The lead EA's sending choices: Schedule for 7:00am (pre-selected for tomorrow's plan) / Send now / Don't schedule.
 * Once scheduled: "Will be sent automatically at 7:00 am" with Change and Cancel.
 */
export default function SendPanel(p: SendPanelProps) {
  const isTomorrow = p.date !== p.today;
  const [choice, setChoice] = useState<"schedule" | "now" | "none">(isTomorrow && p.autoTimeAhead ? "schedule" : "now");
  const [changing, setChanging] = useState(false);
  const word = isTomorrow ? "tomorrow's plan" : "the brief";
  const n = p.itemCount;
  const day = <input type="hidden" name="for_date" value={p.date} />;
  const target = `brief-${p.date}`;
  // Send / schedule tapped on this phone and not sent yet (offline): "Will send when you're back online."
  const queued = useEntriesFor(target).filter((e) => e.state === "waiting" || e.state === "sending");
  const queuedSend = queued.find((e) => e.op === "sendBrief");
  const queuedNote = queued.length > 0 && (
    <Banner icon="clock" tone="readonly" className="send-queued" role="status">
      {queuedSend ? "Will send when you're back online." : `${queued[queued.length - 1].label}: will be done when you're back online.`}
    </Banner>
  );

  const sendNow = (label: string, className = "btn wide big") => (
    <ActionForm op="sendBrief" target={target} label={`Send ${word} to the MD`} className="send-form">
      {day}
      {!p.sent && <input type="hidden" name="first_send" value="1" />}
      {n === 0 ? (
        <button className={className} type="button" disabled>
          Add items before sending
        </button>
      ) : (
        <SubmitButton className={className} pendingText="Sending…">
          {label}
        </SubmitButton>
      )}
    </ActionForm>
  );

  if (p.sent)
    return (
      <>
        {queuedNote}
        {sendNow(`Re-send to MD (${n})`)}
      </>
    );

  const changeForm = (
    <ActionForm op="scheduleBrief" target={target} label={`Schedule ${word}`} className="stack schedule-change" onSuccess={() => setChanging(false)}>
      {day}
      <div className="grid2">
        <select name="send_day" defaultValue={p.date} aria-label="Day to send">
          {isTomorrow && <option value={p.today}>Tonight ({shortDate(p.today)})</option>}
          <option value={p.date}>
            {isTomorrow ? "Tomorrow" : "Today"} ({shortDate(p.date)})
          </option>
        </select>
        <input
          name="send_time"
          type="time"
          required
          aria-label="Time to send"
          defaultValue={p.scheduledAt ? localTime(p.scheduledAt) : p.autoTime}
        />
      </div>
      <div className="grid2">
        <button type="button" className="btn quiet" onClick={() => setChanging(false)}>
          Back
        </button>
        <SubmitButton className="btn">Save time</SubmitButton>
      </div>
    </ActionForm>
  );

  if (p.scheduledAt) {
    return (
      <div className="schedule-box" data-testid="schedule-box">
        {queuedNote}
        <p className="schedule-line status-line st-ok">
          <IconText icon="clock">
            <b>Will be sent automatically at {clock12(localTime(p.scheduledAt))}</b>
            {` ${dayOfMoment(p.scheduledAt, p.today, p.date)}`}
          </IconText>
        </p>
        <p className="hint">You can keep editing until then: the latest version is sent.{n === 0 ? " It won't be sent if it's still empty." : ""}</p>
        {changing ? (
          changeForm
        ) : (
          <div className="grid2">
            <button type="button" className="btn quiet" onClick={() => setChanging(true)}>
              Change
            </button>
            <ActionForm op="cancelSchedule" target={target} label={`Cancel the automatic send of ${word}`}>
              {day}
              <SubmitButton className="btn quiet wide danger-text" pendingText="Cancelling…">
                Cancel
              </SubmitButton>
            </ActionForm>
          </div>
        )}
        <div>{sendNow(isTomorrow ? `Send now instead (${n})` : `Send brief to MD now (${n})`, "btn ghost wide")}</div>
      </div>
    );
  }

  // Today's plan when the automatic time has passed: just the Send button, as before.
  if (!isTomorrow && !p.autoTimeAhead)
    return (
      <>
        {queuedNote}
        {p.autoStatus === "empty" && <AutoEmpty />}
        {sendNow(`Send brief to MD (${n})`)}
      </>
    );

  const options: { key: typeof choice; label: string; hint: string }[] = [
    { key: "schedule", label: `Schedule for ${clock12(p.autoTime)}`, hint: `Sent automatically at ${clock12(p.autoTime)} ${isTomorrow ? "tomorrow" : "today"}.` },
    {
      key: "now",
      label: "Send now",
      hint: isTomorrow ? `The MD sees it tonight, labelled “Tomorrow · ${shortDate(p.date)}”.` : "The MD gets it straight away.",
    },
    { key: "none", label: "Don't schedule", hint: "Nothing is sent. Send it yourself in the morning." },
  ];
  return (
    <div className="send-choices">
      {queuedNote}
      {p.autoStatus === "empty" && <AutoEmpty />}
      {isTomorrow && <p className="hint">Not scheduled yet. How should {word} reach the MD?</p>}
      <div className="choices" role="radiogroup" aria-label="How to send">
        {options.map((o) => (
          <label key={o.key} className={`choice ${choice === o.key ? "on" : ""}`}>
            <input type="radio" name="send_choice" checked={choice === o.key} onChange={() => setChoice(o.key)} />
            <span>
              <b>{o.label}</b>
              <br />
              <span className="hint">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {choice === "schedule" &&
        (changing ? (
          changeForm
        ) : (
          <>
            <ActionForm op="scheduleBrief" target={target} label={`Schedule ${word}`} className="send-form">
              {day}
              <SubmitButton className="btn wide big" pendingText="Scheduling…">
                Schedule for {clock12(p.autoTime)}
              </SubmitButton>
            </ActionForm>
            <button type="button" className="btn quiet small" onClick={() => setChanging(true)}>
              Pick another time
            </button>
          </>
        ))}
      {choice === "now" && sendNow(isTomorrow ? `Send to MD now (${n})` : `Send brief to MD (${n})`)}
      {choice === "none" && <p className="hint center">Not scheduled. Remember to send it in the morning.</p>}
    </div>
  );
}

function AutoEmpty() {
  return (
    <Banner icon="alert" tone="warn">
      The automatic send was cancelled because the plan was empty at that time. Add items and send it.
    </Banner>
  );
}

/** "tonight", "tomorrow" or "today" for the scheduled moment. */
function dayOfMoment(iso: string, today: string, planDate: string): string {
  const d = todayLocal(new Date(iso));
  if (d === today) return planDate === today ? "today" : "tonight";
  return d === planDate && planDate !== today ? `tomorrow (${shortDate(planDate)})` : `on ${shortDate(d)}`;
}

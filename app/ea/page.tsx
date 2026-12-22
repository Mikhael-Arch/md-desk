import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { addDays, clock12, localDateTimeUtc, localTime, parseDay, prettyDate, shortDate, todayLocal } from "@/lib/dates";
import { carryOverCandidates, getBrief, itemTime, RESPONSE_LABEL, type BriefItem } from "@/lib/data";
import { actorOf, addedBy, getPeople, isLead, personName, stampLabel } from "@/lib/team";
import { getTimes } from "@/lib/schedule";
import PushSetup from "@/components/PushSetup";
import ActionForm from "@/components/ActionForm";
import ConfirmButton from "@/components/ConfirmButton";
import SubmitButton from "@/components/SubmitButton";
import Disclosure from "@/components/Disclosure";
import { groupMoves, movedLine, pingExtras, pingView } from "@/lib/item-view";
import { EaItemExtras, MovedBlock } from "@/components/EaItemExtras";
import Greeting from "@/components/Greeting";
import LiveItem from "@/components/LiveItem";
import LiveForm from "@/components/LiveForm";
import PendingItems from "@/components/PendingItems";
import SendPanel from "@/components/SendPanel";
import PendingText from "@/components/PendingText";
import { AddItemForm } from "./AddItemForm";
import { KindFields } from "./KindFields";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import QuickAddButton from "@/components/QuickAddButton";
import { ANSWER_ICON } from "@/components/DayView";
import Banner from "@/components/Banner";
import IconText from "@/components/IconText";
import { welcomeChecklist } from "@/lib/setup";
import WelcomeChecklist from "./WelcomeChecklist";

export const dynamic = "force-dynamic";

export default async function EATodayPage({ searchParams }: { searchParams: Promise<{ day?: string }> }) {
  const me = await requireRole("ea", "co_ea");
  const a = actorOf(me);
  const lead = isLead(a);
  const today = todayLocal();
  const day = parseDay((await searchParams).day);
  const date = day === "tomorrow" ? addDays(today, 1) : today;
  const isTomorrow = day === "tomorrow";
  // Everything in one round: the plan (with its moved meetings' history), what can be carried over,
  // the team's names, today's pings and the automatic times. Each is one database trip, all at once.
  const [{ brief, items, moves }, carry, people, pings, times, welcome] = await Promise.all([
    getBrief(date),
    lead ? carryOverCandidates(date) : null,
    getPeople(),
    pingExtras(today),
    lead ? getTimes() : null,
    lead ? welcomeChecklist() : null,
  ]);
  const extras = { ...pings, moves: groupMoves(moves) };
  const decisions = items.filter((i) => i.kind === "decision");
  const answered = decisions.filter((i) => i.response).length;
  const sent = !!brief?.sent_at;
  const canChange = (i: BriefItem) => lead || (addedBy(a, i) && !sent);
  const dayName = isTomorrow ? "tomorrow" : "today";
  const greetName = lead ? (people.leadName === "the lead EA" ? null : people.leadName) : a.name;
  const changedBy = (i: BriefItem) => {
    const n = i.updated_by ? personName(i.updated_by, i.updated_by_member, a, people) : personName(i.created_by, i.created_by_member, a, people);
    return n === "me" ? "you, on another device" : n;
  };
  const autoTimeAhead = !!times && localDateTimeUtc(date, times.autoSend).getTime() > Date.now();

  const summary = [
    `${items.length} item${items.length === 1 ? "" : "s"}`,
    sent
      ? `Sent ${localTime(brief!.sent_at)}${decisions.length ? ` · ${answered} of ${decisions.length} answered` : ""}`
      : brief?.scheduled_send_at
        ? `Scheduled for ${clock12(localTime(brief.scheduled_send_at))}`
        : "Not sent yet",
  ].join(" · ");

  const row = (i: BriefItem) => (
    <LiveItem
      className={`item kind-${i.kind}${i.kind === "meeting" ? " timed" : ""}`}
      key={i.id}
      id={`item-${i.id}`}
      oid={i.id}
      title={i.title}
      sig={`${i.version ?? 1}:${i.response ?? ""}:${i.updated_at ?? ""}`}
    >
      {i.kind === "meeting" && (
        <div className={`time${i.start_time || i.time_label ? "" : " none"}`}>{i.start_time ? clock12(i.start_time) : i.time_label || "–"}</div>
      )}
      {((i.kind !== "meeting" && itemTime(i)) || (i.kind === "meeting" && i.start_time && i.time_label) || i.location || i.carried_from) && (
        <div className="meta">
          {i.kind !== "meeting" && itemTime(i) && <span className="tnum">{itemTime(i)}</span>}
          {i.kind === "meeting" && i.start_time && i.time_label && <span>{i.time_label}</span>}
          {i.location && (
            <span className="loc">
              <IconText icon="pin" size="xs">{i.location}</IconText>
            </span>
          )}
          {i.carried_from && <span className="pill">Carried over</span>}
        </div>
      )}
      <div className="title">
        <PendingText oid={i.id} field="title">{i.title}</PendingText>
      </div>
      {i.kind === "meeting" && (
        <MovedBlock moved={movedLine(extras.moves.get(i.id), a, people)} now={i.start_time ? clock12(i.start_time) : itemTime(i)} />
      )}
      {i.detail && (
        <div className="detail">
          <PendingText oid={i.id} field="detail">{i.detail}</PendingText>
        </div>
      )}
      <div className="by">{stampLabel(i, a, people)}</div>
      {i.kind === "meeting" && (
        <EaItemExtras
          item={{ kind: "meeting", id: i.id, title: i.title, date, time: i.start_time?.slice(0, 5) ?? null }}
          ping={extras.pings.has(i.id) ? pingView(extras.pings.get(i.id)!, a, people) : null}
          blocked={sent ? null : "The brief hasn't been sent yet, so the MD can't see this meeting. Send the brief first."}
          mdPhoneOff={extras.mdPhoneOff}
          mdAddress={extras.mdAddress}
          canMove
        />
      )}
      {i.kind === "decision" && (
        <div className="answer">
          {i.response ? (
            <>
              <span className={`status-line ${i.response}`}>
                <Icon name={ANSWER_ICON[i.response]} size="sm" />
                <span>
                  MD: {RESPONSE_LABEL[i.response]}
                  {i.delegate_to && ` to ${i.delegate_to}`}
                </span>
                {i.responded_at && <span className="hint tnum">{localTime(i.responded_at)}</span>}
              </span>
              {i.response_note && <p className="md-note">“{i.response_note}”</p>}
              {i.response === "delegate" && i.follow_up_task_id && <p className="hint">Added to Follow-ups.</p>}
            </>
          ) : (
            <span className="hint with-icon">
              <IconText icon="clock" size="xs">{sent ? "Waiting for the MD" : "Not sent yet"}</IconText>
            </span>
          )}
        </div>
      )}
      {canChange(i) && (
        <Disclosure
          summary={
            <>
              <Icon name="pencil" size="xs" />
              Edit
            </>
          }
        >
          <LiveForm sig={`${i.version ?? 1}`} changedBy={changedBy(i)}>
            <ActionForm op="updateItem" captureBase className="stack" reset={false} successToast="Saved">
              <input type="hidden" name="id" value={i.id} />
              <input type="hidden" name="for_date" value={date} />
              <input type="hidden" name="version" value={i.version ?? 1} />
              <KindFields item={i} />
              <SubmitButton className="btn">Save changes</SubmitButton>
            </ActionForm>
          </LiveForm>
          <div className="row">
            {lead && i.response && (
              <ActionForm op="clearResponse" base={{ values: { response: i.response ?? "", responded_at: i.responded_at ?? "" } }}>
                <input type="hidden" name="id" value={i.id} />
                <ConfirmButton message="Clear the MD's answer so they can answer again?">Clear MD&apos;s answer</ConfirmButton>
              </ActionForm>
            )}
            <ActionForm op="removeItem">
              <input type="hidden" name="id" value={i.id} />
              <ConfirmButton message={`Remove “${i.title}” from ${dayName}'s brief?`} className="btn quiet small danger-text">
                Remove
              </ConfirmButton>
            </ActionForm>
          </div>
        </Disclosure>
      )}
    </LiveItem>
  );
  const KINDS = [
    { kind: "decision", label: "Decisions" },
    { kind: "meeting", label: "Meetings" },
    { kind: "fyi", label: "For your information" },
  ] as const;

  return (
    // Keyed by the day: switching Today ⇄ Tomorrow starts every form and choice afresh for that day.
    <main key={date}>
      <AppHeader
        date={
          <>
            {!lead && <b>EA · {a.name} · </b>}
            {prettyDate(date)}
          </>
        }
        title={<Greeting name={greetName} />}
        titleClassName="greet-line"
        summary={summary}
        actions={<QuickAddButton />}
      >
        <nav className="segmented day-switch" aria-label="Which day">
          <Link href="/ea" className={!isTomorrow ? "active" : ""} aria-current={!isTomorrow ? "page" : undefined}>
            Today
          </Link>
          <Link href="/ea?day=tomorrow" className={isTomorrow ? "active" : ""} aria-current={isTomorrow ? "page" : undefined}>
            Tomorrow
          </Link>
        </nav>
      </AppHeader>
      {welcome && <WelcomeChecklist welcome={welcome} />}
      <PushSetup />

      {carry && carry.items.length > 0 && carry.from && (
        <Group label="Carry over" className="carry">
          <div className="stack">
            <p>
              <b className="tnum">{carry.items.length}</b> {carry.unsent ? "unsent item" : "open decision"}
              {carry.items.length === 1 ? "" : "s"} from {carry.from === today ? "today" : shortDate(carry.from)}
              {carry.unsent ? (carry.from === today ? " (today's brief hasn't been sent)." : " (that brief was never sent).") : " (no answer yet, or marked Discuss)."}
            </p>
            <ul className="day-lines">
              {carry.items.slice(0, 5).map((i) => (
                <li key={i.id}>{i.title}</li>
              ))}
            </ul>
            <ActionForm op="carryOver" label={`Carry over to ${dayName}`}>
              <input type="hidden" name="for_date" value={date} />
              <SubmitButton className="btn ghost wide" pendingText="Carrying over…">
                Carry over to {dayName}
              </SubmitButton>
            </ActionForm>
          </div>
        </Group>
      )}

      {!lead && (
        <p className="hint section">
          Add anything the MD told you: it goes straight into {dayName}&apos;s brief, and {people.leadName} is notified.
          {sent ? " The brief has been sent, so new items reach the MD when it's re-sent." : " You can edit or remove your own items until the brief is sent."}
        </p>
      )}

      {lead ? (
        <Group label="Note for the MD">
          <LiveForm sig={brief?.note ?? ""} changedBy="you, on another device">
            <ActionForm op="saveNote" target={`brief-${date}`} className="stack" reset={false} successToast="Note saved">
              <input type="hidden" name="for_date" value={date} />
              <textarea name="note" placeholder="Short note for the MD at the top (optional)" defaultValue={brief?.note ?? ""} aria-label="Note for the MD" maxLength={1000} />
              <div className="row">
                <SubmitButton className="btn ghost small">Save note</SubmitButton>
              </div>
            </ActionForm>
          </LiveForm>
        </Group>
      ) : (
        brief?.note && (
          <Banner icon="note" tone="note" as="div">
            {brief.note}
          </Banner>
        )
      )}

      <div className="items">
        {items.length === 0 && (
          <Group label={`${isTomorrow ? "Tomorrow's" : "Today's"} brief`}>
            <p className="empty">No items yet. Add the first one below, or with the + at the top.</p>
          </Group>
        )}
        {KINDS.map(({ kind, label }) => {
          const list = items.filter((i) => i.kind === kind);
          if (list.length === 0) return null;
          return (
            <Group key={kind} label={label} className={`sec-${kind}`}>
              {list.map(row)}
            </Group>
          );
        })}
        <div className="group pending-group section">
          <PendingItems list={`brief-${date}`} kind="item" />
        </div>
      </div>

      <section className="section">
        <Disclosure
          className="add"
          summaryClassName="btn ghost wide"
          summary={
            <>
              <Icon name="plus" size="sm" />
              Add to brief
            </>
          }
          defaultOpen={items.length === 0}
        >
          <div className="group">
            <AddItemForm date={date} buttonLabel={isTomorrow ? "Add to tomorrow's brief" : "Add to brief"}>
              <KindFields />
            </AddItemForm>
          </div>
        </Disclosure>
      </section>

      <Group label="Send to the MD">
        {lead && times ? (
          <SendPanel
            date={date}
            today={today}
            itemCount={items.length}
            sent={sent}
            scheduledAt={brief?.scheduled_send_at ?? null}
            autoStatus={brief?.auto_send_status ?? null}
            autoTime={times.autoSend}
            autoTimeAhead={autoTimeAhead}
          />
        ) : (
          <p className="hint">
            {sent
              ? `Sent to the MD at ${localTime(brief!.sent_at)}.`
              : brief?.scheduled_send_at
                ? `Will be sent automatically at ${clock12(localTime(brief.scheduled_send_at))}.`
                : "Not sent yet."}{" "}
            Only {people.leadName} can send, schedule or re-send the brief.
          </p>
        )}
      </Group>
    </main>
  );
}

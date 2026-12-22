import { clock12 } from "@/lib/dates";
import { whenLabel } from "@/lib/reschedule";
import { movedLine, pingExtras, pingView } from "@/lib/item-view";
import { timeChangesFor } from "@/lib/pings";
import LiveItem from "@/components/LiveItem";
import LiveForm from "@/components/LiveForm";
import PendingItems from "@/components/PendingItems";
import AddTaskForm from "./AddTaskForm";
import { EaItemExtras, MovedBlock } from "@/components/EaItemExtras";
import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { localDateTime, prettyDate, relativeDate, todayLocal } from "@/lib/dates";
import { isOverdue, knownOwners, sortTasks, STATUS_LABEL, type Task } from "@/lib/data";
import { actorOf, addedBy, getPeople, isLead, personName, stampLabel } from "@/lib/team";
import ActionForm from "@/components/ActionForm";
import ConfirmButton from "@/components/ConfirmButton";
import Disclosure from "@/components/Disclosure";
import SubmitButton from "@/components/SubmitButton";
import OwnerList from "@/components/OwnerList";
import PendingText from "@/components/PendingText";
import AppHeader from "@/components/AppHeader";
import Icon from "@/components/Icon";
import QuickAddButton, { AddFirst } from "@/components/QuickAddButton";
import IconText from "@/components/IconText";

export const dynamic = "force-dynamic";

const FILTERS = [
  { key: "open", label: "Open" },
  { key: "done", label: "Done" },
  { key: "all", label: "All" },
] as const;
const PAGE = 50;

function TaskFields({ t }: { t?: Task }) {
  return (
    <>
      <input name="title" placeholder="What needs to happen" required defaultValue={t?.title ?? ""} aria-label="Title" maxLength={300} />
      <textarea name="detail" placeholder="Details (optional)" defaultValue={t?.detail ?? ""} aria-label="Details" maxLength={4000} />
      <div className="grid2">
        <input name="owner" list="owners" placeholder="Who (e.g. Chris, HR)" defaultValue={t?.owner ?? ""} aria-label="Owner" maxLength={100} />
        <input name="due_date" type="date" defaultValue={t?.due_date ?? ""} aria-label="Due date" />
      </div>
      <div className="grid2">
        <label className="field">
          <span className="hint">Due time (optional)</span>
          <input name="due_time" type="time" defaultValue={t?.due_time?.slice(0, 5) ?? ""} aria-label="Due time" />
        </label>
        <label className="check switch">
          <input type="hidden" name="cal_field" value="1" />
          <input type="checkbox" name="on_md_calendar" defaultChecked={t?.on_md_calendar !== false} />
          On MD&apos;s calendar
        </label>
      </div>
      <div className="grid2">
        <select name="priority" defaultValue={t?.priority ?? "normal"} aria-label="Priority">
          <option value="high">High priority</option>
          <option value="normal">Normal</option>
          <option value="low">Low</option>
        </select>
        <input name="source" placeholder="Source (voice note, meeting)" defaultValue={t?.source ?? ""} aria-label="Source" maxLength={100} />
      </div>
    </>
  );
}

export default async function FollowUpsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; owner?: string; by?: string; limit?: string }>;
}) {
  const me = await requireRole("ea", "co_ea");
  const a = actorOf(me);
  const sp = await searchParams;
  const show = (["open", "done", "all"] as const).find((x) => x === sp.show) ?? "open";
  const owner = typeof sp.owner === "string" ? sp.owner.slice(0, 100) : undefined;
  const by = (["me", "ea", "co_ea", "boss"] as const).find((x) => x === sp.by);
  const limit = Math.min(Math.max(Number(sp.limit) || PAGE, PAGE), 1000);
  const today = todayLocal();

  // The same filters for the list and its counts.
  type Q = ReturnType<ReturnType<typeof db>["from"]>;
  const filtered = <T,>(q: T): T => {
    let f = q as unknown as ReturnType<Q["select"]>;
    if (owner) f = f.eq("owner", owner);
    if (by === "me") {
      f = f.eq("created_by", a.role);
      if (a.memberId) f = f.eq("created_by_member", a.memberId);
    } else if (by) f = f.eq("created_by", by);
    return f as unknown as T;
  };
  let q = filtered(db().from("tasks").select("*"));
  // Always paged (50 at a time): a long list of old open follow-ups must not make the page slow.
  if (show === "open") q = q.neq("status", "done").order("due_date", { ascending: true, nullsFirst: false }).order("created_at").limit(limit);
  if (show === "done") q = q.eq("status", "done").order("done_at", { ascending: false }).limit(limit);
  if (show === "all") q = q.order("created_at", { ascending: false }).limit(limit);
  const openCount = filtered(db().from("tasks").select("id", { count: "exact", head: true })).neq("status", "done");
  const overdueQ = filtered(db().from("tasks").select("id", { count: "exact", head: true })).neq("status", "done").lt("due_date", today);
  const [raw, owners, people, openRes, overdueRes, pingInfo] = await Promise.all([
    q.then((r) => must(r, "load follow-ups") as Task[]),
    knownOwners(30),
    getPeople(),
    openCount,
    overdueQ,
    pingExtras(today),
  ]);
  const tasks = show === "open" ? sortTasks(raw) : raw;
  // Only moved follow-ups need their history: one more trip, and only when there are any.
  const movedIds = tasks.filter((t) => t.moved_at && t.status !== "done").map((t) => t.id);
  const extras = { ...pingInfo, moves: movedIds.length ? await timeChangesFor(movedIds) : new Map() };
  const changedBy = (t: Task) => {
    const n = t.updated_by ? personName(t.updated_by, t.updated_by_member, a, people) : personName(t.created_by, t.created_by_member, a, people);
    return n === "me" ? "you, on another device" : n;
  };
  const overdueCount = overdueRes.count ?? 0;
  const totalOpen = openRes.count ?? 0;
  const otherName = isLead(a) ? [...people.members.values()][0] : people.leadName;
  const link = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { show, owner, by, ...p };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    return `/ea/followups?${u}`;
  };

  return (
    <main>
      <AppHeader
        date={prettyDate(today)}
        title="Follow-ups"
        summary={`${totalOpen} open${overdueCount > 0 ? ` · ${overdueCount} overdue` : ""}`}
        actions={<QuickAddButton />}
      >
        <div className="segmented" role="tablist">
          {FILTERS.map((f) => (
            <Link key={f.key} href={link({ show: f.key, limit: undefined })} className={show === f.key ? "active" : ""} role="tab" aria-selected={show === f.key}>
              {f.label}
            </Link>
          ))}
        </div>
      </AppHeader>

      <div className="chips by-filter" aria-label="Added by">
        <span className="hint">Added by</span>
        <Link className={`chip ${!by ? "on" : ""}`} href={link({ by: undefined })}>Anyone</Link>
        <Link className={`chip ${by === "me" ? "on" : ""}`} href={link({ by: "me" })}>Me</Link>
        {otherName && (
          <Link className={`chip ${by === (isLead(a) ? "co_ea" : "ea") ? "on" : ""}`} href={link({ by: isLead(a) ? "co_ea" : "ea" })}>
            {otherName}
          </Link>
        )}
        <Link className={`chip ${by === "boss" ? "on" : ""}`} href={link({ by: "boss" })}>MD</Link>
      </div>
      {owner && (
        <p className="hint section">
          Showing only <b>{owner}</b>. <Link href={link({ owner: undefined })}>Show everyone</Link>
        </p>
      )}

      <Disclosure
        className="add card-like"
        summaryClassName="btn ghost wide"
        summary={
          <>
            <Icon name="plus" size="sm" />
            New follow-up
          </>
        }
      >
        <AddTaskForm>
          <TaskFields />
        </AddTaskForm>
      </Disclosure>

      <section className="section">
        <h2 className="group-label">
          {show === "open" ? "Open" : show === "done" ? "Done" : "All follow-ups"}
          {show === "open" && overdueCount > 0 && <span className="pill high tnum">{overdueCount} overdue</span>}
        </h2>
        <div className="group">
        {tasks.length === 0 && (
          <div className="empty-state empty">
            <span>{show === "done" ? "Nothing marked done yet." : owner || by ? "Nothing here for this filter." : "No follow-ups yet."}</span>
            {show !== "done" && !owner && !by && <AddFirst tab="task">Add a follow-up</AddFirst>}
          </div>
        )}
        {tasks.map((t) => {
          const overdue = isOverdue(t, today);
          const mine = isLead(a) || addedBy(a, t);
          const timed = !!(t.due_date && t.due_time);
          return (
            <LiveItem
              className={`item${timed ? " timed" : ""} ${t.status === "done" ? "is-done" : ""}`}
              key={t.id}
              id={`task-${t.id}`}
              oid={t.id}
              title={t.title}
              sig={`${t.version ?? 1}:${t.status}:${t.updated_at ?? ""}`}
            >
              {timed && <div className={`time${overdue ? " overdue" : ""}`}>{clock12(t.due_time)}</div>}
              <div className="meta">
                <span>{t.owner ? <Link href={link({ owner: t.owner })}>{t.owner}</Link> : "Unassigned"}</span>
                {t.due_date && (
                  <span className={overdue ? "overdue" : ""}>
                    {overdue ? "overdue, was due " : "due "}
                    {relativeDate(t.due_date, today)}
                  </span>
                )}
                {t.source && <span>{t.source}</span>}
                {t.on_md_calendar === false && <span className="pill internal">Internal</span>}
              </div>
              <div className="title">
                <PendingText oid={t.id} field="title">{t.title}</PendingText> {t.priority === "high" && <span className="pill high">High</span>}
                {t.status !== "open" && t.status !== "done" && <span className={`pill st-${t.status}`}>{STATUS_LABEL[t.status]}</span>}
              </div>
              {t.status !== "done" && t.due_date && (
                <MovedBlock moved={movedLine(extras.moves.get(t.id), a, people)} now={whenLabel(t.due_date, t.due_time?.slice(0, 5), today)} />
              )}
              {t.detail && (
                <div className="detail">
                  <PendingText oid={t.id} field="detail">{t.detail}</PendingText>
                </div>
              )}
              <div className="by">
                {stampLabel(t, a, people)}
                {t.due_date && t.status !== "done" && (
                  <>
                    {" · "}
                    <a href={`/api/calendar/item?kind=followup&id=${t.id}`}>Add to calendar</a>
                  </>
                )}
              </div>
              {t.status === "done" && t.done_at && (
                <div className="hint with-icon st-ok">
                  <IconText icon="check" size="xs">Done {localDateTime(t.done_at)}</IconText>
                </div>
              )}

              <div className="item-actions">
                <ActionForm op="setTaskStatus" base={{ values: { status: t.status } }} optimisticItemClass={t.status === "done" ? "opt-reopen" : "is-done"}>
                  <input type="hidden" name="id" value={t.id} />
                  {t.status === "done" ? (
                    <>
                      <input type="hidden" name="status" value="open" />
                      <SubmitButton className="btn ghost small" pendingText="Reopening…">Reopen</SubmitButton>
                    </>
                  ) : (
                    <>
                      <input type="hidden" name="status" value="done" />
                      <SubmitButton className="btn small" pendingText="Saving…">
                        <Icon name="check" size="sm" />
                        Done
                      </SubmitButton>
                    </>
                  )}
                </ActionForm>
                {t.status !== "done" && t.status !== "in_progress" && (
                  <ActionForm op="setTaskStatus" base={{ values: { status: t.status } }} optimisticItemClass="opt-in-progress">
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="status" value="in_progress" />
                    <SubmitButton className="btn ghost small" pendingText="Saving…">In progress</SubmitButton>
                  </ActionForm>
                )}
              </div>
              {t.status !== "done" && (
                <EaItemExtras
                  item={{ kind: "followup", id: t.id, title: t.title, date: t.due_date, time: t.due_time?.slice(0, 5) ?? null }}
                  ping={extras.pings.has(t.id) ? pingView(extras.pings.get(t.id)!, a, people) : null}
                  blocked={t.on_md_calendar === false ? "This follow-up is internal, so the MD can't see it. Switch on “On MD's calendar” first." : null}
                  mdPhoneOff={extras.mdPhoneOff}
          mdAddress={extras.mdAddress}
                  canMove
                />
              )}

              {mine && (
                <Disclosure
                  summary={
                    <>
                      <Icon name="pencil" size="xs" />
                      Edit
                    </>
                  }
                >
                  <LiveForm sig={`${t.version ?? 1}`} changedBy={changedBy(t)}>
                  <ActionForm op="updateTask" captureBase className="stack" reset={false} successToast="Saved">
                    <input type="hidden" name="id" value={t.id} />
                    <input type="hidden" name="version" value={t.version ?? 1} />
                    <TaskFields t={t} />
                    <label className="field">
                      <span className="field-label">Status</span>
                      <select name="status" defaultValue={t.status} aria-label="Status">
                        <option value="open">Open</option>
                        <option value="in_progress">In progress</option>
                        <option value="blocked">Blocked</option>
                        <option value="done">Done</option>
                      </select>
                    </label>
                    <SubmitButton className="btn">Save changes</SubmitButton>
                  </ActionForm>
                  </LiveForm>
                  <ActionForm op="deleteTask" className="row">
                    <input type="hidden" name="id" value={t.id} />
                    <ConfirmButton message={`Delete “${t.title}”?`} className="btn quiet small danger-text">
                      Delete
                    </ConfirmButton>
                  </ActionForm>
                </Disclosure>
              )}
            </LiveItem>
          );
        })}
        <PendingItems list="tasks" kind="task" />
        </div>
        {(show === "open" ? totalOpen > tasks.length : tasks.length === limit) && (
          <Link className="btn quiet wide" href={link({ limit: String(limit + PAGE) })}>
            Show more{show === "open" ? ` (${totalOpen - tasks.length} more)` : ""}
          </Link>
        )}
      </section>
      <OwnerList owners={owners} />
    </main>
  );
}

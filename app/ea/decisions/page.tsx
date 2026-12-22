import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { prettyDate, shortDate, todayLocal } from "@/lib/dates";
import { knownOwners, STATUS_LABEL, type Decision, type Task } from "@/lib/data";
import { actorOf, addedBy, getPeople, isLead, stampLabel } from "@/lib/team";
import ActionForm from "@/components/ActionForm";
import ConfirmButton from "@/components/ConfirmButton";
import Disclosure from "@/components/Disclosure";
import SubmitButton from "@/components/SubmitButton";
import OwnerList from "@/components/OwnerList";
import LiveItem from "@/components/LiveItem";
import PendingItems from "@/components/PendingItems";
import PendingText from "@/components/PendingText";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import QuickAddButton from "@/components/QuickAddButton";

export const dynamic = "force-dynamic";

export default async function DecisionsPage({ searchParams }: { searchParams: Promise<{ limit?: string }> }) {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const limit = Math.min(Math.max(Number((await searchParams).limit) || 30, 30), 1000);
  const today = todayLocal();
  const decisions = must(
    await db().from("decisions").select("*").order("decided_on", { ascending: false }).order("created_at", { ascending: false }).limit(limit),
    "load decisions"
  ) as Decision[];
  const taskIds = decisions.map((d) => d.follow_up_task_id).filter(Boolean) as string[];
  const tasks = taskIds.length
    ? (must(await db().from("tasks").select("id, status").in("id", taskIds), "load follow-ups") as Pick<Task, "id" | "status">[])
    : [];
  const statusOf = new Map(tasks.map((t) => [t.id, t.status]));
  const [owners, people] = await Promise.all([knownOwners(30), getPeople()]);

  return (
    <main>
      <AppHeader date={prettyDate(today)} title="Decisions" summary="What was decided, and who acts on it" actions={<QuickAddButton />} />

      <Group label="Log a decision">
        <ActionForm
          op="addDecision"
          makesItem
          className="stack"
          successToast="Decision logged"
          pendingList="decisions"
          previewFrom={{ title: ["decision"], meta: "Today" }}
        >
          <label className="field">
            <span className="field-label">Decision</span>
            <input name="decision" placeholder="What was decided" required aria-label="Decision" maxLength={500} />
          </label>
          <label className="field">
            <span className="field-label">Context</span>
            <textarea name="context" placeholder="Meeting, who was there" aria-label="Context" maxLength={4000} />
          </label>
          <div className="grid2">
            <label className="field">
              <span className="field-label">Who acts on it</span>
              <input name="owner" list="owners" placeholder="Name" aria-label="Owner" maxLength={100} />
            </label>
            <label className="field">
              <span className="field-label">Follow-up due</span>
              <input name="due_date" type="date" aria-label="Due date for the follow-up" />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" name="make_task" defaultChecked />
            Also add as a follow-up
          </label>
          <SubmitButton className="btn">Log decision</SubmitButton>
        </ActionForm>
      </Group>

      <section className="section">
        <h2 className="group-label">Log</h2>
        <div className="group">
        {decisions.length === 0 && <p className="empty">No decisions logged yet.</p>}
        <PendingItems list="decisions" />
        {decisions.map((d) => {
          const st = d.follow_up_task_id ? statusOf.get(d.follow_up_task_id) : undefined;
          return (
            <LiveItem className="item" key={d.id} oid={d.id} title={d.decision} sig={`${d.version ?? 1}`}>
              <div className="meta">
                <span className="tnum">{d.decided_on === today ? "Today" : shortDate(d.decided_on)}</span>
                {d.owner && <span>{d.owner}</span>}
              </div>
              <div className="title">
                <PendingText oid={d.id} field="title">{d.decision}</PendingText>
              </div>
              {d.context && (
                <div className="detail">
                  <PendingText oid={d.id} field="detail">{d.context}</PendingText>
                </div>
              )}
              <div className="by">{stampLabel(d, a, people)}</div>
              {st && (
                <div className="hint">
                  Follow-up: <span className={`pill st-${st}`}>{STATUS_LABEL[st]}</span>
                </div>
              )}
              {(isLead(a) || addedBy(a, d)) && (
              <Disclosure
                summary={
                  <>
                    <Icon name="pencil" size="xs" />
                    Edit
                  </>
                }
              >
                <ActionForm op="updateDecision" captureBase className="stack" reset={false} successToast="Saved">
                  <input type="hidden" name="id" value={d.id} />
                  <input type="hidden" name="version" value={d.version ?? 1} />
                  <input name="decision" required defaultValue={d.decision} aria-label="Decision" maxLength={500} />
                  <textarea name="context" defaultValue={d.context ?? ""} placeholder="Context" aria-label="Context" />
                  <div className="grid2">
                    <input name="owner" list="owners" defaultValue={d.owner ?? ""} placeholder="Who acts on it" aria-label="Owner" />
                    <input name="decided_on" type="date" defaultValue={d.decided_on} aria-label="Date decided" />
                  </div>
                  <SubmitButton className="btn">Save changes</SubmitButton>
                </ActionForm>
                <ActionForm op="deleteDecision" className="row">
                  <input type="hidden" name="id" value={d.id} />
                  <ConfirmButton
                    message={`Delete this decision? ${d.follow_up_task_id ? "Its follow-up will be kept." : ""}`}
                    className="btn quiet small danger-text"
                  >
                    Delete
                  </ConfirmButton>
                </ActionForm>
              </Disclosure>
              )}
            </LiveItem>
          );
        })}
        </div>
        {decisions.length === limit && (
          <Link className="btn quiet wide" href={`/ea/decisions?limit=${limit + 50}`}>
            Show older
          </Link>
        )}
      </section>
      <OwnerList owners={owners} />
    </main>
  );
}

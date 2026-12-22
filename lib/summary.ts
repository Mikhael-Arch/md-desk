import "server-only";
import { db, must } from "./db";
import { addDays, localMidnightUtc, relativeDate, shortDate } from "./dates";
import { getBrief, itemTime, sortTasks, type Decision, type Task } from "./data";


function line(t: Pick<Task, "title" | "owner" | "due_date">, today: string, withDue = true) {
  const bits = [t.owner, withDue && t.due_date ? `due ${relativeDate(t.due_date, today)}` : null].filter(Boolean);
  return `• ${t.title}${bits.length ? ` — ${bits.join(", ")}` : ""}`;
}

/** Write the end-of-day summary as plain text. The EA can edit it before sending. */
export async function buildSummary(date: string): Promise<string> {
  const tomorrow = addDays(date, 1);
  const from = localMidnightUtc(date);
  const to = localMidnightUtc(tomorrow);

  const [doneRes, openRes, decisionsRes, { items }, tomorrowBrief] = await Promise.all([
    // The summary goes to the MD: internal follow-ups (off the MD's calendar) are left out.
    db().from("tasks").select("*").eq("status", "done").eq("on_md_calendar", true).gte("done_at", from).lt("done_at", to),
    db().from("tasks").select("*").neq("status", "done").eq("on_md_calendar", true),
    db().from("decisions").select("*").eq("decided_on", date).order("created_at"),
    getBrief(date),
    getBrief(tomorrow),
  ]);
  const done = must(doneRes, "load finished follow-ups") as Task[];
  const open = sortTasks(must(openRes, "load open follow-ups") as Task[]);
  const decisions = must(decisionsRes, "load decisions") as Decision[];

  const overdue = open.filter((t) => t.due_date && t.due_date < date);
  const dueTomorrow = open.filter((t) => t.due_date === tomorrow);
  const answered = items.filter((i) => i.kind === "decision" && i.response);
  const unanswered = items.filter((i) => i.kind === "decision" && !i.response);

  const out: string[] = [`Summary for ${shortDate(date)}`, ""];

  out.push("Done today");
  if (done.length === 0 && decisions.length === 0 && answered.length === 0) out.push("• Nothing closed today");
  done.forEach((t) => out.push(line(t, date, false)));
  if (decisions.length) {
    out.push(`• ${decisions.length} decision${decisions.length === 1 ? "" : "s"} logged:`);
    decisions.forEach((d) => out.push(`   – ${d.decision}${d.owner ? ` — ${d.owner}` : ""}`));
  }
  if (answered.length) {
    const n = (r: string) => answered.filter((i) => i.response === r).length;
    const parts = [
      n("approve") && `${n("approve")} approved`,
      n("discuss") && `${n("discuss")} to discuss`,
      n("delegate") && `${n("delegate")} delegated`,
    ].filter(Boolean);
    out.push(`• Your answers: ${parts.join(", ")}`);
  }
  out.push("");

  out.push(`Still pending (${open.length} open${overdue.length ? `, ${overdue.length} overdue` : ""})`);
  if (open.length === 0) out.push("• Nothing outstanding");
  const pendingToShow = [...overdue, ...open.filter((t) => !overdue.includes(t) && t.due_date !== tomorrow)].slice(0, 8);
  pendingToShow.forEach((t) => out.push(line(t, date) + (overdue.includes(t) ? " (overdue)" : "")));
  const hidden = open.length - dueTomorrow.length - pendingToShow.length;
  if (hidden > 0) out.push(`• …and ${hidden} more`);
  if (unanswered.length) out.push(`• ${unanswered.length} decision${unanswered.length === 1 ? "" : "s"} from today still need your answer`);
  out.push("");

  out.push(`Tomorrow (${shortDate(tomorrow)})`);
  const meetings = tomorrowBrief.items.filter((i) => i.kind === "meeting");
  if (dueTomorrow.length === 0 && meetings.length === 0) out.push("• Nothing due yet");
  meetings.forEach((m) => out.push(`• ${itemTime(m) ? `${itemTime(m)} ` : ""}${m.title}`));
  dueTomorrow.forEach((t) => out.push(line(t, date, false) + " (due)"));

  return out.join("\n");
}

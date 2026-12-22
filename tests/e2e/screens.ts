// A realistic day of data and the list of every screen, shared by the look tests (theme, wrapping).
import { makeBrief, makeItem, makeTask, sql, todayLocal, addDays } from "./fixtures";

/** A realistic day: a sent plan with decisions, meetings and FYIs, follow-ups, notes, a decision log and yesterday. */
export async function seed() {
  const today = todayLocal();
  const y = addDays(today, -1);
  const b = await makeBrief(today, true, "Good morning, Sir. Two decisions need you before 11:00.");
  const decision = await makeItem(b, { kind: "decision", title: "Approve the new supplier for Central kitchen", detail: "Saves about 8% on produce. Contract is for 6 months." });
  await makeItem(b, { kind: "decision", title: "Riverside branch: extend opening to 11pm on Fridays", response: "approve", responded_at: `${today}T09:05:00Z` });
  const meeting = await makeItem(b, { kind: "meeting", title: "Board, Q1 review", start_time: "14:30", duration_min: 60, location: "HQ, Main Street" });
  await makeItem(b, { kind: "meeting", title: "Call with the bank", start_time: "11:00", duration_min: 30 });
  await makeItem(b, { kind: "fyi", title: "Health inspection at Hillside passed", detail: "No issues found." });
  await makeTask({ title: "Send signed lease to the landlord", owner: "Chris", status: "open", due_date: today, due_time: "16:00", priority: "high" });
  await makeTask({ title: "Quote for new freezers", owner: "Accounts", status: "open", due_date: addDays(today, -2) });
  await makeTask({ title: "Book the staff training venue", owner: "HR", status: "done", done_at: `${today}T10:00:00Z` });
  await sql(`insert into voice_notes (transcript, label) values ($1, $2)`, [
    "Please call the bank about the overdraft. Tell Chris to send the lease today. We will review the menu prices on Friday.",
    "MD, 7:40am about the bank",
  ]);
  await sql(`insert into decisions (decision, context, owner, decided_on) values ($1, $2, $3, $4)`, ["Move Friday menu review to 3pm", "In the morning meeting", "Chef Amina", today]);
  const yb = await makeBrief(y, true, "Yesterday's note");
  await makeItem(yb, { kind: "decision", title: "Buy two new freezers", response: "approve", responded_at: `${y}T10:12:00Z` });
  await makeItem(yb, { kind: "decision", title: "Change the uniform supplier", response: "discuss", response_note: "Let's talk at 11", responded_at: `${y}T10:14:00Z` });
  await makeItem(yb, { kind: "decision", title: "Hire a second driver", response: "delegate", delegate_to: "Chris", responded_at: `${y}T10:15:00Z` });
  await makeItem(yb, { kind: "meeting", title: "Supplier visit", start_time: "12:00" });
  await sql(`insert into day_summaries (summary_date, body, sent_at) values ($1, $2, $3)`, [
    today,
    "Done today\n- Staff training venue booked\n\nStill pending (2)\n- Signed lease (Chris)\n- Freezer quote (Accounts) (overdue)",
    `${today}T17:00:00Z`,
  ]);
  return { today, y, decision, meeting };
}

export const EA_SCREENS = (y: string) => [
  ["ea-today", "/ea"],
  ["ea-tomorrow", "/ea?day=tomorrow"],
  ["ea-followups", "/ea/followups"],
  ["ea-decisions", "/ea/decisions"],
  ["ea-inbox", "/ea/inbox"],
  ["ea-more", "/ea/more"],
  ["ea-summary", "/ea/summary"],
  ["ea-history", "/ea/history"],
  ["ea-history-day", `/ea/history?date=${y}`],
  ["ea-week", "/ea/week"],
  ["ea-access", "/ea/access"],
  ["ea-backup", "/ea/backup"],
  ["ea-status", "/ea/status"],
];
export const MD_SCREENS = (y: string, today: string, meeting: string) => [
  ["md-today", "/boss"],
  ["md-past", "/boss/past"],
  ["md-past-day", `/boss/past/${y}`],
  ["md-help", "/boss/help"],
  ["md-summary", `/boss/summary?date=${today}`],
  ["md-item", `/boss/item/meeting/${meeting}`],
];

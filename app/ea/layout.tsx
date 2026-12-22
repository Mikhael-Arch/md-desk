import { after } from "next/server";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { addDays, todayLocal } from "@/lib/dates";
import { knownOwners } from "@/lib/data";
import { flushActivity } from "@/lib/team";
import BottomNav, { type NavItem } from "@/components/BottomNav";
import QuickAdd from "@/components/QuickAdd";
import Toaster from "@/components/Toaster";
import ActivityFlusher from "@/components/ActivityFlusher";
import LiveSync from "@/components/LiveSync";
import OfflineRoot from "@/components/OfflineRoot";
import { personOf } from "@/lib/auth";
import { flushPending } from "./team-actions";
import { undoDelete } from "./undo-actions";

export const dynamic = "force-dynamic";

// Shared by the lead EA and the co-EA. Each page and action checks what each may do.
export default async function EALayout({ children }: { children: React.ReactNode }) {
  const me = await requireRole("ea", "co_ea");
  const today = todayLocal();
  const [owners, overdue, inbox] = await Promise.all([
    knownOwners(30),
    db().from("tasks").select("id", { count: "exact", head: true }).neq("status", "done").lt("due_date", today),
    db().from("voice_notes").select("id", { count: "exact", head: true }).eq("status", "new"),
  ]);
  // Send any grouped "the other EA changed…" notification that is due (after the page is sent, so it never slows it down).
  after(() => flushActivity().catch((e) => console.error("flushActivity", e)));
  const items: NavItem[] = [
    { href: "/ea", label: "Today", icon: "sun" },
    { href: "/ea/followups", label: "Follow-ups", icon: "circleCheck", badge: overdue.count ?? 0 },
    { href: "/ea/decisions", label: "Decisions", icon: "scale" },
    { href: "/ea/inbox", label: "Inbox", icon: "microphone", badge: inbox.count ?? 0 },
    { href: "/ea/more", label: "More", icon: "menu" },
  ];
  return (
    <div className="with-nav">
      <OfflineRoot person={personOf(me)} renderedAt={new Date().toISOString()} />
      {children}
      <QuickAdd owners={owners} today={today} tomorrow={addDays(today, 1)} />
      <LiveSync />
      <Toaster undoAction={undoDelete} />
      {me.role === "co_ea" && <ActivityFlusher flush={flushPending} />}
      <BottomNav items={items} />
    </div>
  );
}

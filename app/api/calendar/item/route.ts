import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { followUpEvent, meetingEvent } from "@/lib/calendar";
import { buildIcs } from "@/lib/ics";
import { getBrand } from "@/lib/brand-server";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "Add to calendar" for ONE meeting or follow-up: a small .ics file the phone offers to add.
// Signed-in people only; the MD only gets what their own screens show them.
export async function GET(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const session = await getSession();
  if (!session) return new Response("Please sign in", { status: 401 });
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind");
  const id = url.searchParams.get("id") || "";
  if (!UUID.test(id) || (kind !== "meeting" && kind !== "followup")) return new Response("Not found", { status: 404 });
  const viewer = session.role === "boss" ? "boss" : "ea";
  const origin = url.origin;

  let event;
  if (kind === "meeting") {
    const { data: m } = await db()
      .from("brief_items")
      .select("id, brief_id, kind, title, detail, time_label, start_time, duration_min, location, created_at, updated_at, version")
      .eq("id", id)
      .maybeSingle();
    if (!m || m.kind !== "meeting") return new Response("Not found", { status: 404 });
    const { data: b } = await db().from("briefs").select("brief_date, sent_at").eq("id", m.brief_id).maybeSingle();
    if (!b || (viewer === "boss" && !b.sent_at)) return new Response("Not found", { status: 404 });
    event = meetingEvent(m, b.brief_date, origin, viewer);
  } else {
    const { data: t } = await db()
      .from("tasks")
      .select("id, title, detail, owner, due_date, due_time, status, on_md_calendar, created_at, updated_at, version")
      .eq("id", id)
      .maybeSingle();
    if (!t || !t.due_date || t.status === "done" || (viewer === "boss" && t.on_md_calendar === false)) {
      return new Response("Not found", { status: 404 });
    }
    event = followUpEvent(t, origin, viewer);
  }
  return new Response(buildIcs({ name: (await getBrand()).calendarTitle, events: [event] }), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${kind === "meeting" ? "meeting" : "follow-up"}.ics"`,
      "Cache-Control": "no-store",
    },
  });
}

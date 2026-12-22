import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { todayLocal } from "@/lib/dates";
import { toCsv } from "@/lib/csv";
import { logError } from "@/lib/errors";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

// Tables that can be downloaded, and which columns. Sign-in secrets (passcodes, sessions, push keys,
// calendar links) are never exported: team_members leaves out passcode_hash on purpose.
const EXPORTABLE: Record<string, string> = {
  briefs: "*",
  brief_items: "*",
  tasks: "*",
  decisions: "*",
  day_summaries: "*",
  voice_notes: "*",
  auth_events: "*",
  team_members: "id, role, name, active, created_at, updated_at",
  team_activity: "*",
};

export async function GET(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const session = await getSession();
  if (session?.role !== "ea") return new Response("Unauthorised", { status: 401 });
  const table = new URL(req.url).searchParams.get("table") || "";
  if (!Object.hasOwn(EXPORTABLE, table)) return new Response("Unknown table", { status: 400 });

  const rows: Record<string, unknown>[] = [];
  const PAGE = 1000;
  for (let fromRow = 0; ; fromRow += PAGE) {
    const { data, error } = await db().from(table).select(EXPORTABLE[table]).order("created_at").order("id").range(fromRow, fromRow + PAGE - 1);
    if (error) {
      await logError("export", "/api/export", new Error(error.message));
      return new Response("Export failed. Please try again.", { status: 500 });
    }
    rows.push(...((data ?? []) as unknown as Record<string, unknown>[]));
    if (!data || data.length < PAGE) break;
  }
  const csv = toCsv(rows);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="md-desk-${table}-${todayLocal()}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { notifyEndpoint } from "@/lib/push";
import { APP_NAME } from "@/lib/brand";
import { notSetUpResponse } from "@/lib/setup";

// Sends a test notification to the phone that asked for it (only to this device's own subscription).
export async function POST(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body?.endpoint || typeof body.endpoint !== "string") return NextResponse.json({ error: "missing endpoint" }, { status: 400 });
  const result = await notifyEndpoint(session.id, body.endpoint.slice(0, 1000), {
    title: `${APP_NAME} test`,
    body: "Notifications are working on this phone.",
    url: session.role === "boss" ? "/boss" : "/ea",
    tag: "test",
  });
  return NextResponse.json(result);
}

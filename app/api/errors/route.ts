import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { logError } from "@/lib/errors";
import { notSetUpResponse } from "@/lib/setup";

// The error screen in the browser reports what went wrong here (signed-in phones only, small messages only).
export async function POST(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  const text = await req.text().catch(() => "");
  if (text.length > 20_000) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: { message?: unknown; path?: unknown; digest?: unknown } = {};
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  await logError(
    `browser (${session.role === "boss" ? "MD" : "EA"})`,
    typeof body.path === "string" ? body.path : null,
    new Error(typeof body.message === "string" ? body.message.slice(0, 500) : "Unknown error"),
    typeof body.digest === "string" ? body.digest : null
  );
  return NextResponse.json({ ok: true });
}

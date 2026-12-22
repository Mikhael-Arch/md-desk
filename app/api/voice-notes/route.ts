import { NextResponse } from "next/server";
import { bearerAuthorised } from "@/lib/cron-auth";
import { db } from "@/lib/db";
import { notify } from "@/lib/push";
import { signalChange } from "@/lib/live";
import { LIMITS, requestIp, withinLimit } from "@/lib/rate-limit";
import { notSetUpResponse } from "@/lib/setup";

// The Whisper helper on the EA's laptop sends transcripts here.
// Protected by INBOX_API_KEY (sent as "Authorization: Bearer <key>"). It never goes to the browser.

type Suggestion = { kind: "item" | "task" | "decision"; title: string; detail?: string; owner?: string };

function cleanSuggestions(raw: unknown): Suggestion[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Suggestion[] = [];
  for (const s of raw.slice(0, 20)) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const kind = ["item", "task", "decision"].includes(String(r.kind)) ? (String(r.kind) as Suggestion["kind"]) : "task";
    const title = String(r.title || "").trim().slice(0, 300);
    if (!title) continue;
    out.push({
      kind,
      title,
      detail: r.detail ? String(r.detail).slice(0, 2000) : undefined,
      owner: r.owner ? String(r.owner).slice(0, 100) : undefined,
    });
  }
  return out.length ? out : null;
}

export async function POST(req: Request) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  if (!(await withinLimit(LIMITS.inbox, requestIp(req)))) {
    return NextResponse.json({ error: "too many requests" }, { status: 429, headers: { "Retry-After": "600" } });
  }
  if (!bearerAuthorised(req, "INBOX_API_KEY")) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (body?.ping) return NextResponse.json({ ok: true, ping: true }); // connection check from the helper
  const transcript = String(body?.transcript || "").trim().slice(0, 50000);
  if (!transcript) return NextResponse.json({ error: "transcript is required" }, { status: 400 });
  const label = String(body?.label || body?.filename || "").trim().slice(0, 120) || null;
  const duration = Number(body?.duration_seconds);

  // The helper sends a key made from the audio file, so a retry after a lost reply never makes a second copy.
  const clientKey = typeof body?.client_key === "string" && /^whisper:[A-Za-z0-9_-]{8,70}$/.test(body.client_key) ? body.client_key : null;

  const { data, error } = await db()
    .from("voice_notes")
    .insert({
      source: "whisper",
      created_by: "system",
      client_key: clientKey,
      label,
      transcript,
      suggestions: cleanSuggestions(body?.suggestions),
      duration_seconds: Number.isFinite(duration) ? Math.round(duration) : null,
    })
    .select("id")
    .single();
  if (error?.code === "23505" && clientKey) {
    const existing = await db().from("voice_notes").select("id").eq("client_key", clientKey).maybeSingle();
    return NextResponse.json({ ok: true, id: existing.data?.id ?? null, duplicate: true });
  }
  if (error) return NextResponse.json({ error: "Couldn't save the note. Please try again." }, { status: 500 });

  await notify("ea", {
    title: "New voice note transcribed",
    body: transcript.slice(0, 120) + (transcript.length > 120 ? "…" : ""),
    url: "/ea/inbox",
    tag: "voice-note",
  });
  signalChange("inbox");
  return NextResponse.json({ ok: true, id: data.id });
}

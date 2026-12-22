import { feedByToken, feedIcs, markFetched } from "@/lib/calendar";
import { LIMITS, requestIp, withinLimit } from "@/lib/rate-limit";
import { notSetUpResponse } from "@/lib/setup";

export const dynamic = "force-dynamic";

// A person's private calendar link: /api/calendar/<secret>.ics (subscribe with webcal://…).
// No sign-in (calendar apps can't sign in): the long random secret in the address is the key.
// A wrong, old (reset) or removed link gets 404 and nothing else.
export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }) {
  const notReady = await notSetUpResponse();
  if (notReady) return notReady;
  const { file } = await params;
  const token = file.endsWith(".ics") ? file.slice(0, -4) : "";
  try {
    if (!(await withinLimit(LIMITS.calendar, requestIp(req)))) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "900", "Cache-Control": "no-store" } });
    }
    const feed = token ? await feedByToken(token) : null;
    if (!feed) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    const body = await feedIcs(feed, new URL(req.url).origin);
    await markFetched(feed).catch(() => {});
    return new Response(body, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="md-desk.ics"',
        "Cache-Control": "no-store, max-age=0",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch (err) {
    // Database asleep or down: say "try later" so calendar apps keep what they already have.
    console.error("calendar feed failed", err instanceof Error ? err.message : err);
    return new Response("Temporarily unavailable", { status: 503, headers: { "Retry-After": "900", "Cache-Control": "no-store" } });
  }
}

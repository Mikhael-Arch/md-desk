import { clearSession } from "@/lib/auth";

// POST only: a GET link could be "prefetched" by the browser and sign people out by accident.
export async function POST() {
  await clearSession();
  // A relative address: the browser stays on the host it used (the Content-Security-Policy's form-action
  // allows only this site, so a redirect to the server's own idea of its host name could be blocked).
  return new Response(null, { status: 303, headers: { Location: "/login", "Cache-Control": "no-store" } });
}

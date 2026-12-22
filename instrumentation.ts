// Runs once when the server starts: a production server refuses to run with a missing, placeholder or
// too-short secret (lib/env.ts), so a deployment can never fall back to a guessable value.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkEnvAtStartup } = await import("./lib/env");
  checkEnvAtStartup();
}

// Next.js calls onRequestError for any server error (pages, server actions, API routes).
// We save a cleaned-up copy (no secrets) to error_log so the lead EA can see it in More › System status.
export async function onRequestError(
  err: unknown,
  request: { path: string; method: string },
  context: { routeType?: string }
) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("NEXT_REDIRECT") || msg.includes("NEXT_NOT_FOUND")) return; // not errors
  const { logError } = await import("./lib/errors");
  await logError(context.routeType ?? "server", `${request.method} ${request.path}`, err, (err as { digest?: string })?.digest);
}

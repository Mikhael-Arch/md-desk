// TEST ONLY. Starts the app for browser tests: a throw-away database + a production build of MD Desk
// pointed at it. Every setting from .env.local is overridden here, so your real Supabase is never used.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import webpush from "web-push";
import { startTestDb } from "../support/testdb.mjs";
import { clockShiftMs } from "../support/clock.mjs";
import { appClock } from "./app-clock.mjs";
import { startPushSink } from "./push-sink.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const E2E = { pgPort: 54393, httpPort: 54394, appPort: 3100 };

const db = await startTestDb({ name: "e2e", pgPort: E2E.pgPort, httpPort: E2E.httpPort, clockShiftMs: clockShiftMs() });
// A local stand-in for the phone push services, trusted only by this test app (tests/e2e/push-sink.mjs).
const sink = startPushSink(path.join(ROOT, ".testdb", "push-sink"));
const vapid = webpush.generateVAPIDKeys();

// Blank out everything .env.local might set, then give test values.
const env = { ...process.env };
const local = path.join(ROOT, ".env.local");
if (fs.existsSync(local)) {
  for (const line of fs.readFileSync(local, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m) env[m[1]] = "";
  }
}
Object.assign(env, {
  NEXT_DIST_DIR: ".next-e2e",
  NEXT_TELEMETRY_DISABLED: "1",
  SUPABASE_URL: db.url,
  SUPABASE_SERVICE_ROLE_KEY: db.serviceKey,
  // An existing site (set up before the setup screen existed): the older settings-file passcodes, and a
  // SETUP_TOKEN left behind, which must do nothing (tests/e2e/setup.spec.ts).
  EA_PASSCODE: "master-ea-pass",
  BOSS_PASSCODE: "starting-md-pass",
  SETUP_TOKEN: "e2e-leftover-setup-key-0123456789abcdefgh", // gitleaks:allow (fake test value)
  AUTH_SECRET: "e2e-auth-secret-0123456789abcdefghij",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:e2e@example.com",
  INBOX_API_KEY: "e2e-inbox-key-0123456789abcdefghij",
  CRON_SECRET: "e2e-cron-secret-0123456789abcdefghij", // gitleaks:allow (fake test value)
  REMINDER_SKIP_DAYS: "",
  NODE_EXTRA_CA_CERTS: sink.caFile,
  // Live updates through the test stand-in for Supabase Realtime (tests/support/fake-realtime.mjs).
  NEXT_PUBLIC_SUPABASE_URL: db.url,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: db.anonKey,
  REALTIME_CHANNEL_SECRET: "e2e-live-channel-0123456789abcdefghij",
});
if (!env.SUPABASE_URL.startsWith("http://127.0.0.1:")) throw new Error("Refusing to run browser tests against a non-test database");

// The secret test values, so tests/e2e/secrets.spec.ts can check none of them reached the browser build.
fs.mkdirSync(path.join(ROOT, ".testdb"), { recursive: true });
fs.writeFileSync(
  path.join(ROOT, ".testdb", "e2e-secrets.json"),
  JSON.stringify({
    SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
    EA_PASSCODE: env.EA_PASSCODE,
    BOSS_PASSCODE: env.BOSS_PASSCODE,
    SETUP_TOKEN: env.SETUP_TOKEN,
    VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY,
    INBOX_API_KEY: env.INBOX_API_KEY,
    CRON_SECRET: env.CRON_SECRET,
    AUTH_SECRET: env.AUTH_SECRET,
    // The live-updates channel name: given to signed-in browsers only (never in the build or the sign-in page).
    REALTIME_CHANNEL_SECRET: env.REALTIME_CHANNEL_SECRET,
    // (SUPABASE_URL is no longer on this list: the browser needs the project address for live updates,
    // NEXT_PUBLIC_SUPABASE_URL. Supabase's own docs treat the URL and the anon key as public.)
  })
);

if (process.env.E2E_SKIP_BUILD !== "1") {
  // next build rewrites next-env.d.ts to point at the test build folder; put it back afterwards.
  const nextEnv = path.join(ROOT, "next-env.d.ts");
  const nextEnvBefore = fs.existsSync(nextEnv) ? fs.readFileSync(nextEnv, "utf8") : null;
  const b = spawnSync("npx", ["next", "build"], { cwd: ROOT, env, stdio: "inherit" });
  if (nextEnvBefore !== null) fs.writeFileSync(nextEnv, nextEnvBefore.replace("./.next-e2e/types/", "./.next/types/"));
  if (b.status !== 0) process.exit(b.status ?? 1);
}
const app = spawn("npx", ["next", "start", "-p", String(E2E.appPort), "-H", "127.0.0.1"], { cwd: ROOT, env: { ...env, ...appClock() }, stdio: "inherit" });
const stop = async () => {
  app.kill("SIGTERM");
  sink.stop();
  await db.stop().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
app.on("exit", async (code) => {
  await db.stop().catch(() => {});
  process.exit(code ?? 0);
});

// TEST ONLY. A second app server for tests/e2e/setup.spec.ts: the same production build (.next-e2e, made by
// tests/e2e/server.mjs) on its own brand-new throw-away database, with no settings-file passcodes and a SETUP_TOKEN,
// like a new copy of the app on its first day. Never your real Supabase.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startTestDb } from "../support/testdb.mjs";
import { clockShiftMs } from "../support/clock.mjs";
import { appClock } from "./app-clock.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const SETUP_E2E = { pgPort: 54397, httpPort: 54398, appPort: 3101, key: "e2e-setup-key-0123456789abcdefghijklmnopq" }; // gitleaks:allow (fake test value)

const db = await startTestDb({ name: "e2e-setup", pgPort: SETUP_E2E.pgPort, httpPort: SETUP_E2E.httpPort, clockShiftMs: clockShiftMs(), quiet: !process.env.SETUP_E2E_LOG });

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
  EA_PASSCODE: "",
  EA_EMERGENCY_PASSCODE: "",
  BOSS_PASSCODE: "",
  SETUP_TOKEN: SETUP_E2E.key,
  AUTH_SECRET: "e2e-setup-auth-secret-0123456789abcdefghij",
  INBOX_API_KEY: "e2e-setup-inbox-key-0123456789abcdefghij",
  CRON_SECRET: "e2e-setup-cron-secret-0123456789abcdefgh", // gitleaks:allow (fake test value)
  REALTIME_CHANNEL_SECRET: "e2e-setup-live-channel-0123456789abcdef",
  VAPID_PRIVATE_KEY: "",
});
if (!env.SUPABASE_URL.startsWith("http://127.0.0.1:")) throw new Error("Refusing to run browser tests against a non-test database");

const app = spawn("npx", ["next", "start", "-p", String(SETUP_E2E.appPort), "-H", "127.0.0.1"], { cwd: ROOT, env: { ...env, ...appClock() }, stdio: process.env.SETUP_E2E_LOG ? "inherit" : "ignore" });
const stop = async () => {
  app.kill("SIGTERM");
  await db.stop().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
app.on("exit", async (code) => {
  await db.stop().catch(() => {});
  process.exit(code ?? 0);
});

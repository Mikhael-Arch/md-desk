import { defineConfig, devices } from "@playwright/test";
import { TEST_START } from "./tests/support/clock.mjs";

// The browser tests' clock starts at TEST_START, whenever they run. Worked out once: this file is loaded again in
// every worker, which inherits the value, as do the app servers and their databases.
process.env.MD_TEST_CLOCK_SHIFT_MS ??= String(Date.parse(TEST_START) - Date.now());

// Browser tests on an iPhone-sized and an Android-sized screen, against a throw-away database.
// Both use Chromium (the only test browser installed); real Safari is covered by the phone checklist.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:3100", trace: "retain-on-failure" },
  projects: [
    { name: "iphone", use: { ...devices["iPhone 13"], browserName: "chromium" } },
    { name: "android", use: { ...devices["Pixel 7"], browserName: "chromium" } },
  ],
  webServer: {
    command: "node tests/e2e/server.mjs",
    url: "http://127.0.0.1:3100/login",
    timeout: 400_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
  },
});

// Final security pass against the production build: security headers on every kind of response,
// every API refuses a caller with no sign-in or the wrong secret, the MD can't use EA-only APIs,
// and the session cookie is httpOnly and SameSite.
import { test, expect, resetDb, signIn, PASS } from "./fixtures";

test.beforeEach(resetDb);

const HEADERS: Record<string, RegExp> = {
  "content-security-policy": /default-src 'self'.*frame-ancestors 'none'/,
  "x-content-type-options": /^nosniff$/,
  "x-frame-options": /^DENY$/,
  "referrer-policy": /^strict-origin-when-cross-origin$/,
  "strict-transport-security": /max-age=\d{7,}/,
  "permissions-policy": /camera=\(\).*microphone=\(\).*geolocation=\(\)/,
};

test("security headers are on pages, API answers, static files and the service worker", async ({ request }) => {
  for (const url of ["/login", "/ea", "/api/health", "/api/sync", "/sw.js", "/manifest.json", "/offline.html", "/no-such-page"]) {
    const res = await request.get(url, { maxRedirects: 0 });
    const h = res.headers();
    for (const [name, re] of Object.entries(HEADERS)) expect(h[name], `${name} on ${url}`).toMatch(re);
    expect(h["content-security-policy"], url).not.toContain("unsafe-eval");
    expect(h["x-powered-by"], url).toBeUndefined();
  }
});

test("every API refuses a caller with no sign-in or the wrong secret", async ({ request }) => {
  const wrong = { authorization: "Bearer wrong-secret-0123456789abcdefghijklmnop" };
  const checks: [string, "GET" | "POST", Record<string, string>?][] = [
    ["/api/health", "GET"],
    ["/api/health", "GET", wrong],
    ["/api/cron/daily", "GET"],
    ["/api/cron/daily", "GET", wrong],
    ["/api/reminders/tick", "POST", wrong],
    ["/api/voice-notes", "POST", wrong],
    ["/api/export?table=tasks", "GET"],
    ["/api/push/subscribe", "POST"],
    ["/api/push/test", "POST"],
    ["/api/sync", "POST"],
    ["/api/calendar/mine", "GET"],
    ["/api/live-config", "GET"],
    ["/api/offline/manifest", "GET"],
  ];
  for (const [url, method, headers] of checks) {
    const res = await request.fetch(url, { method, headers, data: method === "POST" ? "{}" : undefined, maxRedirects: 0 });
    expect([401, 403, 404], `${method} ${url}`).toContain(res.status());
    const body = await res.text();
    expect(body, url).not.toMatch(/at .*\.(js|ts):\d+|PGRST|relation .* does not exist|syntax error/); // no stack traces or database text
  }
  // The sign-in state check is open on purpose (a phone asks it after reconnecting), but says nothing else.
  expect(await (await request.get("/api/state")).json()).toEqual({ build: expect.any(String), signedIn: false, revoked: false });
  const feed = await request.get(`/api/calendar/${"A".repeat(43)}.ics`);
  expect(feed.status()).toBe(404);
});

test("the MD can't use EA-only APIs, and the sign-in cookie is httpOnly and SameSite", async ({ page }) => {
  await signIn(page, PASS.boss);
  const cookie = (await page.context().cookies()).find((c) => c.name === "md_session");
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe("Lax");
  for (const table of ["tasks", "auth_events", "team_members"]) {
    expect((await page.request.get(`/api/export?table=${table}`)).status(), table).toBe(401);
  }
});

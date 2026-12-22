// Runs before every unit-test file. Points the app at the throw-away test database (never the real
// Supabase) and swaps the Next.js request helpers (cookies, headers, redirect) for simple test versions,
// so server actions and API routes can be called directly, exactly as a phone would trigger them.
import { beforeEach, inject, vi } from "vitest";
import { TEST_START } from "./clock.mjs";

const t = inject("testdb");
process.env.SUPABASE_URL = t.url;
process.env.SUPABASE_SERVICE_ROLE_KEY = t.serviceKey;
process.env.EA_PASSCODE = "master-ea-pass";
process.env.BOSS_PASSCODE = "starting-md-pass";
process.env.INBOX_API_KEY = "inbox-test-key-0123456789abcdefghijkl";
process.env.CRON_SECRET = "cron-test-secret-0123456789abcdefgh"; // gitleaks:allow (fake test value)
process.env.AUTH_SECRET = "unit-auth-secret-0123456789abcdefghij";
process.env.REALTIME_CHANNEL_SECRET = "unit-live-channel-0123456789abcdefghij";
process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "test-vapid-public";
process.env.VAPID_PRIVATE_KEY = "test-vapid-private";
process.env.VAPID_SUBJECT = "mailto:test@example.com";
delete process.env.REMINDER_SKIP_DAYS;

// A fixed clock for every test (never the real time): TEST_START, unless the test picks its own moment with at().
// Only the clock is fixed; timers keep running. The database follows it: each request to the stand-in REST layer,
// and each sql() in helpers.ts, carries the test's time. Each one is a microsecond later than the last, so rows
// still have an order.
const startClock = () => vi.useFakeTimers({ toFake: ["Date"], now: new Date(TEST_START) });
startClock();
let tick = 0;
export function dbNow(): string {
  tick = Math.min(tick + 1, 999);
  return new Date().toISOString().replace("Z", `${String(tick).padStart(3, "0")}Z`);
}
const plainFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const to = input instanceof Request ? input.url : String(input);
  if (!to.startsWith(`${t.url}/rest/`)) return plainFetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set("x-test-now", dbNow());
  return plainFetch(input, { ...init, headers });
};

type Req = { cookies: Map<string, string>; headers: Record<string, string> };
const g = globalThis as unknown as {
  __req: Req;
  __pushes: { endpoint: string; payload: Record<string, string> }[];
  __pushFail: Set<string>;
  __pushError: Set<string>;
};
g.__req = { cookies: new Map(), headers: {} };
g.__pushes = [];
g.__pushFail = new Set();
g.__pushError = new Set();

vi.mock("next/headers", () => ({
  cookies: async () => {
    const r = (globalThis as unknown as { __req: Req }).__req;
    return {
      get: (n: string) => (r.cookies.has(n) ? { name: n, value: r.cookies.get(n)! } : undefined),
      set: (n: string, v: string) => void r.cookies.set(n, v),
      delete: (n: string) => void r.cookies.delete(n),
    };
  },
  headers: async () => new Headers((globalThis as unknown as { __req: Req }).__req.headers),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_noStore: () => {} }));

vi.mock("next/navigation", () => {
  class Redirect extends Error {
    constructor(public to: string) {
      super(`NEXT_REDIRECT ${to}`);
    }
  }
  return {
    redirect: (to: string) => {
      throw new Redirect(to);
    },
    notFound: () => {
      throw new Error("NEXT_NOT_FOUND");
    },
  };
});

vi.mock("next/server", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  // after(): run straight away in tests so its effects can be checked.
  return { ...real, after: (fn: () => unknown) => Promise.resolve().then(fn) };
});

// Capture push notifications instead of sending them.
vi.mock("web-push", () => ({
  default: {
    setVapidDetails: () => {},
    sendNotification: async (sub: { endpoint: string }, body: string) => {
      const gg = globalThis as unknown as typeof g;
      if (gg.__pushFail.has(sub.endpoint)) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      if (gg.__pushError.has(sub.endpoint)) throw Object.assign(new Error("Push service unavailable"), { statusCode: 503 });
      gg.__pushes.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
      return { statusCode: 201 };
    },
  },
}));

beforeEach(() => {
  startClock();
  tick = 0;
  g.__req.cookies.clear();
  g.__req.headers = { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1", "x-forwarded-for": "10.0.0.1" };
  g.__pushes.length = 0;
  g.__pushFail.clear();
  g.__pushError.clear();
});

import { expect, inject, vi } from "vitest";
import pg from "pg";
import { dbNow } from "./setup";

type Req = { cookies: Map<string, string>; headers: Record<string, string> };
const g = globalThis as unknown as { __req: Req; __pushes: { endpoint: string; payload: Record<string, string> }[]; __pushFail: Set<string> };

let pool: pg.Pool | null = null;
function getPool(database = "mddesk_test") {
  if (database !== "mddesk_test") {
    return new pg.Pool({ host: "127.0.0.1", port: inject("testdb").pgPort, user: "postgres", password: "test-only-password", database, max: 2 });
  }
  if (!pool) pool = new pg.Pool({ host: "127.0.0.1", port: inject("testdb").pgPort, user: "postgres", password: "test-only-password", database, max: 4 });
  return pool;
}

/** Run SQL directly on the test database (as the database owner), for setting up and checking. */
export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = await getPool().connect();
  try {
    await c.query(`select set_config('testclock.at', $1, false)`, [dbNow()]); // now() = the test's clock
    return (await c.query(text, params)).rows as T[];
  } finally {
    c.release();
  }
}
export const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await sql<T>(text, params))[0];

export async function resetDb() {
  const r = await sql<{ tablename: string }>(`select tablename from pg_tables where schemaname = 'public'`);
  const truncate = `truncate ${r.map((x) => `public."${x.tablename}"`).join(", ")} cascade`;
  // Emptying every table at once can deadlock with work still finishing from the previous test: try again.
  for (let attempt = 1; ; attempt++) {
    try {
      await sql(truncate);
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "40P01" || attempt >= 5) throw e;
      await new Promise((res) => setTimeout(res, 200 * attempt));
    }
  }
  await fault("ok");
}

/** Make the test database misbehave like a down / paused / slow Supabase. */
export async function fault(mode: "ok" | "down" | "paused", delayMs = 0) {
  await fetch(`${inject("testdb").url}/__test/fault`, { method: "POST", body: JSON.stringify({ mode, delayMs }) });
}

export function fd(obj: Record<string, string | number | boolean | null | undefined>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== false) f.append(k, String(v));
  return f;
}

/** Move the fixed clock (it starts every test at TEST_START; timers keep running). Give a UTC instant, e.g. "2026-12-19T23:30:00Z" = 00:30 Lagos. */
export function at(isoUtc: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(isoUtc) });
}

/** The current device's cookie, to switch between people mid-test. */
export function currentDevice(): string | undefined {
  return g.__req.cookies.get("md_session");
}
export function useDevice(token: string | undefined) {
  g.__req.cookies.clear();
  if (token) g.__req.cookies.set("md_session", token);
}
export function setHeaders(h: Record<string, string>) {
  g.__req.headers = { ...g.__req.headers, ...h };
}

export function pushes() {
  return g.__pushes;
}
export function failPushTo(endpoint: string) {
  g.__pushFail.add(endpoint);
}
/** A temporary push failure (the push service is down): the subscription is kept. Pass ok=true to recover. */
export function errorPushTo(endpoint: string, recover = false) {
  const set = (globalThis as unknown as { __pushError: Set<string> }).__pushError;
  if (recover) set.delete(endpoint);
  else set.add(endpoint);
}

/** Expect a call to redirect (Next.js redirect). Returns where to. */
export async function expectRedirect(p: Promise<unknown> | (() => Promise<unknown>), to?: string | RegExp) {
  let err: unknown;
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    err = e;
  }
  expect(err, "expected a redirect").toBeTruthy();
  const msg = String((err as Error).message);
  expect(msg).toMatch(/^NEXT_REDIRECT /);
  const dest = msg.replace("NEXT_REDIRECT ", "");
  if (to) expect(dest).toMatch(to instanceof RegExp ? to : new RegExp(`^${to.replace(/[?]/g, "\\?")}`));
  return dest;
}

// ─── Seeding ─────────────────────────────────────────────────────────────

export async function makeBrief(date: string, opts: { sent?: boolean | string; note?: string } = {}) {
  const sentAt = opts.sent === true ? `${date}T08:30:00Z` : typeof opts.sent === "string" ? opts.sent : null;
  return (await one<{ id: string }>(
    `insert into briefs (brief_date, sent_at, note) values ($1, $2, $3)
     on conflict (brief_date) do update set sent_at = excluded.sent_at returning id`,
    [date, sentAt, opts.note ?? null]
  ))!.id;
}

export async function makeItem(
  briefId: string,
  f: { kind?: string; title: string; detail?: string; time_label?: string; response?: string; response_note?: string; delegate_to?: string; extra?: Record<string, unknown> }
) {
  const cols: Record<string, unknown> = {
    brief_id: briefId,
    kind: f.kind ?? "decision",
    title: f.title,
    detail: f.detail ?? null,
    time_label: f.time_label ?? null,
    response: f.response ?? null,
    response_note: f.response_note ?? null,
    delegate_to: f.delegate_to ?? null,
    responded_at: f.response ? new Date().toISOString() : null,
    ...(f.extra ?? {}),
  };
  const keys = Object.keys(cols);
  return (await one<{ id: string }>(
    `insert into brief_items (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(cols)
  ))!.id;
}

export async function makeTask(f: Record<string, unknown> & { title: string }) {
  const cols = { status: "open", ...f };
  const keys = Object.keys(cols);
  return (await one<{ id: string }>(
    `insert into tasks (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(cols)
  ))!.id;
}
